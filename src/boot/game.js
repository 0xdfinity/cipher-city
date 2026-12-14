// Grand Theft GPU — entry point: builds San Silicon, then starts the fixed-step game loop.
import { createRenderer } from '../core/renderer.js';
import { initPhysics, groundY, phys } from '../core/physics.js';
import { buildCity, finishCity } from '../world/city.js';
import { createSky } from '../world/sky.js';
import { startGameLoop } from '../core/loop.js';
import { TEST_MODE, DEBUG } from '../core/config.js';
import { input, initInput } from '../core/input.js';
import { Founder } from '../entities/founder.js';
import { CameraRig } from '../systems/camera.js';
import { RoadNet } from '../world/roadnet.js';
import { buildStreets, buildCrossings, fillRoadJoins } from '../world/streetmesh.js';
import { ZONE, acrossStreet } from '../world/band.js';
import { loadJSON, onProgress } from '../core/assets.js';
import { Events } from '../utils/events.js';
import { PlayerControl } from '../systems/player.js';
import { Traffic } from '../systems/traffic.js';
import { Vehicle } from '../entities/vehicle.js';
import { buildProps } from '../world/props.js';
import { FootGraph, Peds } from '../systems/peds.js';
import { buildPedNavMesh } from '../world/pednav.js';
import { HUD } from '../ui/hud.js';
import { Minimap } from '../ui/minimap.js';
import { PauseMenu } from '../ui/pause.js';
import { Missions } from '../systems/missions.js';
import { Heat } from '../systems/heat.js';
import { AudioSys } from '../systems/audio.js';
import { FX, lampHalos } from '../systems/fx.js';
import { buildBounds } from '../world/bounds.js';
import { buildLandmarks } from '../world/landmarks.js';
import { buildHorizon } from '../world/horizon.js';
import { wireFeedback } from '../systems/feedback.js';
import { buildCableCar } from '../systems/tram.js';
import { buildMicromobility } from '../world/micromobility.js';
import { Ride } from '../systems/ride.js';
import { Intro } from '../systems/intro.js';
import { prefetchBoot } from '../core/prefetch.js';
import { profile } from '../core/network.js';
import { buildDistrictIndex, districtAt } from '../world/district.js';
import { installSessionState } from '../systems/sessionState.js';
import { installTouchControls } from '../ui/touchControls.js';
import { initVaultClient, rearmOwnVaults, resetDemo } from '../web3/vaultClient.js';
import { wallet } from '../web3/wallet.js';
import { installVaultWorld } from '../gameplay/vaults.js';
import { installInteract } from '../systems/interact.js';
import { installVaultHide } from '../ui/vaultHide.js';
import { installVaultCrack } from '../ui/vaultCrack.js';
import { installVaultLedger } from '../systems/vaultLedger.js';
import { installVaultHeat } from '../systems/vaultHeat.js';
import { installVaultAudio } from '../systems/vaultAudio.js';
import { installLeaderboard } from '../ui/leaderboard.js';
import { installVaultState } from '../systems/vaultState.js';
import { installBusted } from '../systems/busted.js';
import { quality, STORAGE_KEY as QUALITY_KEY } from '../core/quality.js';

// Test-only modules are loaded on demand. A normal production boot neither downloads nor
// parses the harness; ?test=1 pulls these chunks in parallel before the world is built.
const [testkeys, selftest, telemetry, chasebot, kerbride, tramProbe, tramKeys, looseKeys, frontage, launchwatch] = TEST_MODE
  ? await Promise.all([
      import('../harness/testkeys.js'),
      import('../harness/selftest.js'),
      import('../harness/telemetry.js'),
      import('../harness/chasebot.js'),
      import('../harness/kerbride.js'),
      import('../harness/tramProbe.js'),
      import('../harness/tramKeys.js'),
      import('../harness/looseKeys.js'),
      import('../harness/frontage.js'),
      import('../harness/launchwatch.js'),
    ])
  : [];

