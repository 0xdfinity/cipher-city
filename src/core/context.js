// The shape of the context object passed to systems.
//
// This file is documentation, not runtime code. The object is assembled in src/boot/game.js
// and is still mutable; the refactor in docs/REFACTOR_PLAN.md replaces reads of the whole
// aggregate with narrow dependency objects. Until then, this typedef is the contract a system
// may rely on. Fields marked optional are attached only in test mode or after boot.

/**
 * @typedef {Object} GameContext
 * @property {import('../world/roadnet.js').RoadNet} net Street graph; the placement source of truth.
 * @property {import('three').Scene} scene
 * @property {import('three').Camera} camera
 * @property {import('three').WebGLRenderer} renderer
 * @property {Object} city Result of buildCity/finishCity.
 * @property {import('../entities/founder.js').Founder} founder
 * @property {import('../systems/camera.js').CameraRig} rig
 * @property {Object} sky
 * @property {'foot'|'drive'|'talk'} mode Current player mode.
 * @property {Array<Object>} vehicles All cars, including traffic, the tram is separate.
 * @property {import('../utils/events.js').Events} events Cross-system event bus.
 * @property {Object} pathsData Pedestrian path data.
 * @property {Object} streetsData Street graph data.
 * @property {Object} props Prop field (buildProps).
 * @property {Object} bounds Dry-land boundary guard.
 * @property {Object} phys Rapier world adapter.
 * @property {(x: number, z: number, y?: number, maxD?: number) => (number|null)} groundY
 * @property {{ x: number, z: number, fx: number, fz: number, rx: number, rz: number, half: number }} spawn
 * @property {number} hitstop Fixed-step freeze timer.
 * @property {typeof import('../core/input.js').input} input
 * @property {import('../systems/player.js').PlayerControl} player
 * @property {Object} micro Micromobility field.
 * @property {Object} ride Ride system.
 * @property {Object} hud
 * @property {Object} minimap
 * @property {Object} fx
 * @property {Object} halos
 * @property {Object} audio
 * @property {Object} heat
 * @property {Object} traffic
 * @property {Object} tram
 * @property {Object} missions
 * @property {Object} peds
 * @property {Object} pause
 * @property {Object} [intro] Absent in test mode.
 * @property {Object} [pedNav] Attached after the navmesh downloads.
 * @property {Object} [telemetry] Test mode only.
 * @property {Object} [chaseBot] Test mode only.
 * @property {Object} [kerbRide] Test mode only.
 * @property {Object} [selftest] Installed by the harness.
 * @property {Object} [selfVals] Last self-test measurements.
 * @property {Object} [testCam] Test-mode camera override.
 * @property {(x: number, z: number) => boolean} isVisible
 */

export {};
