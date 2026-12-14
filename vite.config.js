// Vite configuration.
//
// `base` is configurable so the same build can be served from a domain root (default) or a
// subpath such as GitHub Pages (`VITE_BASE=/game_nexus_auto/ npm run build`). Asset URLs in
// the game are currently absolute (`/assets/...`); see docs/REFACTOR_PLAN.md before deploying
// to a subpath.
import { defineConfig } from 'vite';

export default defineConfig({
  base: process.env.VITE_BASE ?? '/',
  build: {
    // The single game bundle is intentionally large; the warning is noise until we code-split.
    chunkSizeWarningLimit: 6000,
  },
});
