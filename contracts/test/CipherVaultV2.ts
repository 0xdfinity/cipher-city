import { ethers, fhevm } from 'hardhat';
import { expect } from 'chai';
import { FhevmType } from '@fhevm/hardhat-plugin';
import type { HardhatEthersSigner } from '@nomicfoundation/hardhat-ethers/signers';

// Dynamic ethers contract: method names come from the compiled ABI. Without
// typechain bindings the shape is not statically known, so this is an explicit any.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type CipherVaultV2 = any;

type Signers = {
  game: HardhatEthersSigner;
  alice: HardhatEthersSigner;
  bob: HardhatEthersSigner;
  carol: HardhatEthersSigner;
};

const UINT64_MOD = 2n ** 64n;

async function deployFixture() {
  const factory = await ethers.getContractFactory('CipherVaultV2');
  const vault = (await factory.deploy()) as unknown as CipherVaultV2;
  await vault.waitForDeployment();
  return { vault };
}

/** Encrypt a code and (optionally) a loot amount in one input proof, bound to the vault. */
async function encryptInput(vaultAddress: string, user: string, code: number, loot?: bigint) {
  const input = fhevm.createEncryptedInput(vaultAddress, user).add8(code);
  if (loot !== undefined) input.add64(loot);
  const enc = await input.encrypt();
  return { codeHandle: enc.handles[0], lootHandle: loot !== undefined ? enc.handles[1] : undefined, proof: enc.inputProof };
}

/** The game's mint path: a mission vault for `owner` holding the chosen loot. */
async function seed(
  vault: CipherVaultV2,
  game: HardhatEthersSigner,
  owner: string,
  code: number,
  loot: bigint,
  district = 1,
  x = 0,
  z = 0,
) {
  const addr = await vault.getAddress();
  const enc = await encryptInput(addr, game.address, code, loot);
  const tx = await vault
    .connect(game)
    .seedMissionVault(owner, district, x, z, enc.codeHandle, enc.lootHandle, enc.proof);
  return tx.wait();
}

/** Hide a vault, arming it with up to `loot` out of the caller's carried loot. */
async function hide(
  vault: CipherVaultV2,
  signer: HardhatEthersSigner,
  code: number,
  loot: bigint,
  district = 1,
  x = 0,
  z = 0,
) {
  const addr = await vault.getAddress();
  const enc = await encryptInput(addr, signer.address, code, loot);
  const tx = await vault.connect(signer).hideVault(district, x, z, enc.codeHandle, enc.lootHandle, enc.proof);
  return tx.wait();
}

/** Submit a guess and return the stored result handle (the one the mined tx ACL-granted). */
async function guess(vault: CipherVaultV2, signer: HardhatEthersSigner, vaultId: bigint, code: number) {
  const addr = await vault.getAddress();
  const enc = await encryptInput(addr, signer.address, code);
  const receipt = await (await vault.connect(signer).guess(vaultId, enc.codeHandle, enc.proof)).wait();
  const handle = await vault.lastGuessOf(vaultId, signer.address);
  return { handle, receipt };
}

async function carriedOf(vault: CipherVaultV2, vaultAddress: string, signer: HardhatEthersSigner) {
  const handle = await vault.carriedHandle(signer.address);
  if (handle === ethers.ZeroHash) return 0n;
  return fhevm.userDecryptEuint(FhevmType.euint64, handle, vaultAddress, signer);
}

async function lootOf(vault: CipherVaultV2, vaultId: bigint) {
  return fhevm.debugger.decryptEuint(FhevmType.euint64, (await vault.vaultHandles(vaultId)).lootHandle);
}

/** Assert that a decryption promise is rejected (ACL denied). */
async function expectRejected(promise: Promise<unknown>) {
  let rejected = false;
  try {
    await promise;
  } catch {
    rejected = true;
  }
  expect(rejected, 'expected decryption to be rejected').to.eq(true);
}