// Boot visibility: the loading card reports the current phase, a live download meter
// (progress bar + percent + MB, fed by core/assets.js) and a RETRY button when a critical
// asset finally fails, instead of a dead "Boot failed" line.
const loadingEl = document.getElementById('loading');
const loadingLine = loadingEl?.querySelector('.ls') ?? null;
let stageBase = '';
let queueNote = '';
let bootFailedAlready = false;
const paintStage = () => {
  if (!loadingLine || bootFailedAlready) return;
  loadingLine.textContent = queueNote ? `${stageBase} · ${queueNote}` : stageBase;
};
const stage = (t) => { stageBase = t; paintStage(); };

// Network-aware boot profile (core/network.js): on a slow first visit (3G, Data Saver, very
// low memory) only the mission-critical assets load before the loading screen clears and the
// rest is deferred; ?full=1 / ?lite=1 override detection for this visit. Nothing is persisted
// and the service worker cache is not part of the decision (it is evictable).
const LITE = profile() === 'lite';
if (LITE) {
  // Low preset for this session unless the player already picked one. It also caps the crowd
  // and traffic counts the constructors below read. quality.set persists a preset, but this
  // is a network decision rather than a player choice, so the stored value is removed again
  // and the next visit re-detects.
  const stored = (() => { try { return localStorage.getItem(QUALITY_KEY); } catch { return null; } })();
  if (!stored) {
    quality.set('low');
    try { localStorage.removeItem(QUALITY_KEY); } catch { /* private mode: memory only */ }
  }
}

// The meter and the retry button are created here rather than in index.html: the loading card
// markup belongs to the branding surface, the boot wiring owns the behavior.
function mountLoadingMeter() {
  if (!loadingEl) return null;
  const style = document.createElement('style');
  style.textContent = `
    #loading .load-progress { position: absolute; bottom: max(58px, calc(env(safe-area-inset-bottom) + 42px)); width: min(440px, 76vw); display: flex; flex-direction: column; gap: 6px; font-family: 'Rajdhani', sans-serif; font-weight: 600; color: #FFF4E0; }
    #loading .load-bar { height: 3px; border-radius: 2px; background: rgba(255,244,224,.18); overflow: hidden; }
    #loading .load-bar i { display: block; height: 100%; width: 0%; background: #B6F03C; transition: width .2s linear; }
    #loading .load-meta { display: flex; justify-content: space-between; gap: 12px; font-size: 12px; letter-spacing: 1px; opacity: .85; font-variant-numeric: tabular-nums; }
    #loading .load-pct { color: #B6F03C; }
    #loading .load-retry { align-self: center; margin-top: 4px; padding: 6px 22px; border: 1px solid #B6F03C; border-radius: 3px; background: rgba(23,26,37,.9); color: #B6F03C; font: 700 16px/1 'Rajdhani', sans-serif; letter-spacing: 3px; cursor: pointer; }
    #loading .load-retry:hover { background: #B6F03C; color: #171A25; }
    #loading .load-retry:disabled { opacity: .5; cursor: default; }`;
  document.head.appendChild(style);
  const wrap = document.createElement('div');
  wrap.className = 'load-progress';
  const bar = document.createElement('div');
  bar.className = 'load-bar';
  const fill = document.createElement('i');
  bar.appendChild(fill);
  const meta = document.createElement('div');
  meta.className = 'load-meta';
  const pct = document.createElement('span');
  pct.className = 'load-pct';
  pct.textContent = '0%';
  meta.append(pct);
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'load-retry';
  retry.textContent = 'RETRY';
  retry.hidden = true;
  retry.addEventListener('click', () => {
    // A boot module graph that failed during evaluation cannot be imported again in the same
    // page (the rejection is cached), so a reload is the reliable re-run. Failed asset entries
    // live only in memory and the service worker keeps everything already downloaded.
    retry.disabled = true;
    retry.textContent = 'RETRYING…';
    location.reload();
  });
  wrap.append(bar, meta, retry);
  loadingEl.appendChild(wrap);
  return { bar, fill, meta, pct, retry };
}
// Lite card: says why this visit loads less, and offers the one-click way back to the full
// experience (?full=1). The progress meter below keeps working as usual.
function mountLiteNote() {
  if (!loadingEl) return;
  const style = document.createElement('style');
  style.textContent = `
    #loading .load-lite { position: absolute; bottom: max(96px, calc(env(safe-area-inset-bottom) + 80px)); width: min(440px, 76vw); display: flex; flex-direction: column; align-items: center; gap: 8px; font-family: 'Rajdhani', sans-serif; text-align: center; color: #FFF4E0; }
    #loading .load-lite p { margin: 0; font-size: 12px; letter-spacing: 1.5px; opacity: .9; }
    #loading .load-lite button { padding: 4px 14px; border: 1px solid rgba(182,240,60,.7); border-radius: 3px; background: transparent; color: #B6F03C; font: 700 12px/1 'Rajdhani', sans-serif; letter-spacing: 2px; cursor: pointer; }
    #loading .load-lite button:hover { background: #B6F03C; color: #171A25; }`;
  document.head.appendChild(style);
  const row = document.createElement('div');
  row.className = 'load-lite';
  const note = document.createElement('p');
  note.textContent = 'LITE MODE · slow network detected - loading essentials only';
  const full = document.createElement('button');
  full.type = 'button';
  full.textContent = 'LOAD FULL EXPERIENCE';
  full.addEventListener('click', () => {
    const url = new URL(location.href);
    url.searchParams.set('full', '1');
    url.searchParams.delete('lite');
    location.href = url.href;
  });
  row.append(note, full);
  loadingEl.appendChild(row);
}
const meter = mountLoadingMeter();
if (LITE) mountLiteNote();

