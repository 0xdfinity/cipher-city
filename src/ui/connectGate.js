// Wallet gate in front of the game boot.
//
// requireWallet() renders a full-screen overlay and resolves only once the player can enter:
// a connected Sepolia account (smart wallet, browser wallet or the zero-popup burner), or
// offline guest mode. For the normal wallet kinds the gate also wires the game account: one
// funding transfer from the connected wallet tops up a local signer, and every game action
// after that signs silently. The overlay owns every failure state it can cause (wrong network
// with a switch offer, rejected request, empty wallet) so the boot code in main.js stays two
// lines long.
import { CHAIN, CHAIN_ID } from '../web3/config.js';
import { fundAmount, sepoliaBalance, WALLET_WARN } from '../web3/gameAccount.js';
import { describeError, lastAccount, shortAddress, wallet } from '../web3/wallet.js';
import { listInjectedWallets } from '../web3/wagmi.js';

// Self-contained styles: the gate renders before the HUD exists and must not depend on hud.css
// class names that the game may rename. Palette matches the game shell (dark navy, cream text,
// cyan/lime accents).
const STYLE = `<style>
  .connect-gate { position: fixed; inset: 0; z-index: 60; display: flex; align-items: center;
    justify-content: center; padding: 24px; background: radial-gradient(ellipse at 50% 30%, #1d2130 0%, #10121b 70%);
    font-family: 'Rajdhani', sans-serif; font-weight: 600; color: #FFF4E0; }
  .connect-gate .cg-card { width: min(420px, 100%); padding: 28px 26px; text-align: center;
    background: rgba(23,26,37,.92); border: 1px solid rgba(62,230,255,.25); border-radius: 6px;
    box-shadow: 0 18px 60px rgba(0,0,0,.55); }
  .connect-gate .cg-kicker { font-size: 13px; letter-spacing: 3px; color: #3EE6FF; }
  .connect-gate h1 { margin: 6px 0 4px; font: 44px 'Bebas Neue', 'Rajdhani', sans-serif;
    letter-spacing: 4px; }
  .connect-gate .cg-sub { margin: 0 0 18px; font-size: 16px; line-height: 1.35; color: rgba(255,244,224,.75); }
  .connect-gate .cg-status { min-height: 20px; margin: 0 0 12px; font-size: 15px; color: #F2C14E; }
  .connect-gate .cg-status.ok { color: #B6F03C; }
  .connect-gate button { display: block; width: 100%; min-height: 46px; margin: 8px 0 0;
    border: 1px solid rgba(62,230,255,.45); border-radius: 4px; background: rgba(62,230,255,.08);
    color: #FFF4E0; font: 19px 'Bebas Neue', 'Rajdhani', sans-serif; letter-spacing: 2px;
    cursor: pointer; }
  .connect-gate button[hidden] { display: none; }
  .connect-gate button:hover:not(:disabled) { background: rgba(62,230,255,.18); }
  .connect-gate button:disabled { opacity: .45; cursor: default; }
  .connect-gate .cg-connect { border-color: #B6F03C; background: rgba(182,240,60,.1); }
  .connect-gate .cg-connect:hover:not(:disabled) { background: rgba(182,240,60,.2); }
  .connect-gate .cg-burner { border-color: rgba(242,193,78,.55); background: rgba(242,193,78,.08); }
  .connect-gate .cg-burner:hover:not(:disabled) { background: rgba(242,193,78,.18); }
  .connect-gate .cg-note { display: block; margin-top: 2px; font: 12px 'Rajdhani', sans-serif;
    letter-spacing: 1px; color: rgba(255,244,224,.55); }
  .connect-gate .cg-guest { margin-top: 14px; border: none; background: none; min-height: 32px;
    font: 15px 'Rajdhani', sans-serif; letter-spacing: 1px; color: rgba(255,244,224,.6);
    text-decoration: underline; text-underline-offset: 3px; }
  .connect-gate .cg-last { margin: 12px 0 0; font-size: 13px; color: rgba(255,244,224,.45); }
  .connect-gate .cg-fund { margin-top: 6px; text-align: left; }
  .connect-gate .cg-fund[hidden], .connect-gate .cg-fund-warn[hidden] { display: none; }
  .connect-gate .cg-fund-title { margin: 6px 0 4px; text-align: center;
    font: 26px 'Bebas Neue', 'Rajdhani', sans-serif; letter-spacing: 3px; color: #B6F03C; }
  .connect-gate .cg-fund-sub { margin: 0 0 8px; font-size: 15px; line-height: 1.4; color: rgba(255,244,224,.8); }
  .connect-gate .cg-fund-addr { margin: 0 0 10px; font-size: 12px; letter-spacing: 1px;
    color: rgba(255,244,224,.5); }
  .connect-gate .cg-fund-warn { margin: 0 0 10px; padding: 8px 10px; font-size: 13px; line-height: 1.45;
    color: #F2C14E; background: rgba(242,193,78,.07); border: 1px solid rgba(242,193,78,.4);
    border-radius: 4px; word-break: break-word; }
  .connect-gate .cg-fund-btn { border-color: #B6F03C; background: rgba(182,240,60,.1); }
  .connect-gate .cg-fund-btn:hover:not(:disabled) { background: rgba(182,240,60,.2); }
  .connect-gate .cg-wallets { margin-top: 10px; padding: 10px; text-align: left;
    border: 1px solid rgba(62,230,255,.25); border-radius: 4px; background: rgba(16,18,27,.6); }
  .connect-gate .cg-wallets[hidden] { display: none; }
  .connect-gate .cg-wallets-title { margin: 0 0 6px; text-align: center; font-size: 12px;
    letter-spacing: 2px; color: #3EE6FF; }
  .connect-gate .cg-wallet { display: flex; align-items: center; gap: 10px; width: 100%;
    min-height: 44px; margin: 6px 0 0; padding: 0 10px; text-align: left;
    font: 16px 'Rajdhani', sans-serif; letter-spacing: 1px; }
  .connect-gate .cg-wallet-icon { flex: none; width: 28px; height: 28px; border-radius: 6px;
    display: flex; align-items: center; justify-content: center; font-size: 16px;
    background: rgba(255,244,224,.08) center / contain no-repeat; }
  .connect-gate .cg-wallet-name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .connect-gate .cg-wallet-note { font-size: 12px; letter-spacing: 1px; color: #F2C14E; }
  .connect-gate .cg-wallets-hint { margin: 8px 0 0; font-size: 14px; line-height: 1.4;
    color: rgba(255,244,224,.7); }
  .connect-gate .cg-wallets-back { margin-top: 8px; border: none; background: none; min-height: 32px;
    font: 14px 'Rajdhani', sans-serif; letter-spacing: 1px; color: rgba(255,244,224,.55);
    text-decoration: underline; text-underline-offset: 3px; }
  .connect-gate .cg-retry { border-color: #F2C14E; background: rgba(242,193,78,.1); }
  .connect-gate .cg-retry[hidden] { display: none; }
  .connect-gate .cg-skip { margin-top: 4px; border: none; background: none; min-height: 32px;
    font: 14px 'Rajdhani', sans-serif; letter-spacing: 1px; color: rgba(255,244,224,.55);
    text-decoration: underline; text-underline-offset: 3px; }
</style>`;

