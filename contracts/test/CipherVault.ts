import { ethers, fhevm } from 'hardhat';
import { expect } from 'chai';
import { FhevmType } from '@fhevm/hardhat-plugin';
import type { HardhatEthersSigner } from '@nomicfoundation/hardhat-ethers/signers';

// Dynamic ethers contract: method names come from the compiled ABI. Without
// typechain bindings the shape is not statically known, so this is an explicit any.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type CipherVault = any;

type Signers = {
  deployer: HardhatEthersSigner;
  alice: HardhatEthersSigner;
  bob: HardhatEthersSigner;
};

async function deployFixture() {
  const factory = await ethers.getContractFactory('CipherVault');
  const vault = (await factory.deploy()) as unknown as CipherVault;
  await vault.waitForDeployment();
  return { vault };
}

/** Encrypt a uint8 for `user` bound to the vault contract. */
async function encrypt8(vaultAddress: string, user: string, value: number) {
  const enc = await fhevm.createEncryptedInput(vaultAddress, user).add8(value).encrypt();
  return { handle: enc.handles[0], proof: enc.inputProof };
}

async function hide(vault: CipherVault, signer: HardhatEthersSigner, code: number, district = 1, x = 0, z = 0) {
  const addr = await vault.getAddress();
  const enc = await encrypt8(addr, signer.address, code);
  const tx = await vault.connect(signer).hideVault(district, x, z, enc.handle, enc.proof);
  const receipt = await tx.wait();
  return receipt;
}

/**
 * Send a guess and recover the encrypted result handle from the coprocessor
 * FheEq event (the first eq in guess() is code == guess).
 */