const bootFailed = (why) => {
  bootFailedAlready = true;
  if (loadingLine) loadingLine.textContent = `Boot failed: ${why}`;
  if (meter) {
    meter.bar.hidden = true;
    meter.meta.hidden = true;
    meter.retry.hidden = false;
  }
};
// Only errors from our own scripts mean boot failed: wallet extensions and other page scripts
// can throw too, and blaming them on the boot is misleading (multi-wallet conflicts are common).
const ourScript = (src) => !src || src.startsWith(location.origin) || src.startsWith(import.meta.env.BASE_URL ?? '/');
addEventListener('error', (e) => { if (ourScript(e.filename)) bootFailed(e.message ?? 'unknown error'); });
addEventListener('unhandledrejection', (e) => bootFailed(e.reason?.message ?? String(e.reason ?? 'unknown error')));

// Progress rendering is throttled to one paint per frame: the loaders report every chunk.
// The card shows the bar and the percentage only; the stage line names what is in flight
// (and says when it is retrying) so a stalled boot is never a silent frozen number.
let rafId = 0;
let pendingProgress = null;
const paintProgress = (p) => {
  const pct = Math.round(p.ratio * 100);
  const busy = p.active > 0 || p.queued > 0;
  if (p.retrying) queueNote = `Loading ${p.label || 'assets'}… ${pct}% (retrying)`;
  else if (busy && p.label) queueNote = `Loading ${p.label}… ${pct}% (${p.active} active / ${p.queued} queued)`;
  else if (busy) queueNote = `${p.active} active / ${p.queued} queued (retrying…)`;
  else queueNote = '';
  paintStage();
  if (!meter) return;
  meter.fill.style.width = `${pct}%`;
  meter.pct.textContent = `${pct}%`;
};
const unmountProgress = onProgress((p) => {
  pendingProgress = p;
  if (rafId) return;
  rafId = requestAnimationFrame(() => {
    rafId = 0;
    paintProgress(pendingProgress);
  });
});