const CARD = `
  <div class="cg-card" role="dialog" aria-modal="true" aria-labelledby="cg-title">
    <div class="cg-kicker">SEPOLIA · CHAIN ${CHAIN_ID}</div>
    <h1 id="cg-title">CIPHER CITY</h1>
    <p class="cg-sub">Connect a wallet to enter. Your character spawns automatically.</p>
    <p class="cg-status" role="status" aria-live="polite"></p>
    <button class="cg-retry" type="button" hidden>RETRY</button>
    <button class="cg-connect" type="button">CONNECT SMART WALLET</button>
    <button class="cg-browser" type="button">BROWSER WALLET</button>
    <div class="cg-wallets" hidden>
      <p class="cg-wallets-title">CHOOSE A WALLET</p>
      <div class="cg-wallets-list"></div>
      <p class="cg-wallets-hint" hidden></p>
      <button class="cg-wallets-back" type="button">← Back</button>
    </div>
    <button class="cg-burner" type="button">QUICK PLAY · BURNER<span class="cg-note">TESTNET ONLY · no wallet popups</span></button>
    <button class="cg-switch" type="button" hidden>SWITCH TO SEPOLIA</button>
    <div class="cg-fund" hidden>
      <p class="cg-fund-title">ONE TAP TO PLAY</p>
      <p class="cg-fund-sub"></p>
      <p class="cg-fund-addr"></p>
      <p class="cg-fund-warn" hidden></p>
      <button class="cg-fund-btn" type="button">FUND GAME ACCOUNT</button>
      <button class="cg-skip" type="button">SKIP · PLAY WITH WALLET POPUPS</button>
    </div>
    <button class="cg-guest" type="button">Play offline →</button>
    <p class="cg-last" hidden></p>
  </div>`;

