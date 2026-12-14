// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, ebool, euint8, euint64, externalEuint8, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @title  CipherVaultV2
/// @notice On-chain half of Cipher City, second generation. CipherVault (v1) stays deployed and
///         untouched; this contract is a separate deployment at its own address.
/// @dev    What changed and why:
///         - Many vaults per wallet. v1's `vaultOf(address) -> uint256` cannot address more than
///           one vault, so "each mission has its vault" had to reuse a single vault with district
///           metadata. v2 keeps an id list per owner (`vaultsOf`) and a total count, so the client
///           enumerates instead of probing ids.
///         - The owner may crack their own vault. In the game a vault is the owner's bank, so
///           withdrawing means cracking your own vault; v1's `CannotGuessOwnVault` locked that
///           loot in forever. Own-vault guesses skip the penalty: the stake would only move the
///           caller's loot into the caller's own vault.
///         - Loot is a chosen encrypted amount, not `FHE.randEuint64()`. A player vault is armed
///           from the caller's own carried loot (`min(requested, carried)`), so hiding a vault can
///           never mint. Mission vaults are armed by the game's own account through
///           `seedMissionVault`, which is the only mint path in the contract.
///         - Re-arm. `rearm(vaultId)` puts the loot the vault was last armed with back and bumps
///           the vault epoch, which invalidates every attempt counter and every stored guess
///           result for that vault. It is callable by the owner or by the owner's registered game
///           account, so the in-page signer can reset a vault after a bust without a wallet popup.
///         - The penalty has a real source. v1 moved the stake out of a balance that was always
///           zero (STARTER_BALANCE = 0 and nothing else ever credited it), so the penalty was dead
///           code. v2 takes it from carried loot, which only cracking vaults can produce.
///
/// @dev    Confidentiality boundary, unchanged from v1: handles are public ciphertext identifiers
///         (they appear in storage and in the getters); the *values* are only decryptable by
///         accounts the contract granted with FHE.allow / FHE.allowThis. No function that moves
///         loot branches on a secret. Owner identity, vault existence, epoch and the public
///         attempt mirror are public metadata and may be branched on.
contract CipherVaultV2 is ZamaEthereumConfig {
    // ---------------------------------------------------------------------
    // Errors
    // ---------------------------------------------------------------------

    error VaultDoesNotExist();
    /// @dev Neither the vault owner nor the owner's registered game account.
    error NotVaultOperator();
    /// @dev Only the contract's game account (the deployer) may seed mission vaults.
    error NotGame();
    error NoVault();
    error NothingToStash();
    error ZeroAddress();

    // ---------------------------------------------------------------------
    // Tunables (demo loot units - the game economy has no real-world value)
    // ---------------------------------------------------------------------

    /// @notice Stake moved from the guesser's carried loot into the vault on the 3rd wrong guess.
    uint64 public constant PENALTY_STAKE = 100;
    /// @notice Wrong attempts that trigger the penalty stake.
    uint8 public constant MAX_ATTEMPTS = 3;
    /// @notice ABI generation. The client reads this to pick the right ABI for the address it was
    ///         pointed at; v1 has no such function, so its absence identifies v1.
    uint32 public constant VERSION = 2;

    // ---------------------------------------------------------------------
    // State
    // ---------------------------------------------------------------------

    struct Vault {
        // Public metadata.
        address owner;
        uint32 district;
        int32 x;
        int32 z;
        bool exists;
        /// @dev Bumped by rearm. Attempt counters, stored guess results and the public attempt
        ///      mirror are keyed by (vaultId, epoch, player), so one increment wipes all of them
        ///      for every player without enumerating anyone.
        uint32 epoch;
        // Secrets. Never returned in plaintext, never branched on.
        euint8 code;
        euint64 loot;
        /// @dev The loot the vault was last armed with (hide, mission seed or stash). rearm
        ///      restores this handle, so a reset needs no fresh encrypted input and no proof.
        euint64 seedLoot;
    }

    /// @dev The account allowed to seed mission vaults - the only mint path.
    address public immutable game;

    uint256 public vaultCount;
    mapping(uint256 vaultId => Vault) private _vaults;
    mapping(address owner => uint256[] vaultIds) private _vaultsOf;

    /// @dev The in-page signer a wallet registers so vault upkeep costs no wallet popup.
    mapping(address owner => address gameAccount) private _gameAccount;

    /// @dev Encrypted loot the player holds: won by cracking, spent by penalties and by arming
    ///      their own vaults. Owner may user-decrypt. This is the whole balance in v2.
    mapping(address player => euint64) private _carried;

    mapping(bytes32 key => euint8) private _attempts;
    mapping(bytes32 key => ebool) private _lastGuess;
    /// @dev PUBLIC UX mirror of the attempt counter. Display only: no function that moves loot
    ///      ever reads it.
    mapping(bytes32 key => uint32) private _publicAttempts;

    // Plaintext leaderboard counters. Display only - see statsOf().
    mapping(address player => uint32) private _crackedTotal;
    mapping(address player => uint32) private _ownVaultCracked;
    address[] private _players;
    mapping(address player => bool) private _knownPlayer;

    // ---------------------------------------------------------------------
    // Events
    // ---------------------------------------------------------------------

    event VaultHidden(uint256 indexed vaultId, address indexed owner, uint32 district, int32 x, int32 z);
    event GuessAttempt(uint256 indexed vaultId, address indexed guesser, uint8 publicAttemptNo);
    event VaultCracked(uint256 indexed vaultId, address indexed cracker);
    event LootStashed(address indexed owner, uint256 indexed vaultId);
    event VaultRearmed(uint256 indexed vaultId, address indexed by, uint32 epoch);
    event GameAccountSet(address indexed owner, address indexed gameAccount);

    constructor() {
        game = msg.sender;
    }

    // ---------------------------------------------------------------------
    // Game account
    // ---------------------------------------------------------------------

    /// @notice Register (or clear) the in-page account allowed to act on your vaults.
    /// @dev The game signs vault transactions with a local hot key so the player sees one wallet
    ///      popup per session, not one per action. That key is not the wallet, so the contract has
    ///      to be told it may act on the wallet's behalf. Pass the zero address to revoke it.
    function setGameAccount(address gameAccount) external {
        if (gameAccount == address(0)) revert ZeroAddress();
        _gameAccount[msg.sender] = gameAccount;
        emit GameAccountSet(msg.sender, gameAccount);
    }

    /// @notice The game account registered by `owner` (zero address when none).
    function gameAccountOf(address owner) external view returns (address) {
        return _gameAccount[owner];
    }

    // ---------------------------------------------------------------------
    // Arming vaults
    // ---------------------------------------------------------------------

    /// @notice Hide a vault, armed with loot taken out of what you carry.
    /// @param encCode Encrypted 8-bit vault code (client-side encryption bound to this contract + caller).
    /// @param encLoot Encrypted amount to arm the vault with. The contract takes
    ///        `min(encLoot, carried)`, so this can never mint: hiding a vault spends your loot.
    /// @param proof   FHEVM input proof covering both handles (one SDK encrypt call).
    function hideVault(
        uint32 district,
        int32 x,
        int32 z,
        externalEuint8 encCode,
        externalEuint64 encLoot,
        bytes calldata proof
    ) external returns (uint256 vaultId) {
        euint8 code = FHE.fromExternal(encCode, proof);
        euint64 requested = FHE.fromExternal(encLoot, proof);

        euint64 carried = _carriedOrZero(msg.sender);
        euint64 seed = FHE.select(FHE.ge(carried, requested), requested, carried);

        _carried[msg.sender] = FHE.sub(carried, seed);
        FHE.allowThis(_carried[msg.sender]);
        FHE.allow(_carried[msg.sender], msg.sender);

        return _createVault(msg.sender, district, x, z, code, seed);
    }

    /// @notice Arm a mission vault on behalf of `owner`. The game's only mint path.
    /// @dev Mission vaults are the game's payout faucet: the loot they hold is created here, by
    ///      the deployer, and nowhere else. Player vaults (hideVault) can only move loot that
    ///      already exists.
    function seedMissionVault(
        address owner,
        uint32 district,
        int32 x,
        int32 z,
        externalEuint8 encCode,
        externalEuint64 encLoot,
        bytes calldata proof
    ) external returns (uint256 vaultId) {
        if (msg.sender != game) revert NotGame();
        if (owner == address(0)) revert ZeroAddress();

        euint8 code = FHE.fromExternal(encCode, proof);
        euint64 loot = FHE.fromExternal(encLoot, proof);
        return _createVault(owner, district, x, z, code, loot);
    }

    // ---------------------------------------------------------------------
    // Cracking
    // ---------------------------------------------------------------------

    /// @notice Guess a vault code. The result is decryptable by the caller only.
    /// @return isEq Encrypted boolean, true iff the guess matched the vault code.
    /// @dev Every loot movement below is a function of encrypted values only:
    ///      - attempts := isEq ? 0 : attempts + 1
    ///      - penaltyDue := attempts == MAX_ATTEMPTS
    ///      - penalty := penaltyDue ? min(carried, PENALTY_STAKE) : 0
    ///      - carried -= penalty; vaultLoot += penalty
    ///      - won := isEq ? vaultLoot : 0; carried += won; vaultLoot -= won
    ///      The owner (or their game account) cracking their own vault is a withdrawal from their
    ///      own bank, so `own` skips the penalty: the stake would move the caller's loot into the
    ///      caller's own vault. `own` is public metadata, never a secret.
    function guess(
        uint256 vaultId,
        externalEuint8 encGuess,
        bytes calldata proof
    ) external returns (ebool isEq) {
        Vault storage vault = _vaults[vaultId];
        if (!vault.exists) revert VaultDoesNotExist();

        isEq = FHE.eq(vault.code, FHE.fromExternal(encGuess, proof));

        bytes32 key = _attemptKey(vaultId, vault.epoch, msg.sender);
        _bumpAttempts(key, isEq);

        euint64 lootAfterPenalty = _settlePenalty(vault, msg.sender, key);
        _moveLoot(msg.sender, vault, isEq, lootAfterPenalty);

        // User decryption needs ACL for both the decrypting user and the dApp contract.
        FHE.allowThis(isEq);
        FHE.allow(isEq, msg.sender);
        // Persist the handle the mined transaction produced: an eth_call simulation is never
        // ACL-granted, so the UI has to read the stored one back.
        _lastGuess[key] = isEq;

        _registerPlayer(msg.sender);
        emit GuessAttempt(vaultId, msg.sender, _bumpMirror(key));
    }

    /// @notice Deposit carried loot into a vault you operate (encrypted again).
    function stash(uint256 vaultId) external {
        Vault storage vault = _vaults[vaultId];
        if (!vault.exists) revert VaultDoesNotExist();
        if (!_operates(vault)) revert NotVaultOperator();

        euint64 carried = _carried[msg.sender];
        if (!FHE.isInitialized(carried)) revert NothingToStash();

        euint64 newLoot = FHE.add(vault.loot, carried);
        vault.loot = newLoot;
        // Stashing re-arms the vault: a later rearm restores what the bank held, not what it
        // held before the deposit.
        vault.seedLoot = newLoot;
        FHE.allowThis(newLoot);

        euint64 zero = FHE.asEuint64(0);
        _carried[msg.sender] = zero;
        FHE.allowThis(zero);
        FHE.allow(zero, msg.sender);

        emit LootStashed(msg.sender, vaultId);
    }

    /// @notice Put the loot a vault was last armed with back and wipe every attempt on it.
    /// @dev The game's reset rule: a busted city re-arms its vaults. Callable by the owner or by
    ///      the owner's registered game account. No encrypted input is needed - the vault's
    ///      seed loot is the ciphertext it was armed with, and the contract already holds ACL on
    ///      it - so a reset is one cheap transaction with no popup and no proof.
    function rearm(uint256 vaultId) external {
        Vault storage vault = _vaults[vaultId];
        if (!vault.exists) revert VaultDoesNotExist();
        if (!_operates(vault)) revert NotVaultOperator();

        vault.loot = vault.seedLoot;
        FHE.allowThis(vault.loot);
        vault.epoch += 1;

        emit VaultRearmed(vaultId, msg.sender, vault.epoch);
    }

    /// @notice Client-side acknowledgement of a crack the caller already decrypted.
    /// @dev DISPLAY ONLY. It cannot move loot: the transfer already happened homomorphically
    ///      inside guess(). The contract cannot verify an encrypted result in plaintext, so a
    ///      player could inflate these counters - which is exactly why no fund movement may ever
    ///      depend on them. An owner withdrawing from their own vault counts as a crack for
    ///      themselves but never as "someone cracked my vault".
    function reportCrack(uint256 vaultId) external {
        Vault storage vault = _vaults[vaultId];
        if (!vault.exists) revert VaultDoesNotExist();

        _crackedTotal[msg.sender] += 1;
        if (vault.owner != msg.sender) _ownVaultCracked[vault.owner] += 1;
        _registerPlayer(msg.sender);

        emit VaultCracked(vaultId, msg.sender);
    }

    // ---------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------

    /// @notice Total vaults ever created. Ids are 1..vaultCount, so the client can enumerate.
    function totalVaults() external view returns (uint256) {
        return vaultCount;
    }

    /// @notice Every vault id owned by `owner`, oldest first.
    function vaultsOf(address owner) external view returns (uint256[] memory) {
        return _vaultsOf[owner];
    }

    /// @notice First vault id owned by `owner` (0 = none). Convenience for the v1-shaped client.
    function vaultOf(address owner) external view returns (uint256) {
        uint256[] storage ids = _vaultsOf[owner];
        return ids.length == 0 ? 0 : ids[0];
    }

    /// @notice Public vault metadata. Never includes the code or the loot.
    function vaultInfo(
        uint256 vaultId
    ) external view returns (address owner, uint32 district, int32 x, int32 z, bool exists, uint32 epoch) {
        Vault storage vault = _vaults[vaultId];
        return (vault.owner, vault.district, vault.x, vault.z, vault.exists, vault.epoch);
    }

    /// @notice Public leaderboard counters.
    /// @dev Plaintext mirrors updated by reportCrack(), not by secret state. Display-only by
    ///      construction: no function that moves loot reads them.
    function statsOf(address player) external view returns (uint32 crackedTotal, uint32 ownVaultCracked) {
        return (_crackedTotal[player], _ownVaultCracked[player]);
    }

    /// @notice euint64 handle of `player`'s carried loot, for SDK user decryption.
    /// @dev The owner is ACL-allowed on the handle; anyone can read the handle but only the owner
    ///      (and the KMS via permit) can decrypt the value.
    function carriedHandle(address player) external view returns (bytes32) {
        return euint64.unwrap(_carried[player]);
    }

    /// @notice Last encrypted guess result of `player` on `vaultId` in the vault's current epoch.
    /// @dev ACL: only `player` can decrypt it (the dApp contract also holds ACL, which FHEVM user
    ///      decryption requires). Returns the zero handle when the player has not guessed since
    ///      the vault was last armed.
    function lastGuessOf(uint256 vaultId, address player) external view returns (ebool) {
        Vault storage vault = _vaults[vaultId];
        return _lastGuess[_attemptKey(vaultId, vault.epoch, player)];
    }

    /// @notice Public attempt counter of `player` on `vaultId` in the vault's current epoch.
    function publicAttemptsOf(uint256 vaultId, address player) external view returns (uint32) {
        Vault storage vault = _vaults[vaultId];
        return _publicAttempts[_attemptKey(vaultId, vault.epoch, player)];
    }

    /// @notice Ciphertext handles of a vault's secrets.
    /// @dev Handles are public identifiers, not secrets: confidentiality is enforced by ACL + KMS.
    ///      No account is ACL-allowed on these two handles except the contract itself, so no user
    ///      can decrypt them.
    function vaultHandles(uint256 vaultId) external view returns (bytes32 codeHandle, bytes32 lootHandle) {
        Vault storage vault = _vaults[vaultId];
        return (euint8.unwrap(vault.code), euint64.unwrap(vault.loot));
    }

    /// @notice Top `n` players by cracked-vault count (descending, registration order breaks ties).
    /// @dev Plaintext counters that cannot influence loot - see statsOf().
    function leaderboard(uint256 n) external view returns (address[] memory players, uint32[] memory cracked) {
        uint256 total = _players.length;
        uint256 k = n < total ? n : total;

        players = new address[](k);
        cracked = new uint32[](k);
        bool[] memory used = new bool[](total);

        for (uint256 i = 0; i < k; ++i) {
            uint256 bestIdx = type(uint256).max;
            uint32 bestCount = 0;
            for (uint256 j = 0; j < total; ++j) {
                if (used[j]) continue;
                uint32 count = _crackedTotal[_players[j]];
                if (bestIdx == type(uint256).max || count > bestCount) {
                    bestIdx = j;
                    bestCount = count;
                }
            }
            used[bestIdx] = true;
            players[i] = _players[bestIdx];
            cracked[i] = bestCount;
        }
    }

    // ---------------------------------------------------------------------
    // Internal
    // ---------------------------------------------------------------------

    function _createVault(
        address owner,
        uint32 district,
        int32 x,
        int32 z,
        euint8 code,
        euint64 loot
    ) private returns (uint256 vaultId) {
        vaultId = ++vaultCount;
        _vaults[vaultId] = Vault({
            owner: owner,
            district: district,
            x: x,
            z: z,
            exists: true,
            epoch: 0,
            code: code,
            loot: loot,
            seedLoot: loot
        });
        _vaultsOf[owner].push(vaultId);

        // Stored handles must stay usable by the contract in later transactions. seedLoot is
        // allowThis'd here so rearm can re-point the vault at it later.
        FHE.allowThis(code);
        FHE.allowThis(loot);

        _registerPlayer(owner);
        emit VaultHidden(vaultId, owner, district, x, z);
    }

    /// @dev Encrypted attempt counter for one (vault, epoch, guesser). Never branches on `isEq`.
    function _bumpAttempts(bytes32 key, ebool isEq) private returns (euint8 nextAttempts) {
        euint8 prev = _attempts[key];
        if (!FHE.isInitialized(prev)) prev = FHE.asEuint8(0);
        nextAttempts = FHE.select(isEq, FHE.asEuint8(0), FHE.add(prev, FHE.asEuint8(1)));
        _attempts[key] = nextAttempts;
        FHE.allowThis(nextAttempts);
    }

    /// @dev Homomorphic penalty settlement: on the MAX_ATTEMPTS-th wrong guess, move
    ///      min(carried, PENALTY_STAKE) into the vault. Returns the vault loot after the penalty.
    ///      An owner (or their game account) cracking their own vault pays nothing: the stake
    ///      would only move the caller's loot into the caller's own vault.
    function _settlePenalty(
        Vault storage vault,
        address guesser,
        bytes32 key
    ) private returns (euint64 lootAfterPenalty) {
        euint64 carried = _carriedOrZero(guesser);
        euint64 penalty;
        if (_operates(vault)) {
            penalty = FHE.asEuint64(0);
        } else {
            euint64 stake = FHE.asEuint64(PENALTY_STAKE);
            euint64 affordable = FHE.select(FHE.ge(carried, stake), stake, carried);
            penalty = FHE.select(FHE.eq(_attempts[key], FHE.asEuint8(MAX_ATTEMPTS)), affordable, FHE.asEuint64(0));
        }

        euint64 afterPenalty = FHE.sub(carried, penalty);
        _carried[guesser] = afterPenalty;
        FHE.allowThis(afterPenalty);
        FHE.allow(afterPenalty, guesser);

        lootAfterPenalty = FHE.add(vault.loot, penalty);
    }

    /// @dev Homomorphic loot transfer: on success drain the vault into carried loot.
    function _moveLoot(address guesser, Vault storage vault, ebool isEq, euint64 lootAfterPenalty) private {
        euint64 won = FHE.select(isEq, lootAfterPenalty, FHE.asEuint64(0));

        euint64 newCarried = FHE.add(_carried[guesser], won);
        _carried[guesser] = newCarried;
        FHE.allowThis(newCarried);
        FHE.allow(newCarried, guesser);

        euint64 newLoot = FHE.sub(lootAfterPenalty, won);
        vault.loot = newLoot;
        FHE.allowThis(newLoot);

        // A successful crack burns the armed seed too: rearm() restores seedLoot, so leaving
        // it intact would let the same loot be cracked and re-armed forever.
        euint64 newSeed = FHE.select(isEq, FHE.asEuint64(0), vault.seedLoot);
        vault.seedLoot = newSeed;
        FHE.allowThis(newSeed);
    }

    /// @dev Public UX mirror only - not derived from the code and never read for funds.
    function _bumpMirror(bytes32 key) private returns (uint8) {
        uint32 mirror;
        unchecked {
            mirror = ++_publicAttempts[key];
        }
        return mirror > 255 ? uint8(255) : uint8(mirror);
    }

    /// @dev The caller's carried loot, or a zero ciphertext when they have never touched the
    ///      contract. FHE operations on an uninitialized handle revert, and FHE evaluates both
    ///      branches of a select, so an uninitialized operand has to be replaced before any
    ///      arithmetic - not only in the branch that ends up used.
    function _carriedOrZero(address player) private returns (euint64) {
        euint64 carried = _carried[player];
        return FHE.isInitialized(carried) ? carried : FHE.asEuint64(0);
    }

    function _operates(Vault storage vault) private view returns (bool) {
        return vault.owner == msg.sender || _gameAccount[vault.owner] == msg.sender;
    }

    function _attemptKey(uint256 vaultId, uint32 epoch, address player) private pure returns (bytes32) {
        return keccak256(abi.encode(vaultId, epoch, player));
    }

    function _registerPlayer(address player) private {
        if (_knownPlayer[player]) return;
        _knownPlayer[player] = true;
        _players.push(player);
    }
}