stage(LITE ? 'LITE MODE · slow network detected - loading essentials only' : 'Waking the renderer…');
const { renderer, camera, scene, composer } = createRenderer();
initInput(renderer.domElement);
// the startup chain's downloads, started now so they overlap the work below (core/prefetch.js);
// lite warms only the mission-critical subset and leaves the deferred tail to its lazy loads
prefetchBoot(LITE ? 'lite' : 'full');
await initPhysics();
stage('Raising the city…');
const sky = createSky(scene, renderer);
const city = await buildCity(scene);
stage('Paving streets…');
const [streetsData, pathsData, poisData] = await Promise.all([loadJSON('sf-city/streets.json'), loadJSON('sf-city/paths.json'), loadJSON('sf-city/pois.json')]);
const net = new RoadNet(streetsData, city.footprints);
city.streetStats = buildStreets(net, scene, city.ground);
city.fillStats = fillRoadJoins(net, city.meshes.roads, city.ground).fillStats; // asphalt round the outside of bends, in the city's own roads mesh
// Refresh the query BVH before the boot-time ground rays. buildCrossings drops a stripe when its
// ground ray misses, and the world has never stepped by this point, so without this the crossing
// quads were silently skipped (0 of ~7.6k stripes were ever built).
phys.world.step();
city.crossingStats = buildCrossings(pathsData, net, scene);
await document.fonts.load('64px "Bebas Neue"').catch(() => {});
// facades + building colliders from the set-back footprints: after the step, so each storefront finds the paving in
// front of its wall (facades.js), then a second step so later ground rays see the buildings as before
finishCity(city, net, scene);
phys.world.step();
// Spawn: the sidewalk of 2nd Street between Natoma and Minna, facing up toward downtown.
const sEdge = net.nearestEdge(8, -84, 60);
{ // mid-block on the Natoma -> Minna block, so car, VC and GPU sit inside the block
  const p = net.sample(sEdge.e, 20, {});
  sEdge.qx = p.x; sEdge.qz = p.z; sEdge.s = 20; sEdge.dx = p.dx; sEdge.dz = p.dz;
}
const sYaw = Math.atan2(sEdge.dx, sEdge.dz);
const spawn = { fx: Math.sin(sYaw), fz: Math.cos(sYaw), half: sEdge.e.half };
spawn.rx = -spawn.fz; spawn.rz = spawn.fx;
spawn.x = sEdge.qx + spawn.rx * (sEdge.e.half + ZONE.walk); spawn.z = sEdge.qz + spawn.rz * (sEdge.e.half + ZONE.walk);
// keep mission spots clear: the dock GPU (same placement rule as Missions.init) and Vance
const along = (a, lat) => ({ x: spawn.x + spawn.fx * a + spawn.rx * lat, z: spawn.z + spawn.fz * a + spawn.rz * lat });
const gpuSpot = along(21, -acrossStreet(spawn.half, ZONE.walk, ZONE.walk)), vcSpot = along(15, 1.3); // the far sidewalk's walk line
const avoidZones = [{ x: spawn.x + spawn.fx * 10, z: spawn.z + spawn.fz * 10, r: 13 },
  { ...gpuSpot, r: 5, all: true }, { ...vcSpot, r: 6, all: true }, // VC RAND's talk spot: no bikes/docks inside interact range or they swallow the F key
  { ...along(21, -(spawn.half + 0.8)), r: 4, all: true }, // and the kerb you cross to reach the pallet
  { ...Missions.prototype.pickHQ.call({ g: { net }, spawn }), r: 8 }]; // HQ zone + its NPCs: no park bed
stage('Stocking storefronts…');
const props = await buildProps(net, scene, avoidZones, { paths: pathsData, streets: streetsData });
// parked bikes, scooters and bike-share docks (rideable: systems/ride.js), kept clear of the same mission spots
const micro = await buildMicromobility(net, scene, props, { avoid: avoidZones, spawn });
const bounds = buildBounds(scene, city.bounds);
buildLandmarks(scene);
const horizon = buildHorizon(scene, { deferFarCity: !TEST_MODE });
phys.world.step();