/** Short ETH amount from wei, for balances and funding amounts. @param {bigint} wei */
function formatEth(wei) {
  return `${(Number(wei) / 1e18).toFixed(4)} ETH`;
}

/**
 * Wait until the player can enter the game.
 * @returns {Promise<{account: string} | {guest: true}>} Connected account, or guest mode.
 */
export function requireWallet() {
  return new Promise((resolve) => {
    const el = document.createElement('div');
    el.className = 'connect-gate';
    el.innerHTML = STYLE + CARD;
    document.body.appendChild(el);

    const status = el.querySelector('.cg-status');
    const connectBtn = el.querySelector('.cg-connect');
    const browserBtn = el.querySelector('.cg-browser');
    const burnerBtn = el.querySelector('.cg-burner');
    const switchBtn = el.querySelector('.cg-switch');
    const guestBtn = el.querySelector('.cg-guest');
    const lastEl = el.querySelector('.cg-last');
    const burnerNote = burnerBtn.querySelector('.cg-note');
    const fundEl = el.querySelector('.cg-fund');
    const fundSub = el.querySelector('.cg-fund-sub');
    const fundAddr = el.querySelector('.cg-fund-addr');
    const fundWarn = el.querySelector('.cg-fund-warn');
    const fundBtn = el.querySelector('.cg-fund-btn');
    const skipBtn = el.querySelector('.cg-skip');
    const retryBtn = el.querySelector('.cg-retry');
    const walletsEl = el.querySelector('.cg-wallets');
    const walletsList = el.querySelector('.cg-wallets-list');
    const walletsHint = el.querySelector('.cg-wallets-hint');
    const walletsBack = el.querySelector('.cg-wallets-back');

    let settled = false;
    let fundingShown = false;
    let pickerOpen = false;
    /** @type {null | (() => Promise<any>)} The last action, so a retry repeats exactly it. */
    let lastAction = null;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      window.removeEventListener('eip6963:announceProvider', onAnnounce);
      unsubscribe();
      el.remove();
      resolve(result);
    };

    const setStatus = (text, ok = false) => {
      status.textContent = text;
      status.classList.toggle('ok', ok);
    };

    const setBusy = (busy) => {
      for (const btn of [connectBtn, browserBtn, burnerBtn, switchBtn, fundBtn, skipBtn, retryBtn])
        btn.disabled = busy;
      for (const row of walletsList.querySelectorAll('.cg-wallet'))
        row.disabled = busy || row.dataset.notReady === '1';
    };

    // The burner signs silently already; a normal wallet enters silently once its game account
    // holds gas money. Everything else still needs the funding card.
    const enterable = () => wallet.kind === 'burner' || Boolean(wallet.gameAccount?.funded);
    const enter = () => finish({ account: wallet.account });

    const showWrongChain = () => {
      const on = wallet.chainId === null ? 'another network' : `chain ${wallet.chainId}`;
      setStatus(`Your wallet is on ${on}. Cipher City runs on ${CHAIN.name} (${CHAIN.id}).`);
      connectBtn.hidden = true;
      browserBtn.hidden = true;
      switchBtn.hidden = false;
      fundEl.hidden = true;
      walletsEl.hidden = true;
      pickerOpen = false;
      fundingShown = false;
    };

    /** Refresh the funding copy from the connected wallet's live balance (RPC read, no popup). */
    const refreshFunding = async () => {
      const walletAddress = wallet.walletAccount ?? wallet.account;
      let walletBalance = 0n;
      try {
        walletBalance = await sepoliaBalance(walletAddress);
      } catch {
        // RPC hiccup: keep the minimum amount copy rather than blocking the card.
      }
      fundSub.textContent = `Your game account signs for you, no popups after this. Fund it with ${formatEth(
        fundAmount(walletBalance),
      )} (25% of your wallet)?`;
      fundAddr.textContent = `Game account ${shortAddress(wallet.gameAccount?.address ?? '')} · TESTNET ONLY`;
      fundWarn.hidden = walletBalance >= WALLET_WARN;
      if (!fundWarn.hidden) {
        fundWarn.textContent = `Add more Sepolia ETH to your wallet ${shortAddress(
          walletAddress,
        )} - the game account needs gas. Faucet: sepoliafaucet.com`;
      }
    };

    const showFunding = async () => {
      fundingShown = true;
      connectBtn.hidden = true;
      browserBtn.hidden = true;
      burnerBtn.hidden = true;
      switchBtn.hidden = true;
      walletsEl.hidden = true;
      pickerOpen = false;
      fundEl.hidden = false;
      setStatus('');
      await refreshFunding();
      fundBtn.focus();
    };

    /**
     * One row per EIP-6963 wallet. Names and icons come from browser extensions, so they are
     * only ever written through DOM APIs - textContent for names, a validated data: URI for
     * icons - and never through innerHTML.
     */
    const renderWallets = () => {
      walletsList.textContent = '';
      // The Coinbase smart wallet has its own button; this list is the installed extensions.
      const entries = listInjectedWallets().filter((entry) => entry.connector.type === 'injected');
      walletsHint.hidden = entries.length > 0;
      if (!entries.length) {
        walletsHint.textContent =
          'No browser wallet detected. Install MetaMask, OKX Wallet, Rabby or another EIP-6963 wallet, then reload - or use the smart wallet or quick play below.';
        return;
      }
      for (const entry of entries) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'cg-wallet';
        row.dataset.walletId = entry.id;
        const icon = document.createElement('span');
        icon.className = 'cg-wallet-icon';
        if (typeof entry.icon === 'string' && entry.icon.startsWith('data:image/')) {
          // JSON.stringify yields a CSS-safe quoted string: an icon cannot break out of url().
          icon.style.backgroundImage = `url(${JSON.stringify(entry.icon)})`;
        } else {
          icon.textContent = '◆';
        }
        const name = document.createElement('span');
        name.className = 'cg-wallet-name';
        name.textContent = entry.name;
        const note = document.createElement('span');
        note.className = 'cg-wallet-note';
        row.append(icon, name, note);
        row.addEventListener('click', () => {
          closePicker();
          void run(() => wallet.connect('browser', entry.id));
        });
        walletsList.appendChild(row);
        // A locked or removed extension has no provider: grey the row instead of failing on click.
        Promise.resolve()
          .then(() => entry.connector.getProvider())
          .then((provider) => {
            if (provider) return;
            row.disabled = true;
            row.dataset.notReady = '1';
            note.textContent = 'not ready';
          })
          .catch(() => {
            row.disabled = true;
            row.dataset.notReady = '1';
            note.textContent = 'not ready';
          });
      }
    };

    const openPicker = () => {
      pickerOpen = true;
      walletsEl.hidden = false;
      connectBtn.hidden = true;
      browserBtn.hidden = true;
      burnerBtn.hidden = true;
      guestBtn.hidden = true;
      switchBtn.hidden = true;
      fundEl.hidden = true;
      retryBtn.hidden = true;
      setStatus('');
      // Ask every installed wallet to announce itself again, so late ones appear in the list.
      window.dispatchEvent(new Event('eip6963:requestProvider'));
      renderWallets();
      walletsBack.focus();
    };

    const closePicker = () => {
      pickerOpen = false;
      walletsEl.hidden = true;
      connectBtn.hidden = false;
      browserBtn.hidden = false;
      burnerBtn.hidden = false;
      guestBtn.hidden = false;
    };

    // EIP-6963 announcements can land after the gate rendered (slow extension, bfcache restore).
    // Re-render the list once wagmi's own listener has registered the new connector.
    const onAnnounce = () => {
      if (!pickerOpen || settled) return;
      setTimeout(() => {
        if (pickerOpen && !settled) renderWallets();
      }, 0);
    };
    window.addEventListener('eip6963:announceProvider', onAnnounce);

    // Keep the overlay honest when the network or account is changed from inside the wallet.
    const unsubscribe = wallet.onChange(() => {
      if (settled) return;
      if (wallet.connected && wallet.isSepolia()) {
        if (enterable()) enter();
        else if (wallet.gameAccount && !fundingShown) void showFunding();
      } else if (wallet.connected) showWrongChain();
    });

    /** Run one button action, then enter, offer the chain switch, or show funding. */
    const run = async (action) => {
      lastAction = action;
      retryBtn.hidden = true;
      setBusy(true);
      setStatus('Waiting for your wallet…');
      try {
        await action();
        // The wallet singleton is the contract: a resolved action that left no account would
        // otherwise sit on "Waiting…" forever.
        if (!wallet.connected || !wallet.account) {
          throw new Error('The wallet did not return an account. Unlock it and retry.');
        }
        if (!wallet.isSepolia()) return showWrongChain();
        if (enterable()) return enter();
        await showFunding();
      } catch (err) {
        // Every failure ends here: the provider's own message plus a retry. Only a real
        // EIP-1193 4001 is worded as a cancellation (see describeError).
        setStatus(describeError(err));
        retryBtn.hidden = false;
      } finally {
        setBusy(false);
      }
    };

    connectBtn.addEventListener('click', () => run(() => wallet.connectSmartWallet()));
    browserBtn.addEventListener('click', openPicker);
    walletsBack.addEventListener('click', closePicker);
    retryBtn.addEventListener('click', () => {
      if (lastAction) void run(lastAction);
    });
    burnerBtn.addEventListener('click', () => run(() => wallet.connectBurner()));
    switchBtn.addEventListener('click', () => run(() => wallet.switchToSepolia()));

    fundBtn.addEventListener('click', async () => {
      setBusy(true);
      setStatus('Confirm the one funding transaction in your wallet…');
      try {
        const result = await wallet.fundGameAccount();
        if (result.funded) {
          setStatus('Game account funded.', true);
          enter();
        } else {
          setStatus('Not enough for gas - add more Sepolia ETH.');
          await refreshFunding();
        }
      } catch (err) {
        setStatus(describeError(err));
        await refreshFunding();
      } finally {
        setBusy(false);
      }
    });

    skipBtn.addEventListener('click', () => {
      // Enter with the connected wallet as signer: the player keeps the usual popups.
      setStatus('');
      enter();
    });

    guestBtn.addEventListener('click', () => {
      // Remember the bypass so a reload stays offline instead of showing the gate again.
      const url = new URL(location.href);
      url.searchParams.set('guest', '1');
      history.replaceState(null, '', url);
      finish({ guest: true });
    });

    const remembered = lastAccount();
    if (remembered) {
      lastEl.hidden = false;
      lastEl.textContent = `Last connected: ${shortAddress(remembered)}`;
    }

    // A burner from an earlier session is shown with its testnet balance so the player knows
    // whether it needs funds before the zero-popup path can pay gas.
    const burnerAddress = wallet.burnerAddress();
    if (burnerAddress) {
      burnerNote.textContent = `${burnerAddress} · TESTNET ONLY`;
      wallet
        .burnerBalance()
        .then((wei) => {
          burnerNote.textContent = `${burnerAddress} · ${formatEth(wei)} · TESTNET ONLY`;
        })
        .catch(() => {});
    }

    // Restore the connection wagmi kept from the last visit: no prompt, straight to the funding
    // card or the game. If nothing comes back, the normal CONNECT buttons stay. The buttons are
    // not disabled here: wallet.reconnect() never overrides a click that already connected
    // something, and a slow RPC balance read must not freeze the gate.
    void wallet
      .reconnect()
      .then((account) => {
        if (settled || !account) return undefined;
        if (!wallet.isSepolia()) return showWrongChain();
        if (enterable()) return enter();
        if (wallet.gameAccount && !fundingShown) return showFunding();
        return undefined;
      })
      .catch(() => {});

    connectBtn.focus();
  });
}