describe('CipherVaultV2', function () {
  let signers: Signers;
  let vault: CipherVaultV2;
  let vaultAddress: string;

  before(async function () {
    const ethSigners: HardhatEthersSigner[] = await ethers.getSigners();
    signers = {
      game: ethSigners[0],
      alice: ethSigners[1],
      bob: ethSigners[2],
      carol: ethSigners[3],
    };
  });

  beforeEach(async function () {
    if (!fhevm.isMock) {
      console.warn('CipherVaultV2 tests require the FHEVM mock environment');
      this.skip();
    }
    ({ vault } = await deployFixture());
    vaultAddress = await vault.getAddress();
  });

  it('reports its ABI version and the game account that may seed mission vaults', async function () {
    expect(await vault.VERSION()).to.eq(2n);
    expect(await vault.game()).to.eq(signers.game.address);
  });

  it('seedMissionVault mints the chosen loot and is callable by the game only', async function () {
    const receipt = await seed(vault, signers.game, signers.bob.address, 42, 2500n, 7, 10, -4);

    await expect(receipt)
      .to.emit(vault, 'VaultHidden')
      .withArgs(1n, signers.bob.address, 7n, 10n, -4n);

    const info = await vault.vaultInfo(1n);
    expect(info.owner).to.eq(signers.bob.address);
    expect(info.district).to.eq(7n);
    expect(info.x).to.eq(10n);
    expect(info.z).to.eq(-4n);
    expect(info.exists).to.eq(true);
    expect(info.epoch).to.eq(0n);

    // The loot is exactly what the game chose - no randomness, no 19-digit number.
    expect(await lootOf(vault, 1n)).to.eq(2500n);

    const enc = await encryptInput(vaultAddress, signers.alice.address, 1, 10n);
    await expect(
      vault
        .connect(signers.alice)
        .seedMissionVault(signers.alice.address, 0, 0, 0, enc.codeHandle, enc.lootHandle, enc.proof),
    ).to.be.revertedWithCustomError(vault, 'NotGame');
  });

  it('lets one wallet hide many vaults and enumerates them', async function () {
    await seed(vault, signers.game, signers.bob.address, 42, 500n);
    await hide(vault, signers.bob, 7, 0n, 2, 5, 5);
    await hide(vault, signers.bob, 8, 0n, 3, 9, 9);

    expect(await vault.totalVaults()).to.eq(3n);
    expect(await vault.vaultsOf(signers.bob.address)).to.deep.eq([1n, 2n, 3n]);
    expect(await vault.vaultOf(signers.bob.address)).to.eq(1n);
    expect(await vault.vaultsOf(signers.alice.address)).to.deep.eq([]);
    expect(await vault.vaultOf(signers.alice.address)).to.eq(0n);
  });

  it('arms a player vault out of carried loot, so hiding a vault can never mint', async function () {
    // Bob holds 300 (won earlier); he asks for 500 and gets what he actually has.
    await seed(vault, signers.game, signers.bob.address, 42, 300n);
    await guess(vault, signers.bob, 1n, 42); // withdraw: carried = 300, vault drained
    expect(await carriedOf(vault, vaultAddress, signers.bob)).to.eq(300n);

    await hide(vault, signers.bob, 7, 500n, 2);
    expect(await lootOf(vault, 2n)).to.eq(300n);
    expect(await carriedOf(vault, vaultAddress, signers.bob)).to.eq(0n);

    // Asking for less than you carry arms the smaller amount and leaves the rest.
    await seed(vault, signers.game, signers.bob.address, 43, 900n);
    await guess(vault, signers.bob, 3n, 43);
    expect(await carriedOf(vault, vaultAddress, signers.bob)).to.eq(900n);

    await hide(vault, signers.bob, 9, 400n, 4);
    expect(await lootOf(vault, 4n)).to.eq(400n);
    expect(await carriedOf(vault, vaultAddress, signers.bob)).to.eq(500n);

    // A broke player can still hide a vault - it just holds nothing.
    await hide(vault, signers.carol, 5, 2500n, 5);
    expect(await lootOf(vault, 5n)).to.eq(0n);
  });

  it('lets the owner crack their own vault as a withdrawal, and own guesses cost no penalty', async function () {
    await seed(vault, signers.game, signers.bob.address, 42, 2500n);
    await seed(vault, signers.game, signers.bob.address, 43, 1000n);
    await seed(vault, signers.game, signers.alice.address, 7, 100n);
    await guess(vault, signers.alice, 3n, 7); // alice carries 100

    // Bob cracks his own mission vault.
    const { handle } = await guess(vault, signers.bob, 1n, 42);
    expect(await fhevm.userDecryptEbool(handle, vaultAddress, signers.bob)).to.eq(true);
    expect(await carriedOf(vault, vaultAddress, signers.bob)).to.eq(2500n);
    expect(await lootOf(vault, 1n)).to.eq(0n);

    // Three wrong guesses on his other vault move nothing: no stake, no loot.
    await guess(vault, signers.bob, 2n, 1);
    await guess(vault, signers.bob, 2n, 2);
    await guess(vault, signers.bob, 2n, 3);
    expect(await carriedOf(vault, vaultAddress, signers.bob)).to.eq(2500n);
    expect(await lootOf(vault, 2n)).to.eq(1000n);
  });

  it('a correct rival guess drains the vault into the guesser, and only the guesser can read the result', async function () {
    await seed(vault, signers.game, signers.bob.address, 42, 2500n);

    const { handle } = await guess(vault, signers.alice, 1n, 42);

    expect(await fhevm.userDecryptEbool(handle, vaultAddress, signers.alice)).to.eq(true);
    await expectRejected(fhevm.userDecryptEbool(handle, vaultAddress, signers.bob));
    await expectRejected(fhevm.userDecryptEbool(handle, vaultAddress, signers.game));

    expect(await carriedOf(vault, vaultAddress, signers.alice)).to.eq(2500n);
    expect(await lootOf(vault, 1n)).to.eq(0n);
  });

  it('three wrong guesses move min(carried, PENALTY_STAKE) out of carried loot into the vault', async function () {
    await seed(vault, signers.game, signers.bob.address, 42, 500n); // target
    await seed(vault, signers.game, signers.alice.address, 7, 300n);
    await guess(vault, signers.alice, 2n, 7); // alice carries 300
    const stake: bigint = await vault.PENALTY_STAKE();
    expect(stake).to.eq(100n);

    await guess(vault, signers.alice, 1n, 41);
    await guess(vault, signers.alice, 1n, 43);
    expect(await carriedOf(vault, vaultAddress, signers.alice)).to.eq(300n);

    await guess(vault, signers.alice, 1n, 44); // 3rd wrong -> penalty
    expect(await carriedOf(vault, vaultAddress, signers.alice)).to.eq(300n - stake);
    expect(await lootOf(vault, 1n)).to.eq(500n + stake);

    // The counter is past MAX_ATTEMPTS: no second penalty until a success resets it.
    await guess(vault, signers.alice, 1n, 45);
    expect(await carriedOf(vault, vaultAddress, signers.alice)).to.eq(300n - stake);

    // Success drains the penalty-inflated vault.
    await guess(vault, signers.alice, 1n, 42);
    expect(await carriedOf(vault, vaultAddress, signers.alice)).to.eq(800n);
    expect(await lootOf(vault, 1n)).to.eq(0n);

    // A player with nothing to lose pays nothing.
    await seed(vault, signers.game, signers.bob.address, 43, 400n);
    await guess(vault, signers.carol, 3n, 1);
    await guess(vault, signers.carol, 3n, 2);
    await guess(vault, signers.carol, 3n, 3);
    expect(await lootOf(vault, 3n)).to.eq(400n);
  });

  it('rearm bumps the epoch and wipes every attempt without resurrecting paid loot', async function () {
    await seed(vault, signers.game, signers.bob.address, 42, 2500n);
    await seed(vault, signers.game, signers.alice.address, 7, 100n);
    await guess(vault, signers.alice, 2n, 7);

    const first = await guess(vault, signers.alice, 1n, 41);
    expect(await fhevm.userDecryptEbool(first.handle, vaultAddress, signers.alice)).to.eq(false);
    expect(await vault.publicAttemptsOf(1n, signers.alice.address)).to.eq(1n);

    // Bob is cracked: the vault is empty and nobody can loot it again.
    await guess(vault, signers.alice, 1n, 42);
    expect(await lootOf(vault, 1n)).to.eq(0n);
    expect(await carriedOf(vault, vaultAddress, signers.alice)).to.eq(2600n);

    const receipt = await (await vault.connect(signers.bob).rearm(1n)).wait();
    await expect(receipt).to.emit(vault, 'VaultRearmed').withArgs(1n, signers.bob.address, 1n);

    expect((await vault.vaultInfo(1n)).epoch).to.eq(1n);
    // A successful crack burns the armed seed: re-arming must never restore loot that was paid.
    expect(await lootOf(vault, 1n)).to.eq(0n);

    // The old epoch's result handle and attempt mirror are gone: the vault starts clean.
    expect(await vault.lastGuessOf(1n, signers.alice.address)).to.eq(ethers.ZeroHash);
    expect(await vault.publicAttemptsOf(1n, signers.alice.address)).to.eq(0n);

    // A fresh wrong guess counts from 1 again and costs nothing (alice's attempts restarted).
    const after = await guess(vault, signers.alice, 1n, 1);
    expect(await vault.publicAttemptsOf(1n, signers.alice.address)).to.eq(1n);
    expect(await fhevm.userDecryptEbool(after.handle, vaultAddress, signers.alice)).to.eq(false);
  });

  it('lets the registered game account act for the owner, and nobody else', async function () {
    await seed(vault, signers.game, signers.bob.address, 42, 2500n);

    await expect(vault.connect(signers.carol).rearm(1n)).to.be.revertedWithCustomError(vault, 'NotVaultOperator');
    await expect(vault.connect(signers.carol).stash(1n)).to.be.revertedWithCustomError(vault, 'NotVaultOperator');

    await expect(vault.connect(signers.bob).setGameAccount(ethers.ZeroAddress)).to.be.revertedWithCustomError(
      vault,
      'ZeroAddress',
    );

    await expect(vault.connect(signers.bob).setGameAccount(signers.carol.address))
      .to.emit(vault, 'GameAccountSet')
      .withArgs(signers.bob.address, signers.carol.address);
    expect(await vault.gameAccountOf(signers.bob.address)).to.eq(signers.carol.address);

    // The game account may re-arm and may act on the owner's vault (before any crack, so the
    // bank is still intact and re-arming restores it).
    await (await vault.connect(signers.carol).rearm(1n)).wait();
    expect(await lootOf(vault, 1n)).to.eq(2500n);

    const { handle } = await guess(vault, signers.carol, 1n, 42);
    expect(await fhevm.userDecryptEbool(handle, vaultAddress, signers.carol)).to.eq(true);
    expect(await carriedOf(vault, vaultAddress, signers.carol)).to.eq(2500n);
  });

  it('stash deposits carried loot into a vault the caller operates', async function () {
    await seed(vault, signers.game, signers.bob.address, 42, 2500n);
    await seed(vault, signers.game, signers.alice.address, 7, 900n);
    await guess(vault, signers.alice, 2n, 7);
    expect(await carriedOf(vault, vaultAddress, signers.alice)).to.eq(900n);

    const receipt = await (await vault.connect(signers.alice).stash(2n)).wait();
    await expect(receipt).to.emit(vault, 'LootStashed').withArgs(signers.alice.address, 2n);

    expect(await carriedOf(vault, vaultAddress, signers.alice)).to.eq(0n);
    expect(await lootOf(vault, 2n)).to.eq(900n);

    // Stashing re-arms the vault: rearm restores the bank, not the pre-deposit loot.
    await (await vault.connect(signers.alice).rearm(2n)).wait();
    expect(await lootOf(vault, 2n)).to.eq(900n);

    // Once Bob cracks it the bank is stolen: re-arming must not mint Alice's 900 back.
    await guess(vault, signers.bob, 2n, 7);
    expect(await lootOf(vault, 2n)).to.eq(0n);
    await (await vault.connect(signers.alice).rearm(2n)).wait();
    expect(await lootOf(vault, 2n)).to.eq(0n);

    // Nothing carried -> explicit revert. Carol operates her own vault and has never cracked one.
    await seed(vault, signers.game, signers.carol.address, 5, 100n);
    await expect(vault.connect(signers.carol).stash(3n)).to.be.revertedWithCustomError(vault, 'NothingToStash');
  });

  it('never lets a user decrypt a vault code or its loot', async function () {
    await seed(vault, signers.game, signers.bob.address, 42, 2500n);

    const { codeHandle, lootHandle } = await vault.vaultHandles(1n);
    expect(codeHandle).to.not.eq(ethers.ZeroHash);
    expect(lootHandle).to.not.eq(ethers.ZeroHash);

    // Even the owner and the game that armed it are denied: no FHE.allow on these handles.
    for (const signer of [signers.bob, signers.alice, signers.game]) {
      await expectRejected(fhevm.userDecryptEuint(FhevmType.euint8, codeHandle, vaultAddress, signer));
      await expectRejected(fhevm.userDecryptEuint(FhevmType.euint64, lootHandle, vaultAddress, signer));
    }
  });

  it('reportCrack is display-only and does not count an own-vault withdrawal as a crack on the owner', async function () {
    await seed(vault, signers.game, signers.bob.address, 42, 2500n);
    await seed(vault, signers.game, signers.alice.address, 7, 900n);
    await guess(vault, signers.alice, 2n, 7); // alice withdraws from her own vault
    await guess(vault, signers.alice, 1n, 42); // alice cracks bob's vault

    const carriedBefore = await vault.carriedHandle(signers.alice.address);
    const lootBefore = (await vault.vaultHandles(2n)).lootHandle;

    const receipt = await (await vault.connect(signers.alice).reportCrack(1n)).wait();
    await expect(receipt).to.emit(vault, 'VaultCracked').withArgs(1n, signers.alice.address);

    // No encrypted state moved: reportCrack is pure bookkeeping.
    expect(await vault.carriedHandle(signers.alice.address)).to.eq(carriedBefore);
    expect((await vault.vaultHandles(2n)).lootHandle).to.eq(lootBefore);

    expect((await vault.statsOf(signers.alice.address)).crackedTotal).to.eq(1n);
    expect((await vault.statsOf(signers.bob.address)).ownVaultCracked).to.eq(1n);

    // An owner reporting their own withdrawal must not inflate "someone cracked my vault".
    await (await vault.connect(signers.bob).reportCrack(1n)).wait();
    expect((await vault.statsOf(signers.bob.address)).ownVaultCracked).to.eq(1n);
    expect((await vault.statsOf(signers.bob.address)).crackedTotal).to.eq(1n);

    // Both players cracked one vault each; the board breaks ties by registration order (bob hid
    // his vault first, so he registered first).
    const [players, cracked] = await vault.leaderboard(2n);
    expect(players).to.deep.eq([signers.bob.address, signers.alice.address]);
    expect(cracked).to.deep.eq([1n, 1n]);
  });

  it('rejects guesses and re-arms on a vault that does not exist', async function () {
    const enc = await encryptInput(vaultAddress, signers.alice.address, 42);
    await expect(vault.connect(signers.alice).guess(99n, enc.codeHandle, enc.proof)).to.be.revertedWithCustomError(
      vault,
      'VaultDoesNotExist',
    );
    await expect(vault.connect(signers.alice).rearm(99n)).to.be.revertedWithCustomError(vault, 'VaultDoesNotExist');
    await expect(vault.connect(signers.alice).stash(99n)).to.be.revertedWithCustomError(vault, 'VaultDoesNotExist');
  });

  it('keeps the encrypted arithmetic inside the euint64 modulus', async function () {
    // Sanity for the client: sums wrap like the coprocessor, never revert.
    await seed(vault, signers.game, signers.bob.address, 42, 2500n);
    await seed(vault, signers.game, signers.alice.address, 7, UINT64_MOD - 1n);
    await guess(vault, signers.alice, 2n, 7);
    await guess(vault, signers.alice, 1n, 42);
    expect(await carriedOf(vault, vaultAddress, signers.alice)).to.eq((UINT64_MOD - 1n + 2500n) % UINT64_MOD);
  });
});