stage('Spawning the founder…');
const gy = groundY(spawn.x, spawn.z) ?? 8;
const founder = await Founder.create(scene, spawn.x, gy, spawn.z, sYaw);
Founder.net = net; // hit reactions: splat against walls
const rig = new CameraRig(camera);
rig.yaw = sYaw;
const game = {
  net, scene, camera, renderer, composer, city, founder, rig, sky, mode: 'foot', vehicles: [], events: new Events(), pathsData, streetsData, poisData, props, bounds,
  phys, groundY, spawn, hitstop: 0,
};
// Neighbourhood tags for pedestrian motion (world/district.js): built once from the map data the game already
// holds, so the crowd can pick an idle/loiter deck for wherever a person is standing.
game.district = buildDistrictIndex({ footprints: city.footprints, streets: streetsData, pois: poisData, parks: props.P.lawn, spawn });
game.districtAt = (x, z) => districtAt(game.district, x, z);
// Only test mode and ?debug=1 expose the game object; a normal production load keeps it private.
if (TEST_MODE || DEBUG) window.__game = game;
founder.events = game.events; // landing thud / camera settle (feedback.js)
game.input = input;
game.player = new PlayerControl(game);
game.micro = micro;
game.ride = new Ride(game, micro);
if (TEST_MODE) { // ride proof lines: where it started and ended, how far, how fast (Shift and not), how long on the carriageway
  const at = (q) => `${q.x.toFixed(1)},${q.z.toFixed(1)}`;
  game.events.on('rideStart', (it) => console.error(`RIDE start ${it.kind} at ${at(it)}`));
  game.events.on('rideEnd', (it) => {
    const r = game.ride.trip, w = micro.tpl[it.kind].wheels[0];
    console.error(`RIDE end ${it.kind} at ${at(it)} ridden ${r.dist.toFixed(1)} m in ${r.t.toFixed(1)} s, max ${r.vmax.toFixed(1)} m/s, throttle ${r.thr.toFixed(1)} s, sprint ${r.sprint.toFixed(1)} s, front wheel blocked ${r.blocked.toFixed(1)} s, capsule held ${r.stuck.toFixed(1)} s (groups ${r.stuckBy}), worst wrist-to-grip ${((r.grip || 0) * 100).toFixed(1)} cm (out of reach by ${((r.short || 0) * 100).toFixed(1)} cm, shoulder-to-grip fwd/up/out ${r.shortV || "-"}, arm ${game.ride.arm ? (game.ride.arm.lU + game.ride.arm.lF).toFixed(2) : "-"} m), worst ankle-to-pedal ${it.kind === 'bike' ? ((r.pedal || 0) * 100).toFixed(1) : "-"} cm (leg ${it.kind === 'bike' && game.ride.leg ? (game.ride.leg.lT + game.ride.leg.lC).toFixed(2) : "-"} m), wheel r ${w.r.toFixed(3)} m drawn ${micro.rigTurns(it.kind).toFixed(1)} turns (rolling ${(r.dist / (2 * Math.PI * w.r)).toFixed(1)}), carriageway ${r.road.toFixed(1)} s, sidewalk ${r.walk.toFixed(1)} s, founder at ${at(founder.cur)}`);
  });
  game.events.on('rideCrash', (sp) => console.error(`RIDE crash at ${sp.toFixed(1)} m/s`));
  game.events.on('exitCar', (car) => { // the drive just ended: top speed and pickup, Shift boost held or not
    const t = game.player.trip, f = (v) => (v < 0 ? '-' : v.toFixed(2));
    console.error(`DRIVE end ${car.kind} ${t.t.toFixed(1)} s, max ${t.vmax.toFixed(1)} m/s, Shift boost ${t.boost.toFixed(1)} s, 0-15 m/s ${f(t.t15)} s, 0-20 m/s ${f(t.t20)} s`);
  });
  game.events.on('rideDock', (it, d) => {
    const st = micro.items.filter((q) => q.kind === 'dock' && Math.hypot(q.x - d.x, q.z - d.z) < 4.5);
    console.error(`REDOCK ${it.kind} into the dock at ${at(d)}; station ${st.length} docks, ${st.filter((q) => q.occupied).length} filled`);
  });
}
game.hud = new HUD();
const intro = TEST_MODE ? null : new Intro(game, gpuSpot);
game.intro = intro;
game.minimap = new Minimap(game.hud.mctx, net, city.footprints, city.meshes.terrain);
game.fx = new FX(scene);
game.halos = lampHalos(scene, props.lampList);
game.audio = new AudioSys();
game.heat = new Heat(game);
props.stream(founder.cur, true);
micro.stream(founder.cur, true);
if (TEST_MODE) {
  console.error('PACKPROPS ' + JSON.stringify(props.packStats));
  console.error('MICRO ' + JSON.stringify(micro.stats));
  // exact render cost of the parked fleet: the same frame drawn with and without its BatchedMesh (logging only)
  setTimeout(() => {
    const draw = () => { renderer.info.reset(); composer.render(); return { calls: renderer.info.render.calls, tris: renderer.info.render.triangles }; };
    const on = draw(); micro.mesh.visible = false; const off = draw(); micro.mesh.visible = true;
    console.error('MICROCOST ' + JSON.stringify({ calls: on.calls - off.calls, tris: on.tris - off.tris, shown: micro.stats.shown, multiDraw: !!renderer.extensions.get('WEBGL_multi_draw') }));
  }, 6000);
}

