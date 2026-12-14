// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, ebool, euint8, euint64, externalEuint8} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @title  CipherVault
/// @notice On-chain half of Cipher City: encrypted vaults holding encrypted loot.
///         Every wallet may hide one vault with a secret 8-bit code. Other players
///         guess the code; a correct guess moves the vault loot to the guesser
///         (carried), three wrong guesses move a fixed penalty stake from the
///         guesser's balance into the vault. Everything that decides money
///         movement is encrypted and evaluated homomorphically on the FHEVM
///         coprocessor - the contract never branches on a secret.
/// @dev    Confidentiality boundary: the FHEVM ACL + KMS. Handles are public
///         ciphertext identifiers (they appear in storage and in the getters
///         below); the *values* are only decryptable by accounts the contract
///         granted with FHE.allow / FHE.allowThis.
contract CipherVault is ZamaEthereumConfig {
    // ---------------------------------------------------------------------
    // Errors
    // ---------------------------------------------------------------------

    /// @dev One vault per wallet (the pinned ABI exposes vaultOf(address) -> uint256).
    error VaultAlreadyExists();
    error VaultDoesNotExist();
    /// @dev Guessing your own vault would let you recycle penalties into your own loot.
    error CannotGuessOwnVault();
    error NoVault();
    error NothingToStash();

    // ---------------------------------------------------------------------
    // Tunables (demo loot units - the game economy has no real-world value)
    // ---------------------------------------------------------------------

    /// @notice Fixed stake moved from the guesser's balance into the vault on the 3rd wrong guess.
    uint64 public constant PENALTY_STAKE = 100;
    /// @notice Starter balance minted (encrypted) the first time a wallet hides a vault.
    uint64 public constant STARTER_BALANCE = 0; // broke start: the vault loop funds the player, not a mint
    /// @notice Wrong attempts that trigger the penalty stake.
    uint8 public constant MAX_ATTEMPTS = 3;

    // ---------------------------------------------------------------------
    // Encrypted + public state
    // ---------------------------------------------------------------------

    struct Vault {
        // Public metadata.
        address owner;
        uint32 district;
        int32 x;
        int32 z;
        bool exists;
        // Secrets. Never returned in plaintext, never branched on.
        euint8 code;
        euint64 loot;
    }

    uint256 private _vaultCount;
    mapping(uint256 vaultId => Vault) private _vaults;
    mapping(address player => uint256 vaultId) private _vaultOf;

    /// @dev Encrypted spendable balance (penalty source). Owner may user-decrypt.
    mapping(address player => euint64) private _balance;
    /// @dev Encrypted loot carried after cracks, lost/kept by the client chase loop. Owner may user-decrypt.
    mapping(address player => euint64) private _carried;

    /// @dev Encrypted wrong-attempt counter per (vault, guesser). Drives the penalty homomorphically.
    mapping(uint256 vaultId => mapping(address guesser => euint8)) private _attempts;

    /// @dev Last encrypted guess result per (vault, guesser). The client must decrypt the
    ///      handle produced by the mined transaction - an eth_call simulated handle is
    ///      never ACL-granted - so guess() persists it here and the UI reads it back.
    mapping(uint256 vaultId => mapping(address player => ebool)) private _lastGuess;

    /// @dev PUBLIC UX mirror of the attempt counter. Display only: no function
    ///      that moves funds ever reads it. Reset by reportCrack.
    mapping(uint256 vaultId => mapping(address guesser => uint32)) private _publicAttempts;

    // Plaintext leaderboard counters. Display only - see statsOf().
    mapping(address player => uint32) private _crackedTotal;
    mapping(address player => uint32) private _ownVaultCracked;
    address[] private _players;
    mapping(address player => bool) private _knownPlayer;

    // ---------------------------------------------------------------------
    // Events (pinned ABI)
    // ---------------------------------------------------------------------

    event VaultHidden(uint256 indexed vaultId, address indexed owner, uint32 district, int32 x, int32 z);
    event GuessAttempt(uint256 indexed vaultId, address indexed guesser, uint8 publicAttemptNo);
    event VaultCracked(uint256 indexed vaultId, address indexed cracker);
    event LootStashed(address indexed owner, uint256 indexed vaultId);

    // ---------------------------------------------------------------------
    // Player actions
    // ---------------------------------------------------------------------

    /// @notice Hide a vault for the caller. Seeds the loot with on-chain verifiable randomness.
    /// @param encCode Encrypted 8-bit vault code (client-side encryption bound to this contract + caller).
    /// @param proof   FHEVM input proof for `encCode`.
    /// @dev The pinned ABI types the code as euint8, so the UI must map its 3-digit pad into one
    ///      byte (restrict to 000-255 or derive a byte deterministically on both hide and guess).
    function hideVault(
        uint32 district,
        int32 x,
        int32 z,
        externalEuint8 encCode,
        bytes calldata proof
    ) external returns (uint256 vaultId) {
        if (_vaultOf[msg.sender] != 0) revert VaultAlreadyExists();

        euint8 code = FHE.fromExternal(encCode, proof);
        euint64 loot = FHE.randEuint64();

        vaultId = ++_vaultCount;
        _vaults[vaultId] = Vault({
            owner: msg.sender,
            district: district,
            x: x,
            z: z,
            exists: true,
            code: code,
            loot: loot
        });
        _vaultOf[msg.sender] = vaultId;

        // Stored handles must stay usable by the contract in later transactions.
        FHE.allowThis(code);
        FHE.allowThis(loot);

        _mintStarter(msg.sender);
        _registerPlayer(msg.sender);

        emit VaultHidden(vaultId, msg.sender, district, x, z);
    }

    /// @notice Guess a vault code. The result is decryptable by the caller only.
    /// @return isEq Encrypted boolean, true iff the guess matched the vault code.
    /// @dev Every money movement below is a function of encrypted values only:
    ///      - attempts := isEq ? 0 : attempts + 1 (reset only on success)
    ///      - penaltyDue := attempts == 3
    ///      - penalty := penaltyDue ? min(balance, PENALTY_STAKE) : 0
    ///      - balance -= penalty; vaultLoot += penalty
    ///      - won := isEq ? vaultLoot : 0; carried += won; vaultLoot -= won
    ///      A malicious caller cannot influence any of it beyond the encrypted guess.
    function guess(
        uint256 vaultId,
        externalEuint8 encGuess,
        bytes calldata proof
    ) external returns (ebool isEq) {
        Vault storage vault = _vaults[vaultId];
        if (!vault.exists) revert VaultDoesNotExist();
        if (vault.owner == msg.sender) revert CannotGuessOwnVault();

        euint8 guessValue = FHE.fromExternal(encGuess, proof);

        isEq = FHE.eq(vault.code, guessValue);

        euint8 nextAttempts = FHE.select(
            isEq,
            FHE.asEuint8(0),
            FHE.add(_attempts[vaultId][msg.sender], FHE.asEuint8(1))
        );
        _attempts[vaultId][msg.sender] = nextAttempts;
        FHE.allowThis(nextAttempts);

        ebool penaltyDue = FHE.eq(nextAttempts, FHE.asEuint8(MAX_ATTEMPTS));

        euint64 lootAfterPenalty = _applyPenalty(msg.sender, vault.loot, penaltyDue);
        _moveLoot(msg.sender, vault, isEq, lootAfterPenalty);

        // User decryption in FHEVM requires ACL for BOTH the decrypting user and
        // the dApp contract. allowThis never exposes the value to any other user;
        // FHE.allow(isEq, msg.sender) is the only user grant.
        FHE.allowThis(isEq);
        FHE.allow(isEq, msg.sender);
        // Persist the handle the mined transaction actually produced so the
        // guesser can user-decrypt it later (simulated handles are not granted).
        _lastGuess[vaultId][msg.sender] = isEq;

        // Public UX mirror only - not derived from the code and never read for funds.
        uint32 mirror;
        unchecked {
            mirror = ++_publicAttempts[vaultId][msg.sender];
        }
        emit GuessAttempt(vaultId, msg.sender, mirror > 255 ? uint8(255) : uint8(mirror));
    }

    /// @notice Deposit carried loot into your own vault (encrypted again).
    function stash() external {
        uint256 vaultId = _vaultOf[msg.sender];
        if (vaultId == 0) revert NoVault();

        euint64 carried = _carried[msg.sender];
        if (!FHE.isInitialized(carried)) revert NothingToStash();

        Vault storage vault = _vaults[vaultId];

        euint64 newLoot = FHE.add(vault.loot, carried);
        vault.loot = newLoot;
        FHE.allowThis(newLoot);

        euint64 zero = FHE.asEuint64(0);
        _carried[msg.sender] = zero;
        FHE.allowThis(zero);
        FHE.allow(zero, msg.sender);

        emit LootStashed(msg.sender, vaultId);
    }

    /// @notice Client-side acknowledgement of a crack the caller already decrypted.
    /// @dev DISPLAY ONLY. It cannot move funds: the loot transfer already happened
    ///      homomorphically inside guess(). The contract cannot verify the encrypted
    ///      result in plaintext, so a player could inflate these counters - which is
    ///      exactly why no fund movement may ever depend on them.
    function reportCrack(uint256 vaultId) external {
        Vault storage vault = _vaults[vaultId];
        if (!vault.exists) revert VaultDoesNotExist();
        if (vault.owner == msg.sender) revert CannotGuessOwnVault();

        _crackedTotal[msg.sender] += 1;
        _ownVaultCracked[vault.owner] += 1;
        _publicAttempts[vaultId][msg.sender] = 0;
        _registerPlayer(msg.sender);

        emit VaultCracked(vaultId, msg.sender);
    }

    // ---------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------

    /// @notice Vault id owned by `player` (0 = none).
    function vaultOf(address player) external view returns (uint256) {
        return _vaultOf[player];
    }

    /// @notice Public vault metadata. Never includes the code or the loot.
    function vaultInfo(
        uint256 vaultId
    ) external view returns (address owner, uint32 district, int32 x, int32 z, bool exists) {
        Vault storage vault = _vaults[vaultId];
        return (vault.owner, vault.district, vault.x, vault.z, vault.exists);
    }

    /// @notice Public leaderboard counters.
    /// @dev These are plaintext mirrors updated by reportCrack(), not by secret state.
    ///      They are display-only by construction: no function that moves funds reads
    ///      them, so inflating them cannot steal or mint loot. The authoritative
    ///      success bit and attempt counter stay encrypted.
    function statsOf(address player) external view returns (uint32 crackedTotal, uint32 ownVaultCracked) {
        return (_crackedTotal[player], _ownVaultCracked[player]);
    }

    /// @notice euint64 handle of `player`'s balance, for SDK user decryption.
    /// @dev The owner is ACL-allowed on the handle; anyone can read the handle but
    ///      only the owner (and KMS via permit) can decrypt the value.
    function balanceHandle(address player) external view returns (bytes32) {
        return euint64.unwrap(_balance[player]);
    }

    /// @notice euint64 handle of `player`'s carried loot, for SDK user decryption.
    function carriedHandle(address player) external view returns (bytes32) {
        return euint64.unwrap(_carried[player]);
    }

    /// @notice Last encrypted guess result of `player` on `vaultId`.
    /// @dev ACL: only `player` can decrypt it (the dApp contract also holds ACL,
    ///      which FHEVM user decryption requires). Returns the zero handle if the
    ///      player never guessed on this vault.
    function lastGuessOf(uint256 vaultId, address player) external view returns (ebool) {
        return _lastGuess[vaultId][player];
    }

    /// @notice Ciphertext handles of a vault's secrets.
    /// @dev Handles are public identifiers, not secrets: FHEVM confidentiality is
    ///      enforced by ACL + KMS. No account is ACL-allowed on these two handles
    ///      except the contract itself, so no user can decrypt them.
    function vaultHandles(uint256 vaultId) external view returns (bytes32 codeHandle, bytes32 lootHandle) {
        Vault storage vault = _vaults[vaultId];
        return (euint8.unwrap(vault.code), euint64.unwrap(vault.loot));
    }

    /// @notice Top `n` players by cracked-vault count (descending, registration order breaks ties).
    /// @dev Plaintext counters that cannot influence funds - see statsOf(). If the
    ///      counters are later made encrypted, this view becomes the public
    ///      decryption path (makePubliclyDecryptable + KMS proof) and the UI reads
    ///      the settled values.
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
    // Internal - all encrypted-state updates stay homomorphic
    // ---------------------------------------------------------------------

    /// @dev Homomorphic penalty settlement. Never branches on `penaltyDue`.
    ///      Returns the vault loot after the penalty was added.
    function _applyPenalty(
        address guesser,
        euint64 vaultLoot,
        ebool penaltyDue
    ) private returns (euint64 lootAfterPenalty) {
        euint64 balance = _balance[guesser];
        euint64 stake = FHE.asEuint64(PENALTY_STAKE);
        // Never take more than the guesser owns.
        euint64 affordable = FHE.select(FHE.ge(balance, stake), stake, balance);
        euint64 penalty = FHE.select(penaltyDue, affordable, FHE.asEuint64(0));

        euint64 newBalance = FHE.sub(balance, penalty);
        _balance[guesser] = newBalance;
        FHE.allowThis(newBalance);
        FHE.allow(newBalance, guesser);

        lootAfterPenalty = FHE.add(vaultLoot, penalty);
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
    }

    function _mintStarter(address player) private {
        if (FHE.isInitialized(_balance[player])) return;
        euint64 starter = FHE.asEuint64(STARTER_BALANCE);
        _balance[player] = starter;
        FHE.allowThis(starter);
        FHE.allow(starter, player);
    }

    function _registerPlayer(address player) private {
        if (_knownPlayer[player]) return;
        _knownPlayer[player] = true;
        _players.push(player);
    }
}
