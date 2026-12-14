// Entry point. Joining Cipher City requires a wallet, so the connect gate runs before the
// game: the composition in src/boot/game.js (world, systems, frame loop) is imported only
// after the gate resolves. ?test=1 (harness/self-test) and ?guest=1 (offline play) keep the
// old direct boot for development.
import { ASSET, TEST_MODE } from './core/config.js';

// Service worker (public/sw.js): production only, never under ?test=1 (the harness must see
// fresh responses). It caches game assets cache-first and the app shell stale-while-revalidate,
// so a repeat visit boots from disk. Fire-and-forget: a browser without SW support, a private
// window or an insecure origin must never block the game.
if (import.meta.env.PROD && !TEST_MODE && 'serviceWorker' in navigator) {
  const base = import.meta.env.BASE_URL ?? '/';
  const sw = new URL(`${base}sw.js`, location.href);
  // The worker cannot read Vite env: hand it the asset origin so it can cache CDN paths too.
  sw.searchParams.set('asset', new URL(ASSET, location.href).href);
  navigator.serviceWorker.register(sw, { scope: base }).catch(() => {});
}

const GUEST = new URLSearchParams(location.search).get('guest') === '1';

// A stale service-worker shell can reference build chunks a newer deployment removed; the
// dynamic import then 404s and the loading card would sit forever. One forced reload gets the
// fresh shell. The session guard stops a reload loop when the network is the real problem.
async function bootGame() {
  try {
    await import('./boot/game.js');
  } catch (err) {
    let recovered = true;
    try {
      recovered = sessionStorage.getItem('ciphercity.recovered') === '1';
      if (!recovered) sessionStorage.setItem('ciphercity.recovered', '1');
    } catch {
      // private mode: no storage, no auto-recovery
    }
    if (!recovered) {
      location.reload();
      return;
    }
    throw err;
  }
  try {
    sessionStorage.removeItem('ciphercity.recovered');
  } catch {
    // ignore
  }
}

if (TEST_MODE || GUEST) {
  await bootGame();
} else {
  const { requireWallet } = await import('./ui/connectGate.js');
  // Show the gate first, then warm the asset cache while the player connects: prefetch is
  // fire-and-forget, so a slow network or a browser without fetch never blocks the wallet UX.
  const gate = requireWallet();
  import('./core/prefetch.js').then((m) => m.prefetchBoot()).catch(() => {});
  // The wallet singleton keeps the account for the vault client; boot needs no arguments.
  await gate;
  await bootGame();
}