// The founder's own car: kerbside, a few metres ahead on the spawn side.
{
  const dir = sEdge.e.oneway ? 1 : (spawn.fx * sEdge.dx + spawn.fz * sEdge.dz >= 0 ? 1 : -1);
  const s = (dir > 0 ? sEdge.s : sEdge.e.len - sEdge.s) + 9;
  const p = net.lanePose(sEdge.e, dir, net.lanesFor(sEdge.e, dir) - 1, s, {});
  const off = sEdge.e.half - 1.1 - Math.abs(net.laneOffset(sEdge.e, dir, net.lanesFor(sEdge.e, dir) - 1));
  p.x += -p.fz * off; p.z += p.fx * off;
  game.parkedCar = await Vehicle.create(scene, 'muscle', p.x, p.z, Math.atan2(p.fx, p.fz), { paint: 0xB85C38, role: 'parked' });
  game.vehicles.push(game.parkedCar);
}
game.traffic = new Traffic(game, quality.tuning().trafficCap);
// Ambient cars are not mission-critical: a real visit fills the streets after the loading screen
// (traffic.manage tops the ring up lazily in both profiles). Waiting on the vehicle models here
// cost ~30 s of a cold first load, because they queue behind the far-city kit.
const warmTraffic = async () => {
  // manage() owns this flag; never run two spawn passes at once. Wait until it is free, so the
  // caller's promise only settles once the streets really are warm.
  if (game.traffic.spawning) { await new Promise((r) => setTimeout(r, 500)); return warmTraffic(); }
  game.traffic.spawning = true;
  try {
    await game.traffic.fillHero(sEdge);
    await game.traffic.fill(founder.cur, LITE ? 3 : 6);
  } finally {
    game.traffic.spawning = false;
  }
};
const attachTramHarness = (tram) => {
  if (!TEST_MODE) return;
  tram.probe = tramProbe.contactProbe(game, tram, tram.mesh, tram.colliders, tram.size);
  tramKeys.installSetupKeys(game, tram, tram.poseAt);
};
// The cable car is scenery (no mission step needs it) and one of the last boot-time vehicle
// models. loop.js calls game.tram.update every step, so a harmless stand-in holds the slot
// until the real one arrives.
const deferredTram = () => buildCableCar(game, sEdge.e, sEdge.s, 45, 175)
  .then((tram) => { game.tram = tram; attachTramHarness(tram); })
  .catch((err) => console.warn('cable car deferred', err));