async function guess(vault: CipherVault, signer: HardhatEthersSigner, vaultId: bigint, code: number) {
  const addr = await vault.getAddress();
  const enc = await encrypt8(addr, signer.address, code);
  const tx = await vault.connect(signer).guess(vaultId, enc.handle, enc.proof);
  const receipt = await tx.wait();
  const eqEvent = fhevm.parseCoprocessorEvents(receipt.logs).find((e) => e.eventName === 'FheEq');
  const isEqHandle = (eqEvent?.args as { result: string }).result;
  return { isEqHandle, receipt };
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

describe('CipherVault', function () {
  let signers: Signers;
  let vault: CipherVault;
  let vaultAddress: string;

  before(async function () {
    const ethSigners: HardhatEthersSigner[] = await ethers.getSigners();
    signers = { deployer: ethSigners[0], alice: ethSigners[1], bob: ethSigners[2] };
  });

  beforeEach(async function () {
    if (!fhevm.isMock) {
      console.warn('CipherVault tests require the FHEVM mock environment');
      this.skip();
    }
    ({ vault } = await deployFixture());
    vaultAddress = await vault.getAddress();
  });

  it('hideVault creates one vault per wallet, emits metadata only, initializes the owner balance', async function () {
    const receipt = await hide(vault, signers.bob, 42, 7, 10, -4);

    await expect(receipt).to.emit(vault, 'VaultHidden').withArgs(1n, signers.bob.address, 7n, 10n, -4n);

    expect(await vault.vaultOf(signers.bob.address)).to.eq(1n);
    const info = await vault.vaultInfo(1n);
    expect(info.owner).to.eq(signers.bob.address);
    expect(info.district).to.eq(7n);
    expect(info.x).to.eq(10n);
    expect(info.z).to.eq(-4n);
    expect(info.exists).to.eq(true);

    // Balance handle is initialized and decryptable by its owner. The economy's
    // starting balance is read from the contract so the test tracks its tuning.
    const balanceHandle = await vault.balanceHandle(signers.bob.address);
    expect(balanceHandle).to.not.eq(ethers.ZeroHash);
    const starter = await vault.STARTER_BALANCE();
    expect(await fhevm.userDecryptEuint(FhevmType.euint64, balanceHandle, vaultAddress, signers.bob)).to.eq(starter);

    // One vault per wallet.
    const enc = await encrypt8(vaultAddress, signers.bob.address, 1);
    await expect(vault.connect(signers.bob).hideVault(1, 0, 0, enc.handle, enc.proof)).to.be.revertedWithCustomError(
      vault,
      'VaultAlreadyExists',
    );
  });

  it('vault code and loot never decrypt for a user (only ciphertext handles are public)', async function () {
    await hide(vault, signers.bob, 42);

    const { codeHandle, lootHandle } = await vault.vaultHandles(1n);
    expect(codeHandle).to.not.eq(ethers.ZeroHash);
    expect(lootHandle).to.not.eq(ethers.ZeroHash);

    // Even the vault owner is denied: no FHE.allow on these handles.
    await expectRejected(fhevm.userDecryptEuint(FhevmType.euint8, codeHandle, vaultAddress, signers.bob));
    await expectRejected(fhevm.userDecryptEuint(FhevmType.euint64, lootHandle, vaultAddress, signers.bob));
    await expectRejected(fhevm.userDecryptEuint(FhevmType.euint8, codeHandle, vaultAddress, signers.alice));
    await expectRejected(fhevm.userDecryptEuint(FhevmType.euint64, lootHandle, vaultAddress, signers.alice));
  });

  it('correct guess transfers the whole vault loot to the guesser (result decryptable by guesser only)', async function () {
    await hide(vault, signers.bob, 42);
    const lootBefore = await fhevm.debugger.decryptEuint(FhevmType.euint64, (await vault.vaultHandles(1n)).lootHandle);

    const { isEqHandle } = await guess(vault, signers.alice, 1n, 42);

    expect(await fhevm.userDecryptEbool(isEqHandle, vaultAddress, signers.alice)).to.eq(true);
    // ACL invariant: the result is not decryptable by anyone else, not even the vault owner.
    await expectRejected(fhevm.userDecryptEbool(isEqHandle, vaultAddress, signers.bob));
    await expectRejected(fhevm.userDecryptEbool(isEqHandle, vaultAddress, signers.deployer));

    // Loot moved: carried == lootBefore, vault loot drained to 0.
    const carriedHandle = await vault.carriedHandle(signers.alice.address);
    expect(await fhevm.userDecryptEuint(FhevmType.euint64, carriedHandle, vaultAddress, signers.alice)).to.eq(
      lootBefore,
    );
    const lootAfter = await fhevm.debugger.decryptEuint(FhevmType.euint64, (await vault.vaultHandles(1n)).lootHandle);
    expect(lootAfter).to.eq(0n);
  });

  it('wrong guess keeps loot in the vault and carries nothing', async function () {
    await hide(vault, signers.bob, 42);
    const lootBefore = await fhevm.debugger.decryptEuint(FhevmType.euint64, (await vault.vaultHandles(1n)).lootHandle);

    const { isEqHandle, receipt } = await guess(vault, signers.alice, 1n, 41);

    expect(await fhevm.userDecryptEbool(isEqHandle, vaultAddress, signers.alice)).to.eq(false);
    await expect(receipt).to.emit(vault, 'GuessAttempt').withArgs(1n, signers.alice.address, 1n);

    const carriedHandle = await vault.carriedHandle(signers.alice.address);
    expect(await fhevm.userDecryptEuint(FhevmType.euint64, carriedHandle, vaultAddress, signers.alice)).to.eq(0n);
    const lootAfter = await fhevm.debugger.decryptEuint(FhevmType.euint64, (await vault.vaultHandles(1n)).lootHandle);
    expect(lootAfter).to.eq(lootBefore);
  });

  it('lastGuessOf returns the mined transaction handle for the guesser and changes across guesses', async function () {
    await hide(vault, signers.bob, 42);

    const first = await guess(vault, signers.alice, 1n, 41);
    // The stored handle is exactly the one the mined tx produced (event result),
    // not a simulated eth_call handle.
    expect(await vault.lastGuessOf(1n, signers.alice.address)).to.eq(first.isEqHandle);
    expect(await fhevm.userDecryptEbool(first.isEqHandle, vaultAddress, signers.alice)).to.eq(false);
    await expectRejected(fhevm.userDecryptEbool(first.isEqHandle, vaultAddress, signers.bob));

    const second = await guess(vault, signers.alice, 1n, 43);
    expect(second.isEqHandle).to.not.eq(first.isEqHandle);
    expect(await vault.lastGuessOf(1n, signers.alice.address)).to.eq(second.isEqHandle);

    // A correct guess is stored too and decrypts to true for the guesser.
    const third = await guess(vault, signers.alice, 1n, 42);
    expect(await vault.lastGuessOf(1n, signers.alice.address)).to.eq(third.isEqHandle);
    expect(await fhevm.userDecryptEbool(third.isEqHandle, vaultAddress, signers.alice)).to.eq(true);

    // Never guessed -> zero handle.
    expect(await vault.lastGuessOf(1n, signers.deployer.address)).to.eq(ethers.ZeroHash);
  });

  it('three wrong guesses move min(balance, PENALTY_STAKE) into the vault, once, until success resets attempts', async function () {
    await hide(vault, signers.bob, 42); // target vault
    await hide(vault, signers.alice, 7); // alice joins -> starter balance
    const lootBefore = await fhevm.debugger.decryptEuint(FhevmType.euint64, (await vault.vaultHandles(1n)).lootHandle);

    // Economy is read from the contract: the penalty is capped by the balance.
    const starter: bigint = await vault.STARTER_BALANCE();
    const stake: bigint = await vault.PENALTY_STAKE();
    const expectedPenalty = starter < stake ? starter : stake;

    await guess(vault, signers.alice, 1n, 41);
    await guess(vault, signers.alice, 1n, 43);
    await guess(vault, signers.alice, 1n, 44); // 3rd wrong -> penalty

    expect(
      await fhevm.userDecryptEuint(
        FhevmType.euint64,
        await vault.balanceHandle(signers.alice.address),
        vaultAddress,
        signers.alice,
      ),
    ).to.eq(starter - expectedPenalty);
    expect(await fhevm.debugger.decryptEuint(FhevmType.euint64, (await vault.vaultHandles(1n)).lootHandle)).to.eq(
      lootBefore + expectedPenalty,
    );

    // 4th wrong guess: counter is already past 3, no second penalty before a success resets it.
    await guess(vault, signers.alice, 1n, 45);
    expect(
      await fhevm.userDecryptEuint(
        FhevmType.euint64,
        await vault.balanceHandle(signers.alice.address),
        vaultAddress,
        signers.alice,
      ),
    ).to.eq(starter - expectedPenalty);
    expect(await fhevm.debugger.decryptEuint(FhevmType.euint64, (await vault.vaultHandles(1n)).lootHandle)).to.eq(
      lootBefore + expectedPenalty,
    );

    // Success resets the encrypted counter and drains the (penalty-inflated) loot.
    await guess(vault, signers.alice, 1n, 42);
    expect(
      await fhevm.userDecryptEuint(
        FhevmType.euint64,
        await vault.carriedHandle(signers.alice.address),
        vaultAddress,
        signers.alice,
      ),
    ).to.eq(lootBefore + expectedPenalty);
  });

  it("penalty is capped by the guesser's balance (a player without balance pays nothing)", async function () {
    await hide(vault, signers.bob, 42);
    const lootBefore = await fhevm.debugger.decryptEuint(FhevmType.euint64, (await vault.vaultHandles(1n)).lootHandle);

    // Alice never hid a vault: no starter balance.
    await guess(vault, signers.alice, 1n, 1);
    await guess(vault, signers.alice, 1n, 2);
    await guess(vault, signers.alice, 1n, 3);

    expect(await fhevm.debugger.decryptEuint(FhevmType.euint64, (await vault.vaultHandles(1n)).lootHandle)).to.eq(
      lootBefore,
    );
  });

  it("stash deposits carried loot into the owner's own vault", async function () {
    await hide(vault, signers.bob, 42);
    await hide(vault, signers.alice, 7);
    const aliceVaultLoot = await fhevm.debugger.decryptEuint(
      FhevmType.euint64,
      (await vault.vaultHandles(2n)).lootHandle,
    );

    await guess(vault, signers.alice, 1n, 42); // crack bob's vault
    expect(await fhevm.debugger.decryptEuint(FhevmType.euint64, (await vault.vaultHandles(1n)).lootHandle)).to.eq(0n);

    const carriedBefore = await fhevm.userDecryptEuint(
      FhevmType.euint64,
      await vault.carriedHandle(signers.alice.address),
      vaultAddress,
      signers.alice,
    );
    expect(carriedBefore).to.be.gt(0n);

    const receipt = await (await vault.connect(signers.alice).stash()).wait();
    await expect(receipt).to.emit(vault, 'LootStashed').withArgs(signers.alice.address, 2n);

    expect(
      await fhevm.userDecryptEuint(
        FhevmType.euint64,
        await vault.carriedHandle(signers.alice.address),
        vaultAddress,
        signers.alice,
      ),
    ).to.eq(0n);
    // FHE euint64 arithmetic is modular: the on-chain add wraps at 2^64 like the coprocessor.
    const UINT64_MOD = 2n ** 64n;
    expect(await fhevm.debugger.decryptEuint(FhevmType.euint64, (await vault.vaultHandles(2n)).lootHandle)).to.eq(
      (aliceVaultLoot + carriedBefore) % UINT64_MOD,
    );

    // Bob never guessed: nothing carried -> explicit revert.
    await expect(vault.connect(signers.bob).stash()).to.be.revertedWithCustomError(vault, 'NothingToStash');
  });

  it('leaderboard counters are display-only and cannot move encrypted funds', async function () {
    await hide(vault, signers.bob, 42);
    await hide(vault, signers.alice, 7);
    await guess(vault, signers.alice, 1n, 42);

    const balanceBefore = await vault.balanceHandle(signers.alice.address);
    const carriedBefore = await vault.carriedHandle(signers.alice.address);
    const lootBefore = (await vault.vaultHandles(2n)).lootHandle;

    const receipt = await (await vault.connect(signers.alice).reportCrack(1n)).wait();
    await expect(receipt).to.emit(vault, 'VaultCracked').withArgs(1n, signers.alice.address);

    // No encrypted state changed: reportCrack is pure bookkeeping.
    expect(await vault.balanceHandle(signers.alice.address)).to.eq(balanceBefore);
    expect(await vault.carriedHandle(signers.alice.address)).to.eq(carriedBefore);
    expect((await vault.vaultHandles(2n)).lootHandle).to.eq(lootBefore);

    const aliceStats = await vault.statsOf(signers.alice.address);
    expect(aliceStats.crackedTotal).to.eq(1n);
    const bobStats = await vault.statsOf(signers.bob.address);
    expect(bobStats.ownVaultCracked).to.eq(1n);

    const [players, cracked] = await vault.leaderboard(2n);
    expect(players[0]).to.eq(signers.alice.address);
    expect(cracked[0]).to.eq(1n);
    expect(players[1]).to.eq(signers.bob.address);
    expect(cracked[1]).to.eq(0n);
  });

  it('rejects guessing your own vault and guessing a missing vault', async function () {
    await hide(vault, signers.bob, 42);
    const enc = await encrypt8(vaultAddress, signers.bob.address, 42);
    await expect(vault.connect(signers.bob).guess(1n, enc.handle, enc.proof)).to.be.revertedWithCustomError(
      vault,
      'CannotGuessOwnVault',
    );

    const enc2 = await encrypt8(vaultAddress, signers.alice.address, 42);
    await expect(vault.connect(signers.alice).guess(99n, enc2.handle, enc2.proof)).to.be.revertedWithCustomError(
      vault,
      'VaultDoesNotExist',
    );
  });
});
