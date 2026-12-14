// Boot prefetch: starts the downloads boot/game.js's startup chain will ask for, so they overlap with the CPU-bound phases
// (city parse, street mesh, prop bakes) instead of each phase waiting on its own fetch in turn. assets.js caches the
// promise per URL, so the real load call later gets this same download. Fire-and-forget: nothing here is awaited,
// and a failed prefetch is swallowed (the real load call surfaces the error where it is handled today).
//
// Concurrency is bounded inside assets.js (one queue, 6 parallel requests), so pushing everything here at once is safe:
// the HF CDN throttles clients that open dozens of sockets, and the city GLB is first in line so it gets a slot at once.
//
// Only assets every startup loads: not the random traffic kinds (traffic.js KINDS), not the crowd bodies (they load
// after the loading screen, systems/peds.js, and would only take bandwidth from the critical path), not audio (the
// radio is opt-in, its tracks 5-9 MB). Textures (loadTex) start loading when first used and never block the chain.
import { loadGLTF, loadJSON } from './assets.js';
import { profile as networkProfile } from './network.js';
import { TREE_GLB } from '../world/props.js';
import { MODELS as PACK } from '../world/packprops.js';
import { MODELS as MICRO } from '../world/micromobility.js';
import { CAR_MODELS } from '../render/vehicleModel.js';
import { CAST } from '../systems/missions.js';

const quiet = (p) => { p.catch(() => {}); };
const body = (id) => `rocketbox-avatars/objects/${id}/${id}.glb`;
const motion = (name) => `rocketbox-motions/objects/${name}/${name}.glb`;

/**
 * Every file boot/game.js's startup chain requests, grouped by when the chain needs it.
 *
 * `city` is awaited before physics init; `rest` is the startup tail. This is the
 * single source of truth for the `boot` asset tier (tools/asset-tiers.json): tools/fetch-assets.mjs
 * downloads exactly these files, and test/unit/assetTiers.test.js fails if the two drift apart.
 *
 * @returns {{ city: string[], rest: string[] }} paths relative to the asset root
 */
export function bootAssetUrls() {
  const cast = ['vc', 'anon', 'hype', 'recruiter'].map((k) => CAST[k]); // missions.init (doomer comes later)
  return {
    city: ['sf-city/sf-city.glb', 'sf-city/buildings.json', 'sf-city/streets.json', 'sf-city/paths.json'],
    rest: [
      ...Object.values(TREE_GLB), // buildProps
      ...Object.values(PACK).map(([name]) => `usdcraft-props/${name}.glb`), // buildProps -> bakeStreetFurniture
      ...Object.values(MICRO).map((d) => d.url), // buildMicromobility
      body('male-adult-06'), motion('m-idle-neutral-01'), // Founder.create (entities/founder.js)
      'quaternius-animations/universal-animation-library-1.glb', // retargetFor, every avatar's locomotion (6.4 MB)
      CAR_MODELS.muscle.url, // the founder's parked car (boot/game.js)
      'vehicles-external/sf-cable-car/sf-cable-car.glb', // buildCableCar
      ...cast.flatMap((c) => [body(c.avatar), motion(c.idle)]), // missions.init NPCs
      'gpu/graphics-card-light.glb', 'usdcraft-props/pallet.glb', // missions.init dock GPU on its pallet (npc.js Loot)
    ],
  };
}

/**
 * The lite boot profile's warm-up list: what a slow first visit needs to get into the game
 * with missions, vaults and driving working. Same shape as bootAssetUrls().
 *
 * Left out on purpose:
 * - trees, street furniture, micromobility: their world builders (buildProps,
 *   buildMicromobility) still request them during boot - they own those loads - so the lite
 *   profile just keeps them out of the early download queue.
 * - the cable car: boot wiring defers it until after the loading screen (it is scenery, no
 *   mission step needs it).
 * - traffic kinds: boot wiring defers the traffic fills; traffic.manage spawns cars lazily.
 * - crowd bodies, SFX and textures: already loaded after the loading screen in both profiles.
 *
 * The universal animation library stays: retargetFor (entities/retarget.js) loads it for
 * every avatar template, including the founder and each mission NPC. Without it Avatar.create
 * rejects and no character (not even a simple idle pose) can be built, so skipping it would
 * break boot rather than degrade it.
 *
 * @returns {{ city: string[], rest: string[] }} paths relative to the asset root
 */
export function liteBootAssetUrls() {
  const cast = ['vc', 'anon', 'hype', 'recruiter'].map((k) => CAST[k]);
  return {
    // pois.json is awaited by boot/game.js for the district index and minimap, so warm it too
    // (the boot asset tier omits it - a known gap in tools/asset-tiers.json).
    city: ['sf-city/sf-city.glb', 'sf-city/buildings.json', 'sf-city/streets.json', 'sf-city/paths.json', 'sf-city/pois.json'],
    rest: [
      body('male-adult-06'), motion('m-idle-neutral-01'), // Founder.create
      ...cast.flatMap((c) => [body(c.avatar), motion(c.idle)]), // missions.init NPCs
      'quaternius-animations/universal-animation-library-1.glb', // retargetFor (required, see above)
      CAR_MODELS.muscle.url, // the founder's parked car
      'gpu/graphics-card-light.glb', 'usdcraft-props/pallet.glb', // dock GPU on its pallet
    ],
  };
}

/**
 * Start the boot downloads this profile needs. Fire-and-forget: a failed prefetch is
 * swallowed and the real load call surfaces the error where it is handled.
 * @param {'full'|'lite'} [profile] Boot profile; defaults to this visit's network decision
 *   (core/network.js), so an early warm-up from main.js already respects a slow link.
 */
export function prefetchBoot(profile = networkProfile()) {
  const { city, rest } = profile === 'lite' ? liteBootAssetUrls() : bootAssetUrls();
  // Everything is pushed now; the queue orders it: the city GLB first (buildCity awaits it),
  // then its JSON, then the startup tail in the order the chain needs it.
  for (const p of city) quiet(p.endsWith('.glb') ? loadGLTF(p) : loadJSON(p));
  for (const u of rest) quiet(loadGLTF(u));
}