if (TEST_MODE) {
  // The harness samples lane sides, wheel contact and on-screen cars the moment boot ends, so the
  // test build still gets a warmed street and the real cable car before the card clears.
  await warmTraffic();
  game.tram = await buildCableCar(game, sEdge.e, sEdge.s, 45, 175);
  attachTramHarness(game.tram);
} else {
  // Far off the map and zero-sized: feedback.js puts game.tram in the ped hit check every step.
  game.tram = { update() {}, curP: { x: 1e6, y: -100, z: 1e6 }, speed: 0, heading: () => 0, isTram: true, tpl: { size: { x: 0, y: 0, z: 0 } } };
}
game.missions = new Missions(game, spawn);
await game.missions.init();
// The crowd streams in after the loading screen: its 27 bodies (1-5 MB each) and their atlas took seconds the
// player spent looking at the loading art. Loiterers wait for fill, which builds the crowd atlas every crowd body
// needs first (avatar.js atlasCrowdBodies). Everything that reads peds.list copes with it growing meanwhile.
const pedT0 = performance.now();
stage('Casting the crowd…');
game.peds = new Peds(game, new FootGraph(pathsData, net), quality.tuning().crowdCap);
// The Space build enables a per-second world-state sampler for its dataset recorder (video +
// inputs + what the world was doing); every other build compiles it out entirely.
installSessionState(game);
const loiterSpots = []; // storefront groups on both sidewalks ahead of spawn (pairs face each other)
{
  const far = -acrossStreet(spawn.half, ZONE.walk, ZONE.walk); // the far side's walk line
  for (const [a, lat, face] of [[21, 1.4, 1], [22.2, 1.0, -1], [33, 1.3, 0], [12, far, 1], [13.1, far - 0.4, -1], [27, far, 0]]) {
    const p = along(a, lat);
    const yaw = face === 0 ? Math.atan2(-spawn.rx * Math.sign(lat), -spawn.rz * Math.sign(lat)) : Math.atan2(spawn.fx * face, spawn.fz * face);
    loiterSpots.push({ ...p, yaw });
  }
}
const crowdWarm = game.peds.fill(founder.cur, { x: spawn.fx, z: spawn.fz })
  .then(() => game.peds.addLoiterers(loiterSpots))
  // test mode: how varied the crowd looks from the spawn view, and how long the bodies took (logging only)
  .then(() => { if (TEST_MODE) console.error('PEDVARIETY ' + JSON.stringify({ ...game.peds.variety(founder.cur), loadMs: Math.round(performance.now() - pedT0) })); })
  .catch((err) => console.warn('crowd load', err));
// Pedestrian NavMesh (Yuka), generated by tools/navmesh.mjs from the street/path/building data: built after the
// first frames so it never delays the start. Until it is ready (or if it fails to load) everyone walks the
// FootGraph, which stays the default; for now only Peds.navTo walkers use the mesh.
// The navmesh is tracked with the source (not the asset dataset), so it follows the app base, not the asset origin.
setTimeout(() => loadJSON(import.meta.env.BASE_URL + 'assets/nav/ped-navmesh.json').then((d) => {
  const t = performance.now();
  game.pedNav = buildPedNavMesh(d);
  game.pedNavMs = Math.round(performance.now() - t);
  console.info(`[pednav] ${game.pedNav.regions.length} regions, ${d.stats.walkableM2} m2 walkable, built in ${game.pedNavMs} ms`);
}).catch((err) => console.warn('ped navmesh unavailable, walk graph only', err)), 1500);
wireFeedback(game);
game.pause = new PauseMenu(game);
// Touch layer (ui/touchControls.js): virtual stick + look drag + action buttons on touch hardware.
// It self-gates (skips ?test=1 unless ?touch=1) and returns null elsewhere, so this is safe unconditionally.
game.touch = installTouchControls({ pause: () => game.pause.set(!game.pause.paused) });

// Cipher City vault layer: chain client -> world crates -> modals -> ledger/heat.
// Demo mode (no VITE_VAULT_ADDRESS) keeps the whole loop playable against the local mock.
// The chain client is network-bound (flaky public RPC), so boot never waits on it forever:
// the sync is raced with a timeout and a late completion still refreshes the crate world.
stage('Syncing vaults…');
// Which vaults this player already emptied, and the bust that gives them all back. Installed
// before the crate world so a crack is recorded before the world drops the crate.
game.vaultLedger = installVaultLedger(game, {
  account: () => wallet.account,
  onReset: () => {
    resetDemo();
    game.events.emit('vaultRefresh');
    // v2 owns the loot on chain: the player's own vaults have to be re-armed there too. The
    // crate world reads the chain again once the transactions have landed.
    rearmOwnVaults().then(() => game.events.emit('vaultRefresh'));
  },
});
const vaultBoot = (async () => {
  game.vaultClient = await initVaultClient({ account: wallet.account, provider: wallet.provider });
  game.vaults = await installVaultWorld(game);
  game.vaultState = installVaultState(game);
})();
const withTimeout = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r('timeout'), ms))]);
const vaultStatus = await withTimeout(
  vaultBoot.then(() => 'ready').catch((err) => { console.warn('[vault] init failed', err); return 'error'; }),
  12000,
);
if (vaultStatus !== 'ready') {
  game.hud.toast('VAULT NETWORK SLOW', 'crates will sync in the background', 3);
  vaultBoot.then(() => game.events.emit('vaultRefresh')).catch(() => {});
}
game.vaultHide = installVaultHide(game);
game.vaultCrack = installVaultCrack(game);
installVaultHeat(game);
game.vaultAudio = installVaultAudio(game);
game.leaderboard = installLeaderboard(game);
game.busted = installBusted(game);
// Modal plumbing: while a vault pad is open the pointer is freed for clicks, gameplay keys are
// gated (input.uiOpen) and the pause menu must not auto-open on the pointer-lock loss (pause.js).
game.uiModalOpen = false;
game.events.on('uiModalOpen', () => { game.uiModalOpen = true; input.uiOpen = true; input.clearHeld(); if (document.exitPointerLock) document.exitPointerLock(); });
game.events.on('uiModalClose', () => { game.uiModalOpen = false; input.uiOpen = false; });
// One owner for the interact key: the arbiter ranks mission verbs, vault crates, car doors and
// parked bikes by distance and dispatches the winner (systems/interact.js, called from loop.js).
game.interact = installInteract(game);
if (TEST_MODE) {
  testkeys.setupTestKeys(game);
  looseKeys.installLooseTestKeys(game, props, input, groundY);
  frontage.installFrontageKeys(game, input);
  selftest.installSelfTest(game);
  launchwatch.installLaunchWatch(game); // logs LAUNCH/BUMP: what the player's car hit when it leaves the ground
  game.telemetry = new telemetry.Telemetry(game);
  // Draw-call / triangle budget sweep across quality presets (harness/perf.js): logged after the
  // spawn view has settled, TEST_MODE only.
  import('../harness/perf.js').then((perf) => {
    perf.installPerfProbe(game);
    setTimeout(() => game.perfProbe.run().catch(() => {}), 8000);
  });
  game.chaseBot = new chasebot.ChaseBot(game);
  game.kerbRide = new kerbride.KerbRide(game);
  game.events.on('rideCrash', (sp) => game.kerbRide.onCrash(sp));
}

input.onKey((code) => {
  game.audio.unlock();
  game.hud.hideTitle();
  if (code === 'KeyN') sky.toggleNight();
  if (code === 'KeyL') game.events.emit('leaderboardOpen');
  // Seal your own stash where you stand, so there is something in the city for a rival to loot.
  // The interact verb on your own crate opens the same pad (gameplay/vaults.js).
  if (code === 'KeyH' && !game.uiModalOpen && !game.intro?.active && !game.pause?.paused && !game.player.car) {
    game.events.emit('vaultHideOpen');
  }
  if (code === 'KeyQ' && game.player.car) { const track = game.audio.setRadio(game.audio.station + 1); if (track) game.hud.radio(track); }
  // Code-pad tick for the synthesized vault SFX while a modal owns the keyboard.
  if (game.uiModalOpen && /^Digit\d$/.test(code)) game.events.emit('vaultPadDigit', code.slice(5));
});
window.addEventListener('pointerdown', () => { game.audio.unlock(); game.hud.hideTitle(); });

// Show the game: stop the meter, fade the loading card, then start the frame loop.
const ld = document.getElementById('loading');
unmountProgress();
if (rafId) cancelAnimationFrame(rafId);
if (ld) { ld.style.opacity = '0'; setTimeout(() => ld.remove(), 700); }
// Demo autopilot (?demo=1): plays and records the opening like a human would. See harness/demoDriver.js.
if (new URLSearchParams(location.search).get('demo') === '1') {
  const { installDemoDriver } = await import('../harness/demoDriver.js');
  installDemoDriver(game);
}
startGameLoop(game);
// The deferred tail (ambient traffic, cable car, far-city skyline) starts once the loading card
// is fading, so none of it competes with the downloads the game needs to be playable. The far
// city goes last: it is ~120 GLB requests and would otherwise hold the queue ahead of the
// street life the player is looking at.
if (!TEST_MODE) {
  setTimeout(() => {
    const trafficWarm = warmTraffic().catch((err) => console.warn('traffic warm', err));
    deferredTram();
    Promise.allSettled([trafficWarm, crowdWarm]).then(() => horizon.userData.startFarCity?.());
  }, 1200);
}
