# Grand Theft GPU — build notes

A third-person open-world heist in **San Silicon** (SoMa/FiDi slice of the sf-city data), cel-shaded at golden hour,
foggy at night. You are a founder in a lime shirt with an idea and no compute.

## Controls
| Key | Action |
|---|---|
| WASD / arrows | move (camera-relative) · drive |
| Mouse (click to capture) | look |
| Shift | sprint (on foot, ~2× jog) · ride faster (bike / scooter) · boost (car: more engine force, higher top speed) |
| Z / CapsLock | toggle walk |
| E | talk / grab / advance dialogue |
| F (or Enter) | get in / out of a car (walks to the driver door, exit raycasts for clearance) |
| Space | on foot: jump (tap ~0.35 m, hold ~0.63 m; pulls up onto a ledge / bench / planter 0.2–1.2 m up, never onto a car) · in a car: handbrake drift (rear side grip → 1/3, restores over 0.3 s) |
| C | cycle the two driving cams (chase / low chase) |
| R | put a stuck car back onto the nearest lane (prompt appears when stuck) |
| Q | switch radio station (while driving) |
| N | toggle night (works in both modes) |

`?test=1` only: `0` self-test · `1` parked car on the long 2nd Street straight (founder beside it) ·
`2` medium-heat **wheeled** chase in the car ~50 m before the wide 2nd/Folsom 90° intersection, two security cruisers behind ·
`3` Tier 3 courier takedown (in the car near HQ, courier van spawned) · `4` Tier 3 demo-day run (next to Blaze at HQ) ·
`9` telemetry: press to start recording a row every 0.2 s (speed, steer, yaw rate, heading vs street, offset past the
carriageway edge, per-wheel contact/suspension, kerb state, heat/gauge, each cruiser's distance/sight/state); press again to
flush all rows as one `TELEMETRY [...]` console.error line (the screenshot harness keeps only the first 10 console lines).
`\` (backslash) kerb views on curved blocks, the two band views (2nd/Natoma corner, a 2nd St segment joint) and the divided streets (Drumm, Folsom), each press: next spot, car at rest in the kerbside lane, founder on the pavement.
`-` kerb step view: a pedestrian 2.5 m out on the nearest crossing walks up the kerb toward the founder (KERBSTEP height trace).
`Ctrl+B` rider kerb approach (on a bike at rest in the 2nd St kerbside lane, 35° to the kerb; hold W). `Alt+B` rider kerb
sweep: every rideable up and down the kerb at several speeds/angles, then a car / post / wall (KERBRIDE lines, ~4 min).
`Home` mantle scenes: a clean ledge near the founder (each press the next) · `Shift+Home` a tight ledge (something just past the
top) · `Alt+Home` the parked car side-on · `Ctrl+Home` probe only; each logs one MANTLEPROBE line 4 s later (and shows it on screen).
Setup keys only place position/state; they never touch tuning, assists or pursuer pace. Key 9 only logs.

## Cold-start route (no `--test`, all within ~200 m of spawn)
1. Spawn on the 2nd Street sidewalk (Natoma→Minna block) looking up toward downtown. Objective top-left: **Talk to the VC**.
2. **Vance Capitale · VC** stands 15 m ahead on the same sidewalk (lime diamond + name tag). `E` ×4 through his lines.
3. **Steal the GPU**: glowing card on a pallet ~26 m further, across the street (cyan diamond, edge arrow, minimap). `E` to grab →
   pop + chime + particles, heat ★★.
4. Your purple SUV is parked at the kerb 9 m from spawn (`F`). Lab security cruisers (dark SUVs, cyan/violet light bars) chase on
   the road network; corners, alleys and drifts break line of sight; heat drains while unseen.
5. Deliver to the **garage HQ** (≈230 m back down 2nd St, lime ring) → Seed round +$50k → stage **SEED**.

Then: `@gpu_whale` (anon) → ram the white GPU courier van 3× until it drops a crate (drones join at heat 3+) → Blaze the hype beast
→ timed Demo Day run → Priya Poach (recruiter) → Dr. Ada Doom (safety) at the data center → lift a rack GPU (alarm, heat 4) → HQ → **IPO**.

## The look
- Every surface is a `MeshLambertMaterial` patched via `onBeforeCompile` (`customProgramCacheKey` = `toon:*`): 4-band ramp with a
  hard terminator, shadow-map visibility folded into the ramp, violet hemisphere ambient for blue-violet shadows, albedo clamped
  < 0.88, rim light at night. GLB materials (cars, props, GPU, avatars) are converted; zero stock PBR in the scene.
- Facades are extruded from `buildings.json` (GLB walls/roofs are Rapier colliders only, removed from the graph): metre-space UVs
  (u along perimeter), per-building role colour as a vertex attribute (Victorian pastels < 16 m, stone/sand < 55 m, glass blues),
  cornice band + roof slab, one draw call per (320 m tile × height band). `Facade018/019/020` day maps are luminance detail under
  the role colour (25–28 % hue kept); the matching night emission maps mask windows; per-window hash gives ~75 % lit with tints
  from `#FFD9A0` toward amber/rose and varied brightness; roofs and cornices stay dark. Ground floors get procedural storefront bays.
- Post: single-pass depth outline (silhouette + perspective-depth Laplacian creases) in a dark violet local tint, then
  UnrealBloom at threshold 1.0 (only emissives: lamps, windows, signs, tail lights), then OutputPass. DPR capped at 2 everywhere.
- Dressing kit (one shared `InstancedMesh` per item, varied yaw/scale, one wind shader): lamps every ~14 m, meters, hydrants,
  trash cans, benches, newsstand boxes, bike racks, bus shelters, food carts, steam-vent stacks, planters, signals, stylised
  trees, date palms, striped awnings on storefront walls and a canvas atlas of parody startup signs (wall + double-sided blade).
- Landmarks in International Orange: a suspension bridge running from the freeway's east end out over the Bay and the three-legged
  Sutra signal tower on the western hill. Night: indigo sky + stars, lavender fog, sodium halos, damp-road sheen, warm windows.
- Narrow occluders (trees, poles, props, other cars) between camera and founder go screen-door ~25 % and drop their ink lines.

## Physics & feel
Rapier 0.21, fixed 1/60 accumulator (`min(dt, 0.05)`), interpolated render poses. Founder/peds: KCC with snap-to-ground and
autostep; peds ignore each other's capsules. Cars: dynamic chassis (CCD, rounded box from 0.26 m to the beltline, low COM) +
`DynamicRayCastVehicleController`; wheel mount height from spring sag `g/4k`; wheels measured from each GLB, baked wheels hidden,
only our suspension wheels drawn. Anti-roll/pitch damping torque, speed-sensitive steering, FOV 62→75°. Crashes: spark burst,
decaying camera shake ≤ 0.3 s, crash SFX. Capture: 2 s gauge at < 7.5 m and near-zero speed → short hitstop, fine/loot loss.
Invisible boundary walls 6 m inside the terrain edges and on the y ≤ 0.15 m shoreline, coral glow + edge flash on contact,
dry-land safety snap below y 0.05.

## Measured (this turn)
Self-test (`?test=1`, key 0) — clean, no `SELFTEST FAIL` lines. Values (walk 5 s then rest):
| invariant | measured | target |
|---|---|---|
| traffic side (min right-of-travel offset, two-way lanes) | +1.65 m | > 0 |
| tyre gap (worst, cars at rest) | 0.000–0.010 m | ≤ 0.03 |
| body floor vs tyre-contact plane | 0.012–0.032 m | ≤ 0.05 |
| founder sole at rest / after 3 s walking | 0.005 / 0.026 m | ±0.03 |
| pedestrian soles (worst) | 0.019 / −0.027 m | ±0.03 |
| bodies alive | 0 dead | 0 |
| walking head height / bind | 96.2 % | 95–105 % |
| ped stride (toe plant spacing) vs body travel per cycle | 1.13–1.31 m vs 1.10–1.30 m | ±20 % |
| input: D vs screen-right / +movementX turn | 1.00 / +0.10 | > 0 |
| stock PBR materials | 0 | 0 |
| draw calls / triangles (spawn view, 3 runs) | 256–259 / 647–699 k | ≤ 300 / ≤ 750 k |
| asset textures sampled | 44 | ≤ 60 |

`renderer.info.memory.textures` reports ~126 because it also counts composer/bloom render targets, the depth texture and one
bone `DataTexture` per skinned skeleton; image textures in materials are 44.

Before → after this turn: triangles 933 k → 650 k (procedural trees, per-kind stream radii, ped LOD hide > 70 m); draw calls
403 → ~220 (cars baked into one body + one wheel geometry); founder sole while jogging was not a walk measurement → walk band only.

Density from the spawn hero view at rest (frustum counts): pedestrians ≥ 6 (incl. VC and loiterers), moving vehicles 4–7 in
frustum (2–3 on screen), signs/awnings/props ≥ 20 (awnings, wall + blade signs, lamps, meters, trash can, bike rack, signal).

`node tools/check` — asset URLs, street/path graph connectivity, spawn/VC/GPU Right-of-Way + footprint clearance, banned real-world
names in string literals; ~40 ms.

Grounding/stride are at-rest / steady-walk invariants: tyre gap is sampled on cars below 2 m/s; stride compares the
plant-to-plant toe spacing of walking pedestrians with the distance their body actually travelled in that cycle.
Pursuit check (`grab GPU` → +2 heat): first cruiser spawns within ~2 s on a street 70–130 m out, reaches INTERCEPT in ~4 s;
the alarm gives responders 8 s before unseen heat drains.

Robotaxis: traffic taxis carry a spinning lidar puck with a cyan ring.

## This turn (critic round 2)
- **Density measured on screen now.** The self-test reports `screenPeds` / `screenMovingCars`: inside the frame AND not
  behind a building (camera ray vs static colliders). Spawn view at rest, three loads: peds 10 / 11 / 4–5 (the low run was
  before groups finished walking into frame), moving cars 7 / 7 / 4. Fixes: six people hanging out in front of the
  spawn-street storefronts (pairs talking, phone call) on both sidewalks 12–33 m ahead; traffic tops up the street in
  front of the camera whenever fewer than 4 cars are ahead within 160 m (spawned 125–175 m out, in haze).
- **Budget headroom** (needed for the extra life): every car's 4 wheels are drawn by one InstancedMesh per car model and every
  contact shadow by one shared InstancedMesh (was 5 draws/car + 1/person); sidewalks, curbs, markings and crossings are
  250 m tiles that frustum-cull (were 240 k always-drawn triangles). Spawn view 750 k → 546–560 k triangles, 271–281 draws.
- **Facades read as windows by day**: the night emission map now also masks glass panes by day (violet-blue glass with a sky
  reflection toward each pane's top, occasional warm blinds), frames keep the role colour.
- **Drift = arc, not spin** (cause: grip 2.2 g let the front rotate the whole velocity, and the kick had no limit).
  Tyre grip 2.2 → 1.35; Space cuts rear side stiffness to 1/3 and rear grip to 50 %; the handbrake kick stops at 19° slip
  or 1.1 rad/s yaw; past ~30° slip the rear bites back; while sliding the front wheels can't steer more than 9° past the
  direction of travel, so full-lock countersteer holds the arc. Measured from 15.6 m/s, D+Space then A: slip 25 → 33 → 37 →
  39 → 39° held for 1 s, speed 15.6 → 10 m/s, grip back on release. (DONE previously quoted 12.5 m/s only.)
- **Chase loop end to end** (scripted autopilot from key 2 through the Folsom corner): SPOTTED with cruisers 5–28 m,
  sight lost at ~18 s, then LAST_KNOWN_POSITION, heat 2.5 → 0.9 draining. A new readout under the stars shows
  SPOTTED / LOST YOU · CHECKING LAST SEEN / SEARCHING THE AREA · HEAT DRAINING.
- **Car entry**: the founder turns straight to the driver door and is seated by 0.85 s at the latest; the car being entered
  never screen-door fades. Talk radius 3.2 → 4.6 m and grab 2.6 → 3.2 m, so stopping a few metres short (or behind a
  pedestrian) still shows "E Talk to Vance" over "F Get in".
- Note for burst captures: each capture stalls the page, and physics advances at most 0.05 s per rendered frame (brief's clamp),
  so game time runs slower than the burst's wall-clock stamps.

## This turn (critic round 3): the chase escape, root cause
Telemetry of the critic's exact input (`2`, `w:3000`, `w+d:900`, `w:5000`) showed three separate causes:
1. **Physics of the corner, not a bug**: the car reaches the 2nd/Folsom junction at 17–18 m/s (≈40 mph). With ~1.5–2 g of
   tyre grip the tightest radius at that speed is ~16–20 m, so 0.9 s of steer turns 60–65°, never 90°; holding W then carries
   the car across the far kerb. Braking for the corner works: `s+d` for 0.7 s lines the car up on Folsom.
2. **Escape could not happen even after a good corner**: cruisers saw 115–150 m down any straight, and reinforcements were
   dispatched to the player's *live* position, so a fresh cruiser always arrived in sight. Now: sight range 85 m (outrunning
   them also breaks contact), reinforcements go to the **last reported sighting**, cruisers brake for corners they see coming
   on their route (where getaways gain ground), and they follow a braking envelope (stop ~9 m short) instead of ramming you to
   a standstill. Capture radius in a car 8.5 → 10.5 m so a box-in (they stop at ~9 m) can actually bust you.
3. **Dead stops on posts**: invisible prop colliders stopped cars dead. Street furniture now blocks people but not cars; a car
   knocks lamps, hydrants, meters, trees, news boxes over (sparks, clang, camera bump, 4–20 % speed toll). Tyre grip
   1.35 → 2.0, top-speed steering 0.16 → 0.22 rad.

Verified with the real harness (keyboard, not scripts):
`tools/screenshot --test --hold 2:100 --hold w:2500 --hold s+d:700 --hold w:6000 --shot esc_a` → on Folsom at 33 mph,
HUD **LOST YOU · CHECKING LAST SEEN**, heat 2.5 → 2 stars draining. Telemetry run of the same input continued:
cruisers LAST_KNOWN_POSITION at 96–124 m, heat 2.5 → 2.2 → 1.5 → 0.9 while unseen; stopping and waiting lets a SEARCHing
cruiser find you again (heat stayed 0.8 there). Key `2` now starts the chase already rolling at 9 m/s, ~45 m from the junction
centre in the kerbside lane, cruisers 30/45 m behind at the same pace.

Self-test: PASS; spawn view `screenPeds` 12, `screenMovingCars` 4, 286 draw calls, 630 k triangles.

## This turn (critic round 4): why ordinary play lost the chase — a system change, not a corner patch
Root causes, found by replaying a whole cold sequence (talk → grab → walk to car → drive off and turn) with telemetry:
- **Cruisers ended up in front of you.** Close-range intercept aimed at your position plus ~1.2 s of lead, so a cruiser beside
  or ahead cut across into the junction you were turning into. Now the lead-intercept only applies when the cruiser is behind
  you (relative to your travel), with ≤0.6 s lead; otherwise it follows the road route like everyone else.
- **Parity meant no corner ever paid off.** Cruisers matched your straight-line pace at medium heat. Now their pace rises with
  heat: 0.9× your top speed at heat 2, parity around heat 4. Responders that haven't seen you yet drive at 17 m/s (they're
  answering a report); full pace only after contact.
- **Capture at the car door.** Responders could box the car while you were still getting in. Now there's no capture in the first
  6 s of a fresh alarm, and the gauge takes 2.5 s at a standstill.
- **The other failure: heat drained before any chase.** After the theft, responders spawned 110+ m away and the heat drained
  before they arrived. Now a fresh alarm sends two cruisers from 70–95 m (out of view), heat can't drain until one of them
  has actually seen you (or 20 s pass), and the cruiser count follows heat (2 at heat 2).
Cold replay, measured (founder walks to Vance, talks, crosses to the GPU, walks to the SUV, drives off along a route with a
turn): `SPOTTED` at 73 m → `LOST YOU · CHECKING LAST SEEN` (cruisers L74–L116) → heat 2.0 → 1.4 → 0.8 → 0.1 → **HEAT LOST** in
~9 s, mission advanced to "Bring the GPU to the garage HQ". The same replay also produced a long chase on a straight with a
cruiser holding at 55–80 m and keeping sight (no corner taken), which is the intended pressure.

Also this turn:
- **After a conversation the camera hands control back facing the next objective** (eases toward it, any mouse move cancels),
  so W after Vance's last line heads across the street toward the GPU, not into the shop glass.
- **Visible traffic at spawn**: the street ahead is topped up whenever fewer than 5 cars are within 100 m in front of the
  camera, spawning 85–110 m out. The self-test only counts a moving car within 100 m (anything farther was sub-pixel haze):
  spawn view `screenMovingCars` 2–4, `screenPeds` 8–15.

## This turn (critic round 5): why the car froze after a kerb, plus the street's landmark
- **Throttled but immobile on "open paving" — root cause found.** Probing contacts showed the front wheels hanging in the air
  (suspension fully extended) while the chassis rested on the outer edge of the raised sidewalk slab: behind many sidewalks
  the ground is up to 0.3 m lower than the slab, so a car that ran wide beached itself on a hidden ledge. Every sidewalk
  segment's outer edge now ramps down (or up) to the ground behind it over 1.2 m; the same probe now shows all four wheels
  in contact.
- **Wall strikes stuck instead of glancing.** Car bodywork friction 0.35 (averaged with the walls' 0.9) → 0.04 with the
  Min combine rule, restitution 0.15: a missed corner now scrapes along the building and keeps rolling. With the critic's
  exact input (`2`, `w:2500`, `s+d:800`, `w:2000`, `w:2500`) the SUV now ends on Folsom's carriageway at 9 mph with 2 stars
  (before: wedged against the corner building at 0 mph). It can still be blocked head-on by a traffic car; reversing frees it.
- **No capture with a cruiser beside you after key 2**: key 2 sets heat directly, which left the alarm timer undefined, so
  the capture-grace check never passed. Fixed (timers initialise at construction).
- **Landmark + moving vehicle in the poster:** an International Orange cable car with cream trim, a bell and open running
  boards runs in the oncoming lane of 2nd Street toward the hero camera at ~5.5 m/s (kinematic body; cars bump it; traffic
  queues behind it; it loops out of sight behind the camera). At the hero moment it is ~40 m up the street, center frame.
  The self-test counts it as a moving vehicle; spawn view `screenMovingCars` 3–4.
- **Storefronts read as glass, not panels:** shop glass is dark and nearly unlit by the sun, with a warm interior (shelves,
  counters) showing through as soft emission by day; tower ground floors now get glazed lobbies too, so side streets have bays.

## This turn (critic round 6)
- **Storefronts rebuilt (the poster's weak spot).** Cause: last turn's "interior" was a flat warm emission (~0.12 linear)
  over the glass, which read as pale panels with cream stripes. Now one shared `shopfront()` function drives both the lit
  colour and the glow: one shop = 3 bays with a door bay chosen per shop, near-black plate glass with a drifting diagonal sky
  reflection, kick plates, a cream door handle, coloured goods stacked on two shelves behind the glass, warm pendant lamps,
  and a coral OPEN sign in some doors. At night the goods, lamps and OPEN signs glow over a warm graded fill (no flat
  rectangles). Applies to every band, so side streets and tower lobbies get it too.
- **Coasting on ice.** Off-throttle the car now has engine braking/rolling resistance: 34 mph → 28 → 21 → 12 → 6 → 2 → 0
  over ~6 s with no input (before: 30 → 21 mph after 9 s). Handbrake slides keep their low drag.
- **Freeze on corner paving.** The raised sidewalk slab's two clipped ends at junction corners were open steps; they now ramp
  down to the ground like the outer edges did last turn.
- **Lamp post in front of the GPU.** Mission spots are now protected zones for *all* street furniture: the GPU pallet (5 m),
  the kerb you cross to reach it (4 m) and Vance (2.5 m). Measured: no lamp/hydrant/meter/tree within 5 m of the pallet.
- The story after the HQ delivery is already chained in free roam (anon → courier ram → Blaze → recruiter → Dr. Doom →
  rack → IPO); keys 3/4 are shortcuts, not the only way in.
- Self-test PASS; spawn view `screenPeds` 8, `screenMovingCars` 5 (incl. the cable car), 264 draws, 581 k triangles.

## This turn (critic round 7)
- **Released car wandered onto the pavement — cause and fix.** Two parts: (a) the slide-arc steering limiter (front wheels
  follow the direction of travel while sliding) also ran with no input, so leftover slip after a turn kept the wheels
  turned; it now only acts while steering or holding Space. (b) A car released a few degrees off the street's direction
  simply ran diagonally into the kerb. Hands-off lane hold for the player's car: with no steer input on a carriageway and
  within 20° of the street, the front wheels self-centre up to ~5° toward the street direction (like caster on a crowned
  road); any steer input or the handbrake overrides it. Measured after a lane-change wiggle then release at 14 m/s: before,
  heading stayed 13° off and lateral offset ran −4.5 → −9.8 m (onto the sidewalk); now heading settles to the street and
  lateral offset holds at −4.2 m while coasting to a stop.
- **Tighter cold loop:** the dock GPU moved 5 m closer (now ~16 m from Vance, directly across 2nd St; grab range 4.2 m),
  and the garage HQ is ~134 m from spawn (was ~230 m), where the next three archetypes (@gpu_whale, Blaze, Priya) appear
  right after the delivery.
- **Shop displays:** goods now differ per shop (item width, height and gaps), sit on visible shelf edges, and no longer
  form a repeated sticky-note grid. At night ~30 % of shops are closed/dark and the rest have different brightness, with
  the interior glow graded down from the ceiling.
- Self-test PASS (walk 5 s + rest); 271 draws, 602 k triangles; `tools/check` OK.

## This turn (critic round 8): the car hugging the kerb under throttle — root cause
- Telemetry from key `2` with W only: heading constant (46.2°), steer 0, all four wheels in contact — the car was *not*
  yawing. Its lateral offset was −3.75 m on a 10 m street: lane geometry put the kerbside lane centre at 3.75 m (4 lanes on
  a two-way 10 m street → 2.5 m lanes), leaving a 2.1 m car 0.2 m off the kerb, so the slightest bend of the street polyline
  put the right wheels over it. Lane centres (two-way and one-way) are now clamped so a car's edge keeps ≥ 0.6 m off the
  kerb (`RoadNet.laneOffset`). Traffic uses the same lanes, so it stops kerb-hugging too.
- Removed last turn's hands-off lane-hold assist (it treated a symptom). The slide-arc limiter fix (front wheels only follow
  the slide while steering/handbraking) stays — that was the real cause of post-turn drift.
- Harness, critic's input (`2`, `w:2500`): the SUV is in its lane mid-junction at 38 mph (k2a); after `s+d:700`, `w:6000` it
  runs wide onto Folsom's broad paving but keeps rolling (55 mph), no freeze. A follow-on telemetry run shows the car can
  still be spun by a collision on Folsom; the escape still depends on taking the corner cleanly.
- Self-test PASS; `tools/check` OK.

## This turn (critic round 9, final budget)
- **Drift at street speed.** Cause: during the handbrake the rear grip limit only fell to 50 %, which at 15+ m/s still held
  the tail in line (reads as a lane change). Now rear grip drops to 30 % (bites back past ~30° slip), and the handbrake kick
  scales up a little with speed. Measured from key 1 + F + W 4 s (16.7 m/s), Space+D 0.28 s then Space+A:
  slip 1 → 4 → 20 → 27 → 27 → 24 → 19° over ~0.75 s while countersteering, heading 41–51° off the street, then on release
  slip 1–2° (grip back within ~0.3 s). Speed 16.7 → 10.4 m/s through the slide.
- **"Heading never relaxes after a released turn" — working as designed, by measurement.** With zero steer input the front
  wheels return to straight (steer target 0, return rate 3 rad/s ≈ 0.15 s from full lock), and the car then holds whatever
  heading it had, as a real car does; nothing pulls it back to the street's direction (I removed the lane-hold assist last
  turn because it was an assist, not a fix). A turn released a few degrees short therefore drifts across the lane at that
  angle; the player corrects with A/D. The kerb ramps don't steer: their quads are flat-sloped ramps the tyres ride over.
- Known open: no reviewer has yet seen the corner escape; the chase now depends on the player lining up the corner.

## This turn (critic round 10, budget exhausted): the "push with no input" measured
Replayed `2`, `w:2500`, `s+d:700`, `w:2500`, then released everything and logged every 0.2 s for 3 s
(speed, heading vs nearest street, lateral offset, front steer, yaw rate, wheel contact, suspension, nearest vehicle):
- Front steer is exactly 0.000 the whole time; there is no steering return problem and no road-crown pull.
- At release the car still carries **yaw momentum from the braking turn**: yaw rate −2.25 rad/s with −11° rear slip
  (lift-off/brake oversteer from `s+d`), decaying to 0 in ~0.6 s — that alone adds ~40° of heading *after* the keys are up.
- In a second replay the car hit a kerb/prop 0.2 s after release (front-right suspension compressed to 0.09 m, one wheel
  off the ground, speed 17 → 8.7 m/s, yaw −1.44 rad/s). Kerb strikes and knocked street furniture are the lateral push.
- After the yaw dies out (≈0.6 s) yaw rate stays at 0.00 and heading stays constant: the car does not turn by itself.
So the drift onto the pavement comes from the corner input (braking + full lock leaves the car rotating), plus kerb impacts
— not from the vehicle rotating unprompted. I tried more angular damping (0.6 → 2.2) to kill the residual yaw: it does, but
it also cut the handbrake slide from 27° to 14° held and made countersteer overshoot, so I reverted it. The right fix is
tyre-side yaw damping that applies only off-handbrake; I ran out of budget before doing it.

## This turn (critic round 11, last budget): tyre yaw damping landed
- Off the handbrake (and with ≥3 wheels down), the body's yaw rate is damped toward what the steering geometry asks for
  (`v·tan(steer)/wheelbase`), modelling grippy tyres resisting extra rotation. Same replay as last turn
  (`2`, `w:2500`, `s+d:700`, `w:2500`, release): yaw rate at release **−0.01 rad/s (was −2.25)**, heading constant,
  speed 17.3 → 14.9 m/s over 1.2 s with all wheels down — no leftover rotation carrying the car into the kerb.
- Handbrake slides are untouched: key 1 + F + W 4 s, Space+D then Space+A → slip 4 → 20 → 27 → 26 → 23 → 16°, grip back on release.
- Still open: the corner itself (s+d at ~37 mph) exits wide (6–12 m off the street centre), so whether the chase breaks
  sight still depends on how the corner is taken. Not re-verified end to end.

## Final state (budget exhausted)
- Car escape is **not achieved** on any verified input. Last probe: key 2 then plain W for 15 s straight down 2nd St —
  heat stays 2.5 / SPOTTED; at ~9 s the car rear-ends slower lane traffic at 24 m/s and spins 180°, and a cruiser closes in.
  Corner exits still run wide onto open corner plazas. Open causes not yet fixed: corner radius vs speed on these junctions,
  open corner paving that reads as drivable runoff, and traffic blocking the getaway lane. Tier 2 remains unproven.
- Working: cold talk → grab (GPU ACQUIRED, heat), cold car entry, wheeled pursuit, capture/BUSTED with fine and recovery,
  coasting, kerb ramps, tyre yaw damping, handbrake slide telemetry 20–27°.

## Polish pass (P0): cars stay on the carriageway; the chase can be escaped
**Tooling first.** `tools/screenshot` was hardwired to the archived run folder (`~/san-silicon-runs/v27-auto-100/workspace`),
so every capture, self-test and build it ran tested *that* copy of the game, not this one. It now resolves its own folder.
All measurements below are from this repo's build.

**Root cause (geometry).** Raycast wheels treated the 0.15 m sidewalk trimesh as ground (suspension travel 0.25 m), so an
angled kerb strike drove the car up onto the slab, and junction corners were flat open paving.

**What changed (each a commit, each measured with key-9 telemetry):**
1. Collision groups `WALK` (sidewalk tops) and `CURB` (invisible 0.55 m car-only kerb lips along every sidewalk edge, 4 cm
   inside the kerb). The car chassis ignores `WALK`; the lip stops a car on the carriageway before any wheel reaches a slab.
2. Geometry that sat on live lanes, found by the self-test and offline sweeps, is no longer built: the first-draft junction
   arcs (drawn from street *centrelines* at node radius: a wall across half of every lane at every junction; self-test
   `tyre_gap` failed 2/5), edge lips inside other streets (4.6 % of lip points), and sidewalk slab over other streets'
   lanes (5.9 % of slab samples, tested over each quad's whole area, not just its corners).
3. **Raised, kerbed corners** (`src/world/corners.js`, pure geometry): each sidewalk end joins the neighbouring street's
   round the apex on curves through the kerb-line intersections; the corner slab gets a visible kerb face, and the lip
   follows the same curve, so a car is only ever stopped by a kerb it can see. 890 corners kerbed, 370 skipped (their
   slab would sit on a lane; they keep open paving, never an invisible wall).
4. **One-way kerbs.** Wheels stand on `WALK`. A Rapier contact-filter hook makes lips ignore a car whose centre is past the
   kerb line (it drives back off the pavement) until the whole car is back on the road. A slow deliberate push (throttle,
   < 1.5 m/s, nose off-road for 0.5 s) bumps the car up the kerb. Glancing hits at speed are still deflected.
5. **Pursuers obey the carriageway too.** Close-range direct aim at the player now requires the straight line to stay on
   road; round a corner they follow the route and brake for it (before: they cut across the corner plaza, gaining 9 m).
6. **Oncoming cruisers stop short as a roadblock** (braking envelope uses the player's velocity *away* from the cruiser;
   before, a head-on cruiser was allowed the player's speed and rammed the getaway car at 11 m/s).
7. **Low-heat cruisers slower than the player** (DONE's stated design; it wasn't true): engine power 0.62 + 0.075·heat
   (heat 2: 0.77, was 0.91), top speed 42·(0.72 + 0.06·heat).

**Measured.**
| check | result |
|---|---|
| key 2 + `w:2500 s+d:700 w:6000`: car centre vs edge line | never past it except +0.8 m mid-junction; 2 lip strikes on Folsom deflect it parallel at 16–22 m/s |
| same, cruiser gap after the corner | 21 → 60–68 m by t 8.6 s (was 19 → 42 m, always in sight) |
| key 2 escape (sight lost → heat 0, no bust) | 2 of 3 runs: `LOST YOU · CHECKING LAST SEEN` at t≈9–11 s, `HEAT LOST` at t≈15–18 s; 1 run caught after a kerb strike + the input coasting to a stop |
| cold route, keyboard only (Vance → GPU → car → escape) | one full escape inside 30 s of game time: Minna turn breaks sight instantly, heat 2 → 0 in 5.4 s, gauge 0 throughout; other blind-input runs both escape and get busted (see below) |
| slow kerb push (Minna wedge input, 2 runs) | climbs, crosses the pavement, drives back down; the run that was busted there (gauge 0.85) climbs out and escapes |
| glancing kerb hit, 6 m/s at 34° | deflected back parallel |
| capture while stopped in sight | GETTING CAUGHT gauge fills (shot) |
| self-test | clean in 14 of the last 15 runs; one `ped_sole` 0.051 m (location now logged) |
| `tools/check` | OK; now also fails if any kerbed corner or sidewalk quad sits on a carriageway — 678 ms (was ~40) |
| load cost | `buildStreets` 789 ms once at load |
| frame rate | 59.9 fps median in every chase run |

**Honest limits of the verification.** The harness only plays open-loop keystrokes. A fixed W-only script cannot steer
through 2nd Street's jog at Mission or a narrow street at ~22 m/s; every bust in the blind-input runs followed such a
crash or wedge, which a player steering by eye avoids. The cold route was not replayed by a human.

## Polish pass 2: playtest glossary (S2, S5, S3, L8, L9, L5, L6)
Each item measured before and after (key-9 telemetry rows now also log traffic stalls with a reason code, people mid
hit-reaction, and founder contact: wanted vs actual speed, slide angle, groups touched, nearest pedestrian).
| item | cause found | fix | before → after |
|---|---|---|---|
| S5 traffic deadlock | no right of way: crossing/head-on pairs at junctions each saw the other ahead and waited forever, queues froze behind; the stuck timer never ticked for them | follow → yield; mutual crossing/head-on block → only the lower-priority car yields; recycle cars stalled > 20 s when out of view | stalled > 15 s after 90 s idle: 11–13 of ~21 → 0–2, 0 at end |
| S2 contact slide | controller slid along anything at the projected speed; pedestrian capsules 0.2 m against ~0.25 m shoulders | ped radius 0.3; bumped people get shoved and the founder stumbles; a car contact kills the glide | along a car 2.47 → 0.65 m/s; people no longer pass through each other |
| S3 ped hit reaction | a kinematic capsule is infinite mass: cars stopped dead on people | capsules not solid to cars; `Peds.hitCheck` launches (arc, backflip, bounce, lie, get up), nudges, or makes people dive clear | key 5: dives at 7.6–13 m/s, launches at 4–6.6 m/s, car keeps rolling (6.63 → 6.4 m/s) |
| L8 occluder x-ray | per-fragment screen door showed insides through the holes | whole-object hide decided per object/instance, Bayer dither at the edge, backfaces dropped | stippled trash can by the camera → hidden whole (cars same path, not staged) |
| L9 night bloom | white sign backgrounds emitted ~1.05, over the bloom threshold | sign emission scaled by texel whiteness | blown-out white rectangle → legible sign; rhythmic halo flicker not reproduced |
| L5 buildings in the road | alleys with no width data defaulted to 8 m | `RoadNet.fitToBuildings` narrows streets between their buildings | wall on a carriageway 3,119 → 551 m; buildings in a road 132 → 19 |
| L6 collider gaps | only 5 prop kinds had colliders | every knockable prop solid to people (bounding-box colliders) | same walk: straight through the trash can → deflected around it |

Test key 5 (setup only): in the parked car on the long 2nd St straight, three people standing in its lane ahead.
Self-test clean after every slice. A key-2 run after S5 crashed into traffic on Folsom and did not escape: with the
gridlock gone, the getaway street has more live traffic (variance noted, not chased).

## Demo insurance: pause (beyond the glossary)
The chase used to keep running whenever the player looked away: Esc did nothing, releasing the mouse did nothing, and
leaving the tab left the car to be caught unsupervised.
- `src/ui/pause.js`: Esc toggles pause; losing pointer lock (Esc releases it, a click outside releases it), hiding the
  tab, or blurring the window pauses too. The card dims the frozen city and lists the controls plus the current
  objective, and says "click or Esc to resume".
- While paused the frame loop skips the whole fixed step, missions, heat, HUD timers, sky and `AudioContext.suspend()`s
  the audio, and keeps drawing the last frame; paused time is discarded on resume so physics never jumps. Resuming by
  clicking the card re-requests pointer lock.
- Measured (key 2 chase, Esc at ~13 m/s, 3 s wait): telemetry records no rows while paused and two paused frames 1.5 s
  apart are pixel-identical except the heat-star CSS flash; the card click resumes with the chase still at ~11–13 m/s.
  Self-test clean 3/3, `tools/check` OK, 59.9 fps.

## Demo insurance: an overhead drone no longer freezes heat
At heat 3+ the chase could never be won: the drone hovers 16 m over the target with a clear line of sight down, and a
drone counting as "seen" pinned `anySeen` true, so heat would not drain after a clean corner. A drone is now the eye in
the sky only: it keeps the pursuit's last report live (responders are aimed at where you actually are), but only a
cruiser's line of sight holds heat.
- HUD reads "DRONE OVERHEAD" (amber) while it has you, with "· HEAT DRAINING" once the drain starts; the escape
  objective says the same. Telemetry rows gain `drone` (drones up) and `dseen` (a drone has line of sight).
- Also fixed: two drones could launch for one chase (`spawnDrone` awaits the GLTF load, so several frames queued it).
- Measured (key 6 setup: heat 3.05 on the long straight, drone overhead, no cruiser staged): before the fix heat sat at
  3.05 for 11.4 s of telemetry; after, it drains at 0.42/s from 1.2 s to 0 in ~6 s, and the first cruiser to arrive
  re-locks it. 59.9 fps, no page errors.

## Demo insurance: the chase shows you the corner to take
`escape` cleared the objective target, so during the getaway there was no arrow, no marker and no instruction — the
player had to guess which corner breaks line of sight.
- While escaping in a car with heat, the objective arrow and minimap now point at the next junction ahead, and the
  game picks the branch whose exit (22 m around the corner) no cruiser can see, judged with the same 85 m sight rule
  the pursuit uses. An amber ring and floating marker sit on the corner and the objective reads e.g. "TURN LEFT onto
  Folsom Street — a building between you and them".
- The search walks past plain bends and short connector stubs to the first real junction (2nd/Folsom is reached
  through an 8 m stub; the next one on 2nd is 187 m away), and holds the same corner while it is still ahead, so the
  instruction does not flip left/right as the network snaps between junction nodes or cruisers move.
- It hides on foot, when the corner is behind, and when heat is lost (objective advances to the garage).
- Measured (test key 7 = the key-2 chase during the escape step): `turn` telemetry reads `left Folsom Street` from
  the first frame, moves to `right Harrison Street` after driving through the junction, and the screenshot shows the
  amber ring/marker on the corner with the HUD line. Key 6 with the drone and no cruiser sight: heat 3.05 → 0 at
  t 7.0 s, nav clears, "HEAT LOST", objective advances. Self-test clean 9 of 10 runs (one unrelated `ped_sole`
  0.27 m flake), `tools/check` OK, 59.9 fps.

**Still open (next):**
- A human plain-keyboard pass of the cold escape (Definition of Done 1), ideally a few tries, judged by eye.
- L5: the 3.6 m sidewalk band still runs under ~1,000 buildings' walls (storefront bases); 19 buildings still stand in
  a road (some span it). L9: rhythmic halo flicker unverified. L8: a car as occluder not staged.
- S1 nav-graph compliance; L1 wheels, L2 variety/recycle, L3/L4 car bake and paint, L7 palms: untouched.
- Cruisers can still hold sight at 80–85 m on a long straight after a kerb strike costs the player speed.
- Junction aprons raised and kerbed but bare (P1); 167 corners still unkerbed where the corner area itself is a
  carriageway in the road model; P1 look, P2 re-measure, P3 audio.

## Junction runoff: corner kerbs are clipped to fit, not dropped whole
- A corner whose raised slab or car-only lip ran onto another street's lanes (skewed junctions, merges, short
  connectors) used to be dropped whole: no lip, no slab, open paving a car could cut across. `cornerKerbs` now
  tests each ~1.5 m cell of the corner and keeps the stretches that fit, stopping where a cell would reach a
  carriageway: 884 whole corners become **1,123 pieces** (+239), with 202 corners that had nothing now running on
  from at least one sidewalk end. A mid-corner island that joins neither sidewalk is still dropped; 167 corners
  where every cell is on a carriageway are still skipped (the 2nd/Folsom X, where the two street bands nearly
  touch, is one of them).
- Sidewalk slab ends with no corner used to ramp down 1.4 m to the ground, and a car could ride up that ramp onto
  the pavement past the kerb lips (2,667 of them; only 20 at junctions). Each such end now closes with a visible
  kerb face at slab height plus a car-only lip on the same line (2,699 ends), so the climbable on-ramp is gone.
- Measured: `tools/check` passes with 1,123 kerbed corner pieces and 24,728 sidewalk quads off every carriageway;
  a 90 s idle audit shows 3 traffic crashes, 4 wrong-side samples of 1,791, 0 sky spawns, 0 stuck people; a ~50 s
  drive of the key-1 route 1 crash, 4 of 2,373; self-test no failures; 59.9 fps.

## Cars: real wheels, smooth paint, and kerbs you can drive over
- **Kerbs are mountable for every car.** The invisible 0.55 m car-only kerb lips are gone, with the one-way contact
  filter that made them passable once a car was already on the pavement, `phys.rowClearance`, and the "slow push for
  0.5 s climbs a kerb" workaround they needed. A wheel reaching the visible 0.15 m kerb finds the slab top and the
  suspension (0.25 m travel) takes the step, so any car rolls up with a bump, at speed or at an angle: angling into
  the kerb at 30 mph climbs it with all four wheels on the pavement (tyre gaps 0.00-0.05 m). Cost, accepted: AI cars
  can now leave the carriageway too. 30 s idle: 0 pavement samples of 3,152 (traffic keeps its lane). A chase: police
  followed the player off the road (88 of 2,005 samples), and one distant cruiser cut a corner onto the pavement for
  ~2 s. This supersedes the "cars stay on the carriageway" P0 result for AI.
- **Right-hand wheels rendered inside out.** All four wheels of a model are drawn from one instanced mesh; the right
  pair reused the left geometry mirrored (`scale.x = -1`). three.js flips triangle winding for a mirrored *object* but
  not for a mirrored *instance*, so every right-hand wheel showed its inside. They are now the same geometry turned
  180 deg about Y (hub facing out); the roll direction is unchanged.
- **Van wheels wobbled.** Its GLB comes with the front wheels steered ~20 deg, and the front-left wheel was copied to
  all four corners, so every van wheel spun around a skewed axis. The template now takes the straightest single
  left-hand wheel unit (van: its rear wheel; SUV/taxi/compact unchanged); radii and track widths are unchanged.
- **Paint was faceted.** The models are authored flat-shaded (SUV body: 74 % of position-shared vertices carry split
  normals, 29 deg apart on average), so every facet took its own toon band and highlight. `bake` now averages vertex
  normals across faces sharing a position within a 50 deg crease (area-weighted, oriented by the authored normal),
  keeping panel lines and tyre sidewalls hard.
- **Rear tyres disappeared in chase cam.** Every car's wheels shared one material with the see-through occluder fade
  on, while the player's body had it off; the player's rear wheels sat on the camera's sight line and were dithered
  away. The fade is now per wheel instance (`aNoFade`, 0/1 from `uFadeOff`), so the player's wheels never fade.
- **Sinking tyres.** Measured live per wheel in telemetry `tg`: within 0.05 m of the ground in normal driving. The
  kerb-scrape wheel lift came from the lip walls and is gone with them. A car parked off-road can still draw one
  hanging wheel up to ~0.4 m into the raised surface beside it.
- `tools/check` OK (1,123 kerbed corners; walk lines 0.3 % on road), self-test clean, 59.9 fps, draw calls unchanged.

## People and traffic behaviour (the complaints list)
- **Struck on foot by a car:** the founder is launched by the same cartoon HitReaction as pedestrians (shorter, back
  up in ~2 s), or knocked aside by a creeping car — never pushed along in front of the bumper.
- **Pedestrians are no longer immovable:** contact on foot is a bump (one stagger, a lean, a pause to look round,
  sometimes an annoyed gesture); a dead-on sprint sits them down; mission characters get nudged and walk back.
  Walkers sidestep someone ahead. Measured: running into people keeps 3.45-3.64 m/s, each stumbles ~0.5 m aside.
- **People standing in junctions:** the walk graph is split where it runs over a carriageway (8.3 % of walk length
  was on road, now 0.3 %, guarded by tools/check 4b); loiterers and spawns only on sidewalks.
- **Kerbs at walking pace:** Rapier's autostep never climbs a 0.15 m kerb below ~1.3 m/s (isolated test, every
  controller setting, the founder's too), so people walking off a crossing stood pressed against the kerb. Peds now
  step up a 0.05-0.35 m step they're pressed against (and slide at 60 deg, as the founder does).
- **Traffic:** spawns never in view (camera ray) or above the road; progress re-projected from the car's real
  position; junction right of way; one-way and two-way dead ends avoided (a U-turn at the end of an alley ran up
  onto the plaza); cars follow a lane path with a curve through each junction and slow for bends ahead; obstacles
  are cars on that path (nose/centre/tail), oncoming only when really in the lane; opposing straight-through cars
  share a junction; a stalled hold is released after 2 s; a car waiting 3 s gets its turn.
  Measured (90 s idle): carriageway leaks 0-2 samples of ~9,000 (was up to 457 mid-change, 2-16 before), wrong side
  0 (was 1-21), cars stalled > 5 s averaging 3.4-8.0 (was 8.2), > 15 s 0.7-5.0 (was 3.8). Run-to-run spread is wide.
- Pursuit routing is unchanged: a filleted-route follower was tried and measured no better (pursuers on the pavement
  4-48 samples vs 0-10), so it was reverted.

## Pedestrian NavMesh (Yuka), proven on one walker
- tools/navmesh.mjs builds public/assets/nav/ped-navmesh.json from streets.json + paths.json + buildings.json (never
  the GLB): 1 m cells off every carriageway by 0.3 m (or in a crossing corridor), clear of footprints by 0.3 m with
  all four cell corners outside, within 20 m of a street or 3 m of a mapped footway; islands < 300 m2 dropped; greedy
  rectangles. 75,648 regions, 889,104 m2, 93 % of the walk graph covered; tools/check 4c re-checks it against the
  map data (and fails a stale or leaking mesh).
- src/world/pednav.js builds the Yuka NavMesh with hash maps (Yuka's fromPolygons/graph build are O(n^2)), adds
  T-junction vertices so neighbours share whole portals, fills the spatial index directly; findPath is Yuka's.
  Build ~0.4-1.3 s after load; ~131 MB heap. Paths 1-5 ms.
- Proof (test key `.`): the nearest person walks to a point 40-90 m away across a street. 5 of 6 runs arrived
  (81-114 m paths, 0 samples off the mesh or in a building, carriageway only at crossings); the 6th met street
  furniture, sidestepped, gave up after 12 s and rejoined the walk graph (the fallback). Everyone else still walks
  the FootGraph.

## Crowd variety
- 11 street bodies (5 women, 6 men; not the founder's, the mission cast's or uniforms) dealt from a shuffled deck,
  preloaded four at a time; a person recycled out of view comes back as a different body; three in four get a
  clothing recolour (shader tint, no textures; never the founder's lime). 28 people show 21-25 distinct looks (was
  5). Eleven is the texture budget: 24 bodies measured 75-91 textures against the self-test's 60.

## Wayfinding: map, route to the objective, trip meter, drift feet
- Minimap restyled like a phone maps app: light land, pale building blocks, white streets with a soft casing, warm
  arterials (primary/secondary), blue bay. The water comes from the terrain mesh where it dips below the sea plane
  (the GLB `water` mesh is one flat plane under the whole map, so it can't be drawn as is). N (red), E, S and W sit
  on the rim and turn with the map. Next to the map: a compass chip (N/NE/.../NW of the founder's or car's
  heading) and the current street name (RoadNet nearestEdge, held until another street is clearly nearer, so it
  doesn't flicker at junctions), and one quiet line: `On foot 30 ft · Driven 186 ft · 0.6% explored`.
- Route to whatever `missions.target` is (VC, loot, HQ, the courier van, the escape corner): a blue line on the
  minimap and cyan chevrons on the ground over the next 42 m on foot / 90 m at the wheel, drifting slowly toward
  the target. On foot it is the pedestrian NavMesh (sidewalks, plazas, crossings) once loaded; at the wheel, and
  before the mesh loads, an A* over the street graph that starts from where you are along your street (both
  directions tried, so it never starts by sending you back to a junction behind you). It re-plans every
  0.35 s (car) / 0.6 s (foot) after you move, and up to 5x a second for a moving target. Measured: 0 of 208-259
  one-metre route samples inside a building footprint (213 m walk, 265 m drive); plans take 0.1-0.5 ms (street) and
  1-5 ms (walk). One InstancedMesh of 40 chevrons (4 triangles each, MeshBasic like the mission rings, no texture).
- Trip stats: foot and driving distance accumulate from frame-to-frame movement (a jump of > 15 m is a teleport and
  doesn't count). Explored = 25 m cells within 40 m of you / the 3,522 cells a street or its sidewalks touch.
- Drift: while a handbrake slide lasts (handbrake broke the rear loose, slip still > 0.14), `DRIFT 28 FT` sits above
  the speedometer; 0.25 s after the slide settles it clears. Measured in a 30 mph handbrake turn: 21 -> 28 ft, then
  gone when the car stopped.
- `?test=1` logs a `GUIDE {...}` line every 4 s (route length, samples in buildings, plan ms, trip stats).
- Spawn-view budgets (cold load, no keys, self-test key 0, 3 runs each): main 9b58379 draw calls 263/271/286,
  triangles 571k/611k/631k, asset textures 54/56/56; this branch 260/269/287, 602k/608k/698k, 56/56/56. The runs vary
  more with traffic and crowd than with this change; structurally it is +1 draw call while chevrons are showing,
  +12 triangles at spawn (3 chevrons, max 160), 0 textures.
## Near-misses stay on the ground; street chatter
- **Who counts as in a car's path (Peds.hitCheck):** someone reacts only if their body lies inside the car's swept
  width along its current arc (the yaw rate bends the predicted path) and the car is < 1.2 s away at > 5 m/s. It used
  to be anyone within 0.8 m of the car's side line, 2-10 m ahead at > 7 m/s, so people on the pavement beside a
  kerb-lane car took a 4.5 m/s sideways dive through the air. Real contact at >= 4 m/s still launches (HitReaction
  unchanged: backflip, spin, splat, bounce).
- **The near-miss reaction is grounded (Ped.dodge / NPC.dodge):** 55 % sidestep just far enough to clear the car's
  side (0.6-1.8 m, through the character controller, so walls and kerbs still block) with a 0.12 m visual hop; the
  rest flinch where they stand and are launched if the car keeps coming. Then a beat facing the car with a nervous
  Rocketbox clip.
- **More emotion clips on gameplay events (avatar.js emoteClip):** bumped on foot picks an annoyed clip (angry, deny,
  shrug; was one clip), near-miss a nervous one (listen/idle/talk nervous, stressed), getting up after a launch a
  recovery one (dusting off, shaking arms, rolling the head, scratching the head). Mission characters rotate through
  talking gestures every 3-4.5 s mid-dialogue, after their own talk clip.
- **Proof, test key M** (positions only: in the parked car at rest in the kerbside lane, right side 0.5 m off the
  kerb, six people standing on the pavement 0.3-2.4 m behind the kerb, 25-60 m ahead; hold W). Before: 1 dive and 1
  freeze from the two nearest people (car side 0.5 and 0.8 m from them; no contact). After, two runs: all six passed,
  0 reactions, 0 m moved each. Then key 5 (three people standing in the lane, a deliberate run at them): 2 sidesteps,
  1 flinch, and the flincher was launched at 14.7 m/s (burst: a dodger standing beside the lane with a line in a
  bubble, then a body in the air). The AUDIT line (key 9) now reports peds {launch, dodge, flinch, log} with each
  event's gap to the car side and pavement clearance.
- **Street chatter (systems/chatter.js):** short lines in a speech bubble over the speaker (two pooled DOM elements,
  so no draw calls, meshes or textures), in the satire voice: bumps (40 %), near-misses (50 %), getting up after a
  launch (60 %), at most one reaction line per 6 s; overheard lines when the founder walks within 3.5 m of someone (at
  most one per 22 s) or drives past slowly (2-13 m/s, within 6 m, at most one per 30 s); nobody repeats a passing
  line within 90 s; lines dealt from a shuffled deck per kind. Mission characters have their own bump/hit lines. No
  lines during dialogue. Measured: 2 lines in 167 s of walking past the key-P row and on along 2nd St (0.7/min:
  a Vance bump line and an overheard rent line); 2 lines in the kerb-pass + lane-clip drive (a near-miss line and a
  passing-car line). The AUDIT line reports chatter {lines, by kind, last}.
- **Budget (cold-load spawn view, self-test key 0), main 9b58379 vs this branch:** draw calls 250 / 254 / 275 vs
  277 / 278, triangles 551k / 611k / 614k vs 590k / 617k, asset textures 56 vs 56. The spread is traffic and people
  in view; the change adds no meshes, materials or textures (bubbles are DOM; emotion clips are animation-only GLBs).
## Series A opposition: the poaching van (box it in)
- Series A now pushes back. The moment Dr. Ada Doom agrees to join, a rival lab's poaching van (the brief's poacher
  recruiters / poaching vans) pulls up at her kerb; she gets in for the perk ("free kombucha and a closed-source
  hug") and it drives her to its offer-signing, a ring-marked junction 340-520 m of road away. The verb is the
  **box-in**, not a ram and not E-to-talk: get a car in front of the van in its lane and hold it stopped for 2.5 s.
  The van's own LaneAI brakes for whatever sits on its lane path; the gauge (`BOXED IN 0-100 %` on the objective
  line) fills only while the thing it stopped for is your car, and drains once it rolls again. It floors it (15 m/s
  vs 12.5) once you're within 30 m. Ramming it only earns a hint toast ("RAMMING WON'T STOP IT"); knocking it over
  (on its side > 2 s) also frees her ("VAN WRECKED").
- Win: Ada steps out on the kerb beside the van, +$150,000, the van leaves as ordinary traffic, story goes on to the
  rack lift. Lose: the van reaches the signing, she signs, -$25,000 recruiter fee, and the next rival poaches her at
  the door: the same van leaves for a new signing (ClosedAI -> MisAnthropic -> ShallowBrain -> Hallucinity -> ...),
  so the chase continues instead of resetting the story.
- Route: the van steers with a road network that answers `nextEdge` with the exit on the shortest legal route to
  the signing (one Dijkstra per signing over the drivable graph); everything else is the stock LaneAI (junction
  right of way, lane path, braking). Stuck on geometry 6 s with nothing ahead and out of sight, it is put back in
  its lane 6 m on (measured once: wedged on a bend of Main St 745 m from the player; traffic recycles the same way).
- Ada now waits on a street a van can drive away along: the data center's own stub of Spear St is a one-way dead
  end (`traps()`), so spawnDoomer takes the nearest edge >= 40 m with an open direction (Main St, 77 m from the
  data center), on the kerb right of that direction. The rack stays 6 m along from her.
- Stage ladder fixed: Demo Day now closes the Series A (`SERIES A` toast), so the rack delivery reaches `IPO`
  (before, the stage only ever advanced twice and the IPO toast read "STAGE: SERIES A").
- Test keys (test mode, positions only): `O` story at Ada joined, van starting 40 m before her, founder in the
  parked car beside/behind it (chase it yourself); `I` the same with the car already standing in the van's lane
  30 m past Ada. POACH lines on the error console trace the beat.
- Measured (scripted, `tools/screenshot --test`): `I`: van stops at Ada, she gets in (t 7 s, route to the ClosedAI
  signing 528 m), it drives into the car's lane, stops 8.9 m behind it (blockBy `parked` = the player's car), gauge
  0.3 -> 2.5 s, step -> `rack`, cash 1,200 -> 151,200, Ada back on the kerb. `O` with no input: pickup at t 6-9 s,
  van averages ~8 m/s (junction waits included), reaches the ClosedAI signing at t ~60-67 s, rival -> MisAnthropic,
  new signing 466 m away, fee taken; 0 page errors. An earlier run before the unstick rule: the MisAnthropic van
  wedged at (228, -722) for good (the reason for it). Pre-pickup block (car parked ahead of Ada) also wins.
- Budget: nothing is created at load (the van, its marker and the signing ring exist only during the beat), so the
  spawn view is unchanged. Spawn view self-test (key 0, cold load, 3 runs each, values via a temporary console.error
  in selftest.js, reverted): main 9b58379 289 / 252 / 304 draw calls, 689 k / 562 k / - triangles, 56 asset
  textures; this branch 278 / 270 / 304 draw calls, 668 k / 644 k / 651 k triangles, 56 asset textures. Delta 0
  (traffic/ped variance; the 304 `budget_draw_calls` flake shows on both). During the beat: one van (the existing
  `van` kind, no new textures) + one MeshBasic marker + the 2-mesh signing ring: +0 textures, ~+4-6 draw calls.
## Pursuit turns with the street (road-graph routing, lane-line following)
Cruisers still route with A* over the street graph (no NavMesh). What changed is the line they drive along that route.
Before, they aimed at the first route point 9 m or more away. Those points are street centrelines, so at every junction
the aim jumped from corner to corner and the cruiser cut across the apex. A stale `cornerAhead` flag also held them at
8 m/s with the handbrake on.
- `RoadNet.routeLegs`: A* as street legs, starting where the cruiser is and in the direction it is going. The old
  `route()` started from the nearer end of the street, which could be behind the car. Turning round costs a 25 m
  penalty. The street a cruiser is on is pinned from its current line, so re-planning inside a junction box no longer
  flips between streets. The last leg runs on past a moving target, in the direction the target is going.
- `src/systems/routepath.js`: each leg sits in its right-hand inner lane (one-ways use the middle). The legs are joined
  where the lane lines cross and smoothed with a ±8 m moving average. A 90° junction becomes one arc of about 9 m
  radius. Offline, over 400 random routes, 0.2 % of path samples put a car's side over a kerb line and 0 % put its
  centre near one.
- `Heat.drive`: re-plans every 1 s (3 s out of sight). Steering is pure pursuit 5–14 m ahead by arc length, scaled to
  the steering lock the car has at its speed. Speed comes from the bends ahead: 6 m/s² sideways, braking at 6 m/s².
  Pedals are graded and the handbrake is no longer used. The cruiser closes directly on the target only when the line
  between them has no bend. Sight, heat, pace, spawning and capture are unchanged.
- Measurement tooling (test only): keys J/K/L run the key-2 chase while a test driver presses W/A/S/D through
  `input.sim` in game time. J turns left onto Folsom, K turns right onto Folsom, L goes straight on along 2nd.
  H/U are J/K seen from a fixed camera over the junction. Telemetry now logs each cruiser's position, clearance and
  mode, and AUDIT sums kerb and pavement samples for cruisers and the player.

**Measured** (same driver inputs, 13 s each, old = 7b1fea2 heat.js, new = this commit; clearance is `rowClearance`,
> −1 m = the car's side over the kerb line, > 0.5 m = centre on the pavement; player clearance −1.72 to −1.84 m in
every run except old K2, where the player reached +1.59):
| run | cruiser samples over kerb line | on pavement | at 2nd/Folsom (25 m) over kerb / deepest | gap at 10 s |
|---|---|---|---|---|
| J left ×4, old → new | 87 → 8 (of ~730) | 65 → 0 | 10 → 5 / +0.38 → −0.74 m | 9,50,9,52 → 50,50,50,51 m |
| K right ×4, old → new | 57 → 3 | 39 → 0 | 2 → 0 / +7.29 → −1.39 m | 68,25,69,67 → 53,55,55,55 m |
| L straight, old ×1 → new ×2 | 50 → 0 | 36 → 0 | 0 → 0 | 9 → 8,8 m |
Closest approach is unchanged (J 8–11 → 13–14 m, K 14–15 → 14–15 m). The old far-responder pavement runs ended
parked on a corner plaza 3.5 m off the road; none did in the new runs. Burst `newturn` (key H, fixed camera): both
cruisers come down 2nd, swing through the junction box on the carriageway and follow the player onto Folsom.

**Render budget (spawn view, cold load, self-test key 0; values printed by temporarily switching the self-test's
`console.log` to `console.error`, reverted).** main 9b58379: 230 / 276 / 256 draw calls, 491k / 615k / 578k triangles.
This branch: 284 / 278 / 282 draw calls, 599k / 638k / 675k triangles. Asset textures are 56 on both, GPU textures
64–142 on both. The change adds no meshes, materials or textures. The pursuit code doesn't run at spawn (no heat) and
the test driver doesn't run without a key, so the spread is the traffic and crowd in view, which differ run to run.
The ranges overlap (276 vs 278).

**Limits.** All runs are at heat 2.5 with two staged cruisers. The 13 s runs don't reach a loss of sight, so
escapability is judged by the gap after the turn, which is as large or larger than before. A cruiser is still most
likely to cross the kerb line on a left-turn exit (5 samples in 4 runs, never onto the pavement). Self-test: no
failures in 4 of 5 runs; one `ped_sole` flake (pedestrians; it also showed on the tooling commit before this change).

## Buildings behind the curb, parallax shop interiors, designed signage
- **Setbacks (L5 closed).** RoadNet trims every footprint after fitting street widths (`src/world/setback.js`): walls
  near a street are densified to 2 m, each vertex is pushed straight away from its nearest carriageway until it
  clears the carriageway plus the 3.6 m sidewalk band (`rowClearance >= WALK_W`), then straight runs are re-merged.
  Footprints that would fold, keep < 1/3 of their area or still have a street through them are dropped. Facades are
  built after the RoadNet from the trimmed footprints and their mesh is the building collider (GLB walls dropped).
  tools/check and tools/navmesh.mjs share the pipeline (`footprintsFrom`); the ped navmesh is regenerated.
  Measured on 2,108 footprints: wall on a carriageway 554 m in 18 buildings -> **0**; wall inside the sidewalk band
  27.2 km in 1,008 buildings -> 0.97 km in 101 (all >= 2.81 m out, simplification slack); 1,012 trimmed, 16 dropped
  (4 spanning a street, 6 folded, 6 shrunk). tools/check fails on any wall sample on a carriageway or > 0.1 % within
  3 m. Drive of ~3 blocks (key 1, F, W): every frontage sits behind the sidewalk.
- **Interior mapping** in the facade toon shader: one ray-box test per pane. Shops (9.6 x 3.3 x 4.5 m) show shelves of
  goods on the back wall, a tiled floor, a counter and ceiling lamp pads; upper windows a 2.8 m room with a desk and a
  monitor. Flat toon steps per face. The room is emitted (dim by day, warm at night) so sun and shade show the same room.
- **Signage**: one 2048 atlas (Anton / Bebas Neue / Rajdhani / Share Tech Mono via FontFace) + one merged mesh.
  32 parody shops with name > kicker > tagline in five layouts (accent bar, boxed + pill, monogram roundel, bulb
  marquee, terminal prompt); fascias are 0.2 m deep boxes with painted returns (some rounded, some on a backer),
  blades are lettered discs on an iron arm, ~144 rooftop billboards (four ads) stand on legs with a catwalk. Night
  glow only on lettered faces. Overlapping wall signs are thinned.
- **Budget, spawn view (self-test key 0, 3 runs each)**: main 9b58379 draw 279 / 281 / 302 (one FAIL 302),
  tris 583k / 661k / 677k, asset textures 56; this branch draw 221 / 268 / 229, tris 478k / 643k / 522k, asset
  textures 56. Delta: signage still 1 draw + 1 texture, interiors add no textures or draws; no increase measured (the
  run-to-run spread from crowd loading is larger than any delta). No SELFTEST FAIL in 3 branch runs; 59.9 fps.
## Cable car: no more riding its bumper on ice
- The cable car is a kinematic box in the CAR group, but it was never in Peds.hitCheck, so the founder's character
  controller just slid along it as it pushed into them. Measured on 9b58379: standing 0.9 m in front of it, carried
  34.6 m in 6.4 s at 5.5 m/s pinned to the bumper; walking into its nose, carried 11+ m; walking into its flank,
  dragged 4.6 m along the side.
- Now (src/world/cablecar.js, src/systems/feedback.js, one line in Peds.hitCheck): it brakes for people in its lane
  ahead, founder included (traffic cars already did); it is in hitCheck with its 2.9 x 8.8 m footprint, so contact
  with its ends is a car strike (>= 4 m/s: knocked flying; slower: knock aside); its long flank knocks you clear
  sideways instead of launching you along it through its own body. Same three cases after: in front, struck once,
  thrown 6.2 m and the tram stops 7.7 m short of where you land; walking into the nose, the tram brakes from 5.5 to
  1.8 m/s, you are knocked 1.65 m out to its side and it stops; walking into the flank, knocked 1.5 m outward, 1.4 m
  along (was 4.6 m along, pinned).

## Cars that read: texture colours, two-tone paint, rubber-and-rim wheels, nine kinds
- Bake (src/entities/vehicle.js): a textured part used to take its material's flat factor (the van's tyres came out
  light grey; a one-texture atlas car would be one colour). Each face now takes the colour covering most of it in
  its texture (7 texels voted, read on the CPU at load from a 512 copy; still no textures drawn). See-through decal
  faces are dropped. Paint keeps the texture's shading as a ratio times the car's paint, with the lower body up to
  18 % darker than the shoulder; 'auto' paint finds the paint swatch on an atlas car; liveries (cab, ambulance)
  stay as authored. Lights painted into a texture become head/tail lights by position.
- Wheels: every face is cut at 66 % of the radius; outside is rubber, inside is rim (near-black rims become brushed
  grey with a darker hub), so wheels read as tyre + rim at any distance, not one dark disc.
- Wheels welded into one mesh are found by shape (round, thin, at the corners, touching the ground) plus what sits
  inside them; wheel units cluster by position, not by parent node.
- Fleet (traffic.js KINDS): suv, robotaxi, van, compact, plus mini, muscle, vintage, cab and ambulance from the pack
  (low-poly hatch, bus, police sedan, mini truck and fire truck tried or rejected: smeared detail texture, 12 m
  length, pursuit look-alike, 27k triangles, welded wheels).
- The robotaxi's lidar puck is one mesh in the car's material (aKind 5 ring), was three meshes (-2 draws per taxi);
  an empty wheel pool is hidden.
- Spawn view (cold load, self-test key 0), vs 9b58379 measured the same way: draw calls 262-276 (was 281-302),
  triangles 623-646k (was 674-677k), asset textures 56 (was 56). Self-test passes 3/3; tools/check ok (60 asset refs).
  One 9-kind fleet census: suv 3, van 2, compact 5, muscle 3, mini 4, taxi 3, vintage 2, cab 1.
## Street furniture square to the kerb; awnings hold still
- Shelters, food carts, news boxes, bike racks and benches take the street's own along/across directions
  (props.js `SQUARE`): no more random +-17 deg skew, and bike racks now run along the kerb instead of standing
  across the sidewalk. Trees, hydrants and vents (round) keep their random turn. Measured over all 2,760 placed
  pieces: 12 sit > 3 deg off the *nearest* street, all at junction corners where the cross street is nearer.
- Awnings (canopy and valance) and the food-cart umbrella have no wind sway at all; trees and planters still sway.
- Budget: geometry and draws unchanged (same kit pieces, same instance counts). Self-test x3: no FAIL.

## Tree species, real tree colours, and park pockets on open paving
- All eight trees in the Poly pack load (oak, sycamore, elm; date, fan, queen, royal and potted lady palms). Each
  file's palette texture is sampled per triangle into vertex colours at load (64 px read-back, graded toward the
  kit's greens/browns, sky-facing leaf faces warmer, down-facing cooler), then disposed: brown trunks, green
  fronds, coconuts, two-tone crowns, and no texture on the GPU. The old loader painted every triangle one green
  (the 0.5-grey material colour passed its leaf test).
- Street trees: oak/sycamore at 7-9 m with crowns capped at 5.5 m wide (the files are 12-15 m wide); street palms
  date/fan. Heavier elm/queen/royal only in parks. Broadleaf trees past 60 m draw as the kit's 3-clump tree (LOD).
- Park pockets (src/world/parks.js, pure, Node-testable): a 3 m grid of ground >= 5.95 m past the kerb and <= 32 m
  back, 1.6 m off footprints, 3.5 m off mapped crossings, 1.8 m off footways/paths/steps, half-width + 2.5 m off
  every streets.json roadway (service lanes, busways, ramps the city mesh paints as asphalt), and off the mission
  avoid zones (+6 m; the HQ zone is now in that list). A site needs a whole disc of r 6.5/5/4 m, sites >= 17 m
  apart; beds on slopes > 0.5 m or the shoreline are skipped. 554 sites, 381 built: raised lawn bed with stone
  edging, 1-3 trees (30 % palm groves), shrubs, flower beds, a lady palm, and a bench outside facing out.
- Draws: one BatchedMesh holds every species, the LOD tree, lawns, shrubs and flowers (1 draw + 1 shadow), replacing
  the tree and palm InstancedMeshes (2 + 2): -2 draws nominal, no new materials, 0 new textures (the kit material
  gained a USE_BATCHING branch for wind phase and occluder fade).
- Spawn view, cold load, self-test key 0 (this build is noisy: traffic and people vary per run):
  main 9b58379, 6 runs: draws 269-287 (one 302, the known flake), tris 583k-669k, textures 56.
  this branch, 6 runs: draws 272-288, tris 605k-668k, textures 53-56. Greenery streamed at spawn: 59 instances,
  26k triangles before culling (was ~14 date palms at 1,120 + ~100-tri kit trees).
- Load: site search is ~0.5-2 s CPU (measured under heavy machine load; grid of 3 m cells over the street extent).
- Proof shots (debug-teleported founder, not committed): park pocket on the plaza at (-138, -153) reads as a park,
  shelter at (68, -48) and food cart at (40, -64) sit flush with the kerb. Self-test x3: no FAIL.
## Micromobility: parked bikes, scooters and bike-share docks you can ride
- **Assets:** the pack's unused usdcraft bicycle, electric scooter, kick scooter and bike-share dock. Baked at load
  (src/world/micromobility.js) like vehicle.js does: vertex colours, no textures, the toon Lambert. Collision proxies
  and spokes are dropped, tyres and rims become low-poly tori/discs, and every other part is decimated by vertex
  clustering (cells about a third of the part's thickness, coarsened until the model fits its budget). Triangles:
  bicycle 29,156 -> 1,764, e-scooter 21,348 -> 1,083, kick scooter 7,274 -> 786, dock 1,732 -> 432. Frames, decks and
  dock posts take a per-instance livery (an `aPaint` attribute masks the instance colour).
- **Placement:** 3,009 machines: bikes locked beside the existing bike racks, 96 bike-share stations (5 docks, bikes
  angled 30 deg into them, one dock sometimes empty) against shop fronts, dockless scooters at the kerb (in the gaps
  between meters and lamps, aligned with the street, a little askew) or dumped against a shop front. Clear of the
  carriageway, buildings, every furniture placement and the mission spots. A station and an e-scooter are always in
  the opening view. Parked machines have a PROP collider (people walk round them); cars knock them over as with other
  street furniture.
- **Drawing:** one BatchedMesh draws all four models (one draw call); a pool of 38 instances (bikes 10, e-scooters
  10, kick scooters 6, docks 10, nearest first within 95 m) is re-pointed as the player moves, culled per instance.
  Contact shadows use the shared blob pool.
- **Riding (src/systems/ride.js):** F/Enter near a bike or scooter, when it is nearer than any car door, walks up to it
  and gets on (prompt "F Ride the e-scooter"); W/S/A/D ride; F hops off to whichever side has room, and the machine
  stays parked there. It is an arcade model on the founder's own character controller (no second vehicle physics):
  speed and heading are integrated, the KCC moves the founder's capsule (walls, cars, furniture, kerbs, swept, so no
  tunnelling), and a ray the machine's half-length ahead stops the front wheel at whatever is there. Street rules: top
  speed on the carriageway (bike 8.5, e-scooter 7.2, kick scooter 4.8 m/s), walking pace on the sidewalk (3-3.2 m/s,
  prompt says so); traffic brakes for the rider as for anyone in its lane. Riding into something faster than 6-9 m/s,
  or being hit by a car, throws the rider off (the shared hit reaction) and the machine falls over. The founder sits
  on the bike (Rocketbox seated-at-table clip, raised to the saddle) or stands on the deck, leaning into turns; the
  chase camera settles behind as it does for a car. Cars stay the chase vehicles.
- **Test key B** (?test=1, positions only): the nearest parked e-scooter is wheeled into the kerbside lane of the long
  2nd St straight with the founder beside it on foot.
- **Measured:** cold load (player page) shows the station and two scooters in view (tools/shots/cold.png). Ride proof
  (B, F, W 15 s, S, F): `RIDE end escooter ... ridden 103.6 m in 20.2 s, max 7.2 m/s, carriageway 20.2 s, sidewalk
  0.0 s` from Tehama to the Folsom junction; the founder ends on foot beside the parked scooter ("F Ride the
  e-scooter"). Earlier runs rode into a lamp post, a trash can and a shop wall and stopped at each (no tunnelling).
  Self-test: no failures (6 runs).
- **Budget (spawn view, self-test key 0, vs main 9b58379):** the same frame drawn with and without the fleet's mesh
  (test-mode `MICROCOST` line): **+1 draw call, +12,522 triangles (27 machines streamed), +0 asset textures**
  (WEBGL_multi_draw present). Worst case with every pooled instance in view: ~37.5k triangles. Whole-frame
  self-test totals, 3 runs each after a 20 s settle: main 263 / 291 / 293 calls, 627-660k triangles, 56 textures;
  this branch 291 / 297 / 299 calls, 622-736k triangles, 56 textures (traffic and crowd make the totals swing by
  ~30 calls and ~100k triangles run to run, hence the A/B line above).
- Files: src/world/micromobility.js, src/systems/ride.js (new); src/main.js, src/systems/player.js (the F verb),
  src/entities/founder.js (ride step hook, moveBy, riding pose), src/systems/selftest.js (walking monitor skips a
  rider), src/systems/testkeys.js (key B).
- Gaps: wheels don't spin and pedals don't turn (one static mesh per model); arms on the scooters hang at the sides;
  no lane-keeping beyond the sidewalk speed limit; bikes don't go back into docks; peds walking into a parked machine
  turn round as they do at other furniture; the HUD speedometer shows only for cars.

## Setback behind the band, legal wayfinding, a parody rival, a billboard at spawn
- **Buildings fully behind the 3.6 m sidewalk band (src/world/setback.js).** The pass pushed 2 m vertices to exactly
  WALK_W and re-simplified at 0.12 m, so chords round junction arcs and merged runs left walls 2.8-3.6 m off the
  carriageway. Now: 1 m vertices pushed to WALK_W + 0.2, simplify at 0.06 m, loops a push ties at a concave corner
  are cut out, and every wall is re-measured at 0.5 m (RoadNet.rowClearance's rule) and re-pushed on 0.5 m vertices
  (up to 3 more rounds) until clear; a footprint that still isn't clear is dropped. Measured on every wall at 0.25 m,
  before -> after: **105 buildings / 948.7 m of wall inside the band -> 0 / 0 m**, worst wall 2.80 -> 3.61 m off the
  carriageway, 0 on a carriageway either way; dropped 16 -> 15 (folded 6 -> 1, spanning 4 -> 0, shrunk 6 -> 7, still
  in band 7), 2,092 -> 2,093 buildings, footprint area 1,575,667 -> 1,569,199 m2 (-0.4 %). Park sites 566 -> 571, none
  touching a footprint or carriageway (16 rim samples each). Segment lookups are cached per 8 m cell, so the pass got
  faster (RoadNet build in Node 1.5 s -> 0.57 s). Still one pipeline: `footprintsFrom` -> RoadNet -> setback, shared
  by the game, tools/check and tools/navmesh.mjs; ped navmesh regenerated (86,814 regions, walk-graph coverage
  99.9 %). **tools/check** now samples every wall at 0.5 m and allows zero samples inside WALK_W (was 0.1 % within
  3 m).
- **Wayfinding respects one-ways (src/systems/guide.js).** At the wheel, streetRoute drives one-way streets only
  from -> to: on your own street (leave by the junction ahead), in between, and on the target's street (enter at its
  from end; a target behind you on your own one-way goes round the block). Shortest legal route; when none exists it
  falls back to the old one-ways-ignored route (GUIDE logs `legal:false`). On foot one-ways don't apply.
  Also fixed: since b4e8536 (shared MinHeap) guide pushed `(node, f)` into a heap keyed on its first argument and
  read the f back as the node, so **every street route was null**: no driving line or chevrons. Proof, test mode
  `GUIDEPROOF` (60 seeded street-to-street trips, each route sampled every 2 m against the one-way direction of the
  street under it): old rule 49 of 60 routes ran the wrong way down a one-way (12,634 samples); new rule 0 samples on
  the 58 legal routes; 2 trips have no legal route (target on a one-way only reachable against its arrows) and fall
  back (429 samples); 0 route samples inside a building; worst plan 3 ms. Example: Washington St (-563, -971) to
  Main St (342, -606): old 1,276 m with 339 wrong-way samples, now 1,475 m with 0. Live: key O puts you in the car
  for the Series A van, `GUIDE {"mode":"street","legal":true,"wrongWay":0,...}`.
- **Rival lab 4 is Hallucinity**, "a butler who answers before you ask. Confidently" (was a real search brand); Ada's
  line follows. tools/check bans `jeeves` and `perplexity`. Key O: the Series A beat plays (POACH start, ClosedAI van,
  route line and chevrons on Main St); Hallucinity is the fourth van, after three lost signings.
- **A billboard you can read at cold load (src/world/signs.js; props.js sign block passes the view).** billboardSpots
  takes views; the opening view (mirrors main.js's spawn) gets the board it reads best: a 6-32 m roof with a street
  wall 35-140 m ahead within 30 deg of the view axis, the board turned on its roof to face the viewer (<= 55 deg off
  its wall), up to 16 m wide, kept inside the roof, on the lowest 1.4 / 3 / 4.5 m frame that shows all 9 face test
  points over every other roof (eye 1.3 m low and roofs 1 m high for margin). Result: SYNERGEN "AGI: ARRIVING NEXT
  QUARTER", 16 m wide, 84 m up 2nd St on a 24 m roof, 4.5 m frame, facing 0.96 (tools/shots/cold_board.png, no keys).
  Same atlas, same merged sign mesh; 144 boards as before (it takes a regular board's 70 m slot).
- **Budget (spawn view, self-test key 0, cold load, 6 runs each; b4e8536 built from git archive vs this branch):**
  b4e8536 draw 272 / 265 / 277 / 282 / 261 / 282, triangles 659k / 685k / 739k / 708k / 656k / 734k (mean 697k), 53-56
  asset textures, one `ped_sole` 0.242 m flake; this branch draw 273 / 282 / 287 / 278 / 287 / 273, triangles 707k /
  729k / 762k / 699k / 753k / 704k (mean 726k; `budget_triangles` FAIL in 2 runs, 762k with 14 vehicles measured and
  753k), 56 asset textures, no other failures. Deterministic deltas: draw calls +0 and textures +0 (the board lives
  in the existing sign mesh and atlas); the vista board is 72 triangles and replaces another board (144 either way);
  the set-back outlines have +260 vertices city-wide, which the facade builder turns into 138,406 -> 140,595
  triangles city-wide (+2.2k; +0.6k in tiles within 400 m of spawn). The +29k gap in the means is inside the
  run-to-run spread (sd ~35k on b4e8536 alone, traffic and crowd); the geometry this branch adds is ~2.3k. Heavy-traffic
  spawn frames on either build sit close to the 750k line (b4e8536 max 739k).
- Files: src/world/setback.js, tools/check, public/assets/nav/ped-navmesh.json, src/systems/guide.js,
  src/systems/poach.js, src/systems/missions.js, src/world/signs.js, src/world/props.js (sign block + import).
## Loose street furniture: trash cans, news boxes and cones move when you hit them
Before, every trash can stood like a bollard: a PROP collider that people stopped dead against, and only a car could
knock it over (an instant snap to 83 degrees, no motion). Now the light kinds (`trash`, `newsA/B/C`, `cone`) react
to anyone (src/world/looseprops.js):
- **On foot:** walking into one shoves it ahead with a wobble; its PROP box travels with it, so you push it rather
  than stop. Running into it (>= 2.4 m/s for a can, 2.7 for a news box, 0.9 for a cone), shoving it against the
  kerb or a wall, or a fourth shove in a row tips it over: it falls under a gravity-style tilt, skids, and its
  collider is removed, so a fallen can is never an invisible wall. A can already down is kicked along by whoever walks
  through it (and by the founder riding a bike or scooter). Founder speed is the controller's intended velocity,
  so a can the capsule is pressed against still gets shoved.
- **Pedestrians:** a brush nudges it (half strength: a rock and a few centimetres). They never tip a can, only cones.
- **Cars:** the existing `knockCheck` now hands light props to the same system: over, a small hop, a skid of up to
  0.55 x speed with friction, kicked again if the car keeps pushing it. The sparks/clang/speed toll fire once.
- **Rules kept:** every slide step is checked against the carriageway (`rowClearance > CURB + 0.25`) and buildings
  (0.3 m pad); a blocked step slides along the kerb or stops, so a knocked prop ends at the kerb at worst, never in
  the lanes. Fallen props have no collider, so they never block the sidewalk or the walk lines. Moved props are put
  back home, upright with their collider, once they are out of the stream radius. Heavy furniture (lamps,
  hydrants, meters, planters, benches, racks, shelters, vents, carts) is unchanged on foot; a car's 0.8 m shove of a
  heavy prop is now skipped if it would land on the carriageway.
- **Drawing:** a moving prop rewrites only its own slot in its existing InstancedMesh (the slot index is recorded
  at stream time) and the buffer is uploaded once per frame when something moved. No new meshes, materials,
  textures or draw calls; kit.js is untouched.
- **Test keys (?test=1, placement only):** T founder 5 m before the nearest trash can with a clear run-up (hold W;
  Z first to walk), Y the same before a hydrant, G in the parked car on the sidewalk 10 m before a can rolling at
  8 m/s, V the nearest can set 2.2 m ahead of a walking pedestrian in view; X logs `LOOSE {...-after}` (moved, down,
  tilt, rc = metres behind the carriageway edge, collider kept, founder distance, counters).
- **Measured** (`LOOSE` lines; shots in tools/shots/, gitignored):
  - Run (T, W 2.3 s): `founder:trash:3.6:down`, the can tipped (tilt 1.57), moved 0.38 m, rc 2.2, collider dropped;
    the founder carried on 8.3-9.6 m from a 5 m run-up (loose_T_turn.png: can on its side behind him).
  - Walk (Z, T, W 6.5 s): three shoves at 1.4 m/s (`founder:trash:1.4:up` x3), over on the fourth, then one kick;
    moved 0.75 m, collider dropped, the founder covered 9.1 m in 6.7 s (1.36 m/s of 1.4: not stopped)
    (loose_W_push.png: can leaning ahead of him; loose_W_turn.png / loose_W_turn2.png: lying behind him).
  - Car (G, 8 m/s): `car:trash:8.9:down` then three more kicks as the car kept pushing it; moved 6.0 m, came to rest
    at rc 2.03 (on the pavement), collider dropped, 0 kerb stops needed.
  - Pedestrian (V): 3 nudges, can moved 0.35 m and stays upright with its collider; with no setup at all, passers-by
    nudged 8-31 cans per 15 s run near spawn, 0 tips.
  - Heavy (Y, hydrant, W 3 s): founder stopped 4.5 m along the 5 m run-up, against it; hydrant moved 0, collider kept
    (loose_Y_hydrant.png).
- **Budget (spawn view, self-test key 0; SELFTEST line read by temporarily switching it to console.error,
  reverted):** this branch 268 / 257 / 275 draw calls, 666k / 635k / 708k triangles, 56 asset textures, 3/3 PASS.
  b4e8536, same method: 261 / 263 draw calls, 631k / 656k triangles, 56 asset textures (a third run, 224 calls /
  527k / 53 textures, caught a part-loaded frame and hit the known `ped_sole` flake). Delta: within run-to-run noise
  (this branch 257-275 vs 261-263 calls, 635-708k vs 631-656k triangles; +0 textures). Prop draw calls are unchanged by construction (same InstancedMeshes, same counts);
  the whole-frame totals swing ~30 calls run to run with traffic and crowd.
- Files: src/world/looseprops.js (new), src/world/props.js (slot index, place/flush, light branch in knockCheck,
  carriageway check on the heavy shove), src/main.js (pushProps hook after the physics step, props.flush per frame,
  test-key install).
- Gaps: no prop-to-prop collisions (a kicked can passes through a bench); a can rolls in its sliding direction rather
  than along its own axis; peds don't avoid a fallen can (it has no collider, they walk through it); news boxes and
  cones only exist where the placement rules put them (cones are in the kit but none are placed on streets);
  bike racks, benches and parked bikes stay solid on foot (micromobility.js owns the parked machines).
## Kerb on the carriageway edge, asphalt round the bends
The sidewalk, kerb and corners now sit exactly outside the one carriageway the rest of the game uses (RoadNet half-width,
measured by `rowClearance`: the union of round-capped street segments), with no allowance.
- **Cause.** (1) Slab quads were 4 m chords between centreline samples, each side offset by `e.half`; on the outside of a
  bend the chord cut inside the round edge, and slab / ramp / end-face / corner pieces were kept as long as they reached
  no more than 0.3 m onto a lane (`quadOnRoad` and `cellClear` at -0.3, tools/check at -0.3 / -0.35). (2) The visible
  "hex under cars at bends": the city mesh's roads are one straight strip per segment, so on the outside of every bend
  the strips part and a wedge of hex-paved terrain at road level reaches from the kerb into the lane (up to ~2 m deep on
  South Park, `tools/shots/before-southpark.png`). Anthony St itself barely bends (0.3° and 1.6°): its slab measured clean
  even before (0 samples on a lane), so the curved blocks shot are South Park and The Embarcadero.
- **Fix (src/world/corners.js, streetmesh.js).** `sideStations` places the kerb stations on the edge itself: plain
  stations along a segment, a fan of stations round the outside of a bend on the circumscribed polygon (chords touch the
  arc, never cut it), one mitre station on the inside. `polyClearance` is an exact segment-to-polygon RoW distance; every
  slab, ramp and corner cell must be >= -5 mm (float slack), and a piece that runs onto another street's lanes is trimmed
  to its clear parts (halving down to 0.25 m) instead of dropped whole or kept with 0.3 m. A trimmed run ends in a kerb
  face. Corner kerb curves (beziers that dipped up to 0.3 m into junction end caps) are pushed out onto the carriageway
  edge. The white edge line is drawn on the same stations, parallel to the kerb round bends. `roadJoinFans` /
  `fillRoadJoins` append 2,253 fan triangles to the city's own roads mesh (same mesh, material and draw call; no second
  ground mesh, no new texture) to close the wedges; the terrain collider under them is unchanged.
- **Measured (offline, game's own RoadNet + build code; 8 x 8 samples per piece, tolerance 5 mm):**
  | | before (b4e8536) | after |
  |---|---|---|
  | sidewalk-slab samples on a carriageway | 2,872 of 2.0 M (2,706 on the kerb line), worst -0.295 m | 0 of 2.28 M |
  | corner-slab samples on a carriageway | 6,870 of 442 k, worst -0.298 m | 0 of 467 k |
  | slab kept / trimmed off lanes | 339,202 m² (quads dropped whole) | 341,074 m² kept, 23,798 m² of lane-overlapping slab trimmed |
  | corner slab | 1,123 pieces, 15,740 m² | 1,124 pieces, 16,267 m² |
  | carriageway not covered by asphalt (hex at road level) | 4,115 m² | 3,089 m² (rest: round end caps at dead ends / map edge) |
  | lane poses (2 m apart, 68,924) with hex at road level under the car | 1,002 | 210 |
  | lane poses with raised slab under the car's carriageway footprint | 5 (Market St, Grote Pl, a corner) | 0 |
- **tools/check** now rebuilds the sidewalk with the game's `sidewalkPieces` and samples every slab (8 x 4), kerb line
  (16 per piece), ramp, end face, corner cell (6 x 6) and corner ramp at 5 mm tolerance (3.1 M samples), fails if less than
  335,000 m² of slab is kept, and fails if any lane pose has slab under the car footprint's carriageway ground.
- **Screens:** `tools/shots/before-southpark.png` / `after2-southpark.png` (test key \ three times: hex wedges in the lane and a
  kinked kerb before; continuous asphalt, kerb and edge line on the curve after), `after-anthony.png`,
  `after-embarcadero.png`. Test key **\** (backslash; test mode, positions only) cycles kerb views: Anthony St x2, South Park x2, The
  Embarcadero curve — the parked car at rest in the kerbside lane before the bend, the founder on the pavement 9 m on.
- **Budget (spawn view, key 0):** sidewalk + edge-line triangles within 150 m of spawn 6,474 → 7,036 (+562, upper bound
  counting every kept ramp) plus 24 fan triangles; whole map 240.6 k → 270.2 k sidewalk triangles + 2,253 fan triangles;
  +0 draw calls (same 250 m tile meshes, roads mesh unchanged in count), +0 textures. Whole-frame self-test totals swing
  with traffic: before 256 / 266 / 282 calls, 630-728 k triangles, 53-56 textures; after 258 / 265 / 266 / 272 calls,
  664-695 k triangles, 56 textures. Build time: sidewalk pieces ~0.7-1.1 s in node vs ~1.5-1.8 s for the old sampled tests.
- Self-test: no failures in 4 runs (3 after a 9 s settle, 1 after 4 s); 2 other 4 s-settle runs (loaded machine) showed the known
  `ped_sole` flake (a loitering pedestrian at spawn mid-recycle, -25 m), 0 of 3 on b4e8536. Pedestrian NavMesh not
  regenerated: it is made from RoadNet clearance and footprints, not from the slab mesh, and tools/check's re-judge passes.
- Gaps: degree-2 nodes still leave a 2 m gap in the slab (each street's slab stops 1 m short of the node and closes
  with a kerb face, unchanged); the remaining bare carriageway is RoadNet's round end caps beyond the city mesh's square road
  ends; where fitToBuildings narrowed a street, the city mesh's wider asphalt runs under the slab (hidden, as before).
## Riding polish: spinning wheels and pedals, hands on the bars, redocking, Shift on wheels
- **Wheels and pedals turn** (src/world/micromobility.js). The bake now reads each rideable's wheel centres and radii,
  its crank (bottom bracket, arm length, pedal offset) and its handlebar grips off the GLB parts, and also builds a
  body-only variant of the model without those spin parts. The parked fleet stays one static BatchedMesh. When a
  machine is ridden, its instance switches to the body-only variant, and a small ride rig follows it. The rig is
  one InstancedMesh of two spoked wheels (tyre ring, hub, three radial spokes), plus on the bike one InstancedMesh of
  two crank arms and two pedals that stay level. Wheels turn by distance / radius every frame, and the crank turns
  geared down 2.4:1. The rig is created on the first mount and hidden on hop-off, so the spawn view does not draw it.
  Measured (rig phase vs rolled distance, same ride): bike 13.6 vs 12.4 turns, e-scooter 125.1 vs 112.8, kick 49.2
  vs 47.6. The drawn turns run a few % ahead because the rig integrates frame time and rolling is physics distance.
- **Hands on the bars** (src/systems/ride.js `poseArms`). After the mixer writes the pose each frame, the three spine
  bones pitch the rider forward (bike 0.6 rad, e-scooter 0.32, kick 0.8). Then two-bone IK puts each wrist on its
  captured grip, with elbows out and down. Each bone takes the smallest turn from its animated direction, so the arms
  keep their natural twist, and the pose blends in over 0.25 s. Segment lengths are measured in world metres (the
  skeleton sits under a scaled root). The bike rider's seat offset drops from 0.47 to 0.15 m: the seated clip put the
  pelvis near 1.3 m against a 0.95 m saddle, which left the bars 0.79 m below the shoulders. Measured worst
  wrist-to-grip after the first second of riding: bike 0.0 cm, e-scooter 0.6 cm (3.1 cm in a Shift sprint and
  turn), kick scooter 5.7 cm in a turn (its bars are only 0.99 m high; it was 16-20 cm upright). On the kick
  scooter the rider also stands 10 cm further forward. Before this, the scooter arms hung at the sides.
- **Redock** (micromobility.js `nearestDock`/`redock`, ride.js `tryDock`, player.js F verb). Docks now know whether
  a bike is in them. Taking a docked share bike frees its dock, and a car knocking one out frees it too. Riding a
  bike to within 2.6 m of an empty dock changes the prompt to "F Return the bike to the dock". F puts the bike in
  the jaw, posed the way the stations place them (30 deg off the wall, front axle in the jaw). The bike rejoins the
  share fleet, the founder steps off to whichever side has room, and a "DOCKED $x billed to the burn rate" toast
  shows. Scooters are dockless, so their prompt stays "Hop off". Proof (test key B while riding places the rider 3.2 m
  out from the nearest empty dock; then W 1.5 s, F): `REDOCK bike into the dock at -34.4,-185.4; station 5 docks,
  5 filled` (`DOCKAPPROACH ... 4 filled` before). Screens: prompt, then DOCKED with the bike in the fifth jaw and
  "F Ride the bike".
- **Shift on wheels.** Bike / scooter (ride.js): Shift raises the carriageway cap (bike 8.5 -> 11, e-scooter
  7.2 -> 9.5, kick 4.8 -> 6.5 m/s) and modestly raises the sidewalk walking-pace cap (bike 3.2 -> 3.7, scooters
  3.0 -> 3.5). Street rules, acceleration and crash thresholds are unchanged, and there is no stamina. Car
  (vehicle.js, config.js `boostForce` 1.45 / `boostTop` 1.3): PlayerControl sets `ctrl.boost` from Shift like the
  on-foot sprint, and the vehicle AI never sets it. While it is held the engine force is x1.45 and the top speed x1.3.
  This is physics only; no new HUD. On-foot Shift sprint is untouched.
  Measured, same machine and same spot (key B / Shift+B kerbside lane on 2nd St; key M for the car):
  | | W only | W + Shift |
  |---|---|---|
  | e-scooter top speed | 7.2 m/s (32.0 m in 6.6 s) | 9.5 m/s (88.6 m in 12.1 s) |
  | kick scooter top speed | 4.8 m/s | 6.5 m/s |
  | SUV 0-15 m/s | 3.40 s | 2.07 s |
  | SUV 0-20 m/s | not reached (top 19.8 m/s at 8.8 s) | 3.05 s (top 26.4 m/s) |
- **Bug fixed on the way: rides that never started.** From a standstill, the first throttle steps ask the character
  controller for under a millimetre. Rapier returns that as no movement against the ground, and the head-on rule
  then cut the speed to what was made (0), every step. Measured: throttle held 4.4 s, 0.0 m ridden, the only
  contact the road (group 1). The head-on cut now applies only above 0.3 m/s. Whether a ride got going had depended
  on the first step, so earlier proof runs sometimes worked and sometimes did not.
- **Budget (spawn view, self-test key 0 after a 20 s settle, 3 runs each, interleaved on one machine):**
  this branch 287 / 282 / 276 draw calls, 742.9k / 709.5k / 702.5k triangles, 56 asset textures;
  b4e8536 271 / 274 / 280 calls, 711.0k / 692.9k / 737.7k triangles, 56 asset textures. That is within the
  run-to-run traffic and crowd swing. The fleet's own A/B (`MICROCOST`) is unchanged: 1 call, and it was bimodal
  (~14.6k or ~29.6k triangles) on both builds. The rig draws nothing at spawn. While riding: +1 draw and 408 rig
  triangles on a scooter, +2 draws and 456 on the bike, and the ridden instance drops to its body-only variant (bike
  1764 -> 1128, e-scooter 1083 -> 699, kick 764 -> 380), a net drop in triangles. No new textures; vertex colours,
  toon material.
- Self-test: 6 runs (3 per build), one `SELFTEST FAIL ped_sole` on this branch (run 2, 0.225 m at a pedestrian; the
  known pre-existing flake); the others PASS. One more on the final build (after the last stance and spoke tweaks):
  PASS, 279 calls, 722k triangles, 56 asset textures. `node tools/check` ok.
- Test keys (positions/state only): B while riding = dock approach (3.2 m out from the nearest empty dock, facing
  it); Shift+B = like B but stages the nearest kick scooter. Test-mode proof lines: `RIDE end` (top speed, Shift
  seconds, wheel turns drawn vs rolled, worst wrist-to-grip), `REDOCK`, `DOCKAPPROACH`, `DRIVE end` (0-15 / 0-20 m/s,
  boost seconds); MICRO has each rig's captured geometry and triangle counts.
- Files: src/world/micromobility.js, src/systems/ride.js, src/systems/player.js, src/entities/founder.js (moveBy
  reports contact groups), src/entities/vehicle.js (3 lines), src/core/config.js, src/systems/testkeys.js, src/main.js
  (test-mode proof lines only).
- Gaps: the feet don't follow the pedals (the seated clip's feet sit near the pedal circle, not on it). A private bike
  docked keeps its own colour. Under heavy load the drive cam can swing behind a wall in a tight sidewalk turn (seen
  in a burst; the camera's own behaviour). The fleet's per-instance culling sometimes draws ~2x the triangles
  (MICROCOST 14.6k vs 29.6k for the same 30 machines, on b4e8536 too). It depends on bake order and was not
  investigated here.
## Ambulance: a van with markings, not a gemstone of coloured facets
- **Why it looked like that:** the pack has one ambulance (objaverse `ambulance-van-f3daf79e`; the catalog lists no
  other). Its texture is a photo of a real van unfolded over a box of ~1,000 big triangles, and the bake gave every
  face the one texel colour covering most of it: the photo's shading became a different grey per facet, the red
  stripe a staircase of red/white faces, and fold-line texels black wedges along the roof and nose.
- **Livery bake (src/entities/livery.js, new, pure; `livery: true` on the ambulance in CAR_MODELS):** the texture is
  read once at load as five regions: white body, red markings, grey glass, black trim, blue lamp (texel classes by
  colour, a 7x7 majority filter, islands under a size merged into their surroundings, glass closed over the bars of
  the rear blind; red is never filtered, so the cross keeps its arms and the "03" stays). Each region takes one colour
  (its mean, from texels that were that class before filtering). Body triangles are cut only where two regions meet,
  along the zero line of the difference of their distance fields, so stripe and window edges come out straight;
  errors are judged in square metres (a triangle stays whole when what it hides is < 16 cm2, a straight cut is kept
  when it misplaces < 25 cm2, else it is halved, down to 15 cm, or 5 cm for the red/blue markings). Grey below 45 %
  of the body height is body, not glass (the photo's shaded sills). Glass leaves take aKind 2 like every other car's
  windows; lights keep the existing head/tail detection. Same carMaterial, vertex colours + aKind, the texture is
  discarded after the bake as before.
- **Triangles per ambulance** (test key ] `CARTRIS` log): body 2,076 -> 3,383 (+1,307); whole car 6,412 -> 7,719
  (the 4 wheels, 4 x 1,084, unchanged). The fleet for reference: suv 3,774, taxi 3,758, van 7,851, vintage 7,196,
  mini 11,586, compact 13,640. An earlier version (majority leaves, 4.5 cm cells) cost 17,892 body triangles and a
  fractional-error cut 6,887; both were dropped.
- **Render cost, same frame A/B** (temporary self-test hook, reverted: the spawn frame drawn with the livery body
  and again with the old body swapped in): +2,614 triangles per ambulance on screen (body in the main and shadow
  passes), 0 draw calls, 0 textures. Runs: 1 ambulance +2,614, 3 ambulances +7,842, none in view +0.
- **Spawn view (cold load, self-test key 0, 3 runs each, values via a temporary console.error, reverted):**
  b4e8536: draws 269 / 279 / 278, triangles 682k / 677k / 688k, asset textures 56 / 56 / 56 (one `tyre_gap` FAIL);
  this branch: draws 278 / 275 / 278, triangles 726k / 704k / 714k, asset textures 53 / 56 / 56, no FAIL. No
  ambulance was on screen in those 3 runs, so the delta there is 0; traffic and crowd move the totals by 30-90k run
  to run. Earlier runs of this branch with no ambulance on screen hit 755k and 769k (`budget_triangles` FAIL):
  the spawn view already crosses 750k on its own sometimes, before any livery cost.
- **Close-ups (test key ], ?test=1):** one of each kind parked nose to tail through the 2nd/Folsom junction, the
  ambulance in the middle, a fixed render-only camera in Folsom St at eye height; each press: 15 m and 25 m
  broadside, 15 m (35 deg) and 25 m (15 deg) toward the front, 15 m rear quarter, 8 m. Before: grey facet patchwork,
  stepped stripe, black wedges on the roof edge and nose. After: flat white panels with soft toon shading, one
  straight red stripe, readable red cross, dark windows, black bumper/grille; at 25 m the same reads as a white van
  with a red band and a cross. Traffic still crosses the junction and shunts the row between presses (each press
  puts the row back in its slots); the 25 m three-quarter view came out wrong in the last capture (the ambulance
  seen nose-on from ~40 m), so the 25 m proof is the broadside.
- Checks: build ok; `node tools/check` ok (75 asset refs); self-test 3/3 no FAIL on the final build (the `ped_sole`
  flake did not show; `tyre_gap` showed once on b4e8536).
- Files: src/entities/livery.js (new), src/entities/vehicle.js (soup keeps UVs for a livery model, liveryGeo after
  buildGeo, `livery` flag in CAR_MODELS; nothing in fixedUpdate or Vehicle.create), src/systems/testkeys.js (key ]),
  src/main.js (one line: the key-V test camera).
- Gaps: at 8 m the stripe's lower edge and the windscreen's top edge wobble a little (the photo's own edges, majority
  filtered), and the nose under the grille is a ragged black; the cross is the texture's size (~25 cm), small at
  25 m; the black lettering/rail under the stripe and the door-mirror smudge are dropped. The cab (`taxi-sedan`,
  also a photo livery) still bakes per face; `livery: true` would need its yellow classed (thresholds are tuned for
  white/red/glass). The ambulance wheels are 1,084 triangles each (96 irregular spokes): an angular decimation was
  tried and saved almost nothing, so it was dropped.
## The street crowd walks the Yuka pedestrian NavMesh
- **Rollout:** every street walker now wanders the NavMesh (src/world/pednav.js): one path after another to a
  sidewalk point 20-80 m away (FootGraph sidewalk spots bucketed in 20 m cells, mostly ahead of them, inside the
  crowd ring, snapped onto the mesh), the next path planned while they are within 6 m of the end of the current
  one, so they walk straight on into it. Crossings are the only carriageway on the mesh, so streets are crossed
  there. The FootGraph is what they walk until the mesh has loaded (~1.5 s after start) and the fallback: someone
  joins the mesh where they stand on it (or within 1 m); a walk that fails (12 s without progress, or three failed
  searches at a path's end) hands them to the FootGraph for 4 s. Loiterers and mission characters are unchanged.
- **Walking a path:** they aim 1.5 m ahead along the path (as FootGraph walkers aim 1.2 m along their line), not
  at the next corner, so sidesteps work and anyone pushed off the path walks back onto it rather than cutting the
  corner. Funnel corners are moved 0.6 m out of their turn where the legs stay on the mesh (they brushed every wall
  and kerb corner). A step that would take a walker off the mesh slides along its border or is dropped (shoves,
  dodges and hits still move them anywhere). Street furniture, parked bikes and cars (not in the mesh): rays 2 m
  ahead at 0.2 and 0.45 m at the centre and both shoulders every 0.15 s, and a sidestep to the clearer side, only
  onto the mesh. No progress for 2 s: wider sidesteps (0.8, 1.4, 2.0 m); for 4 s, or bumped twice by the founder on
  one path: they turn back on a new path planned the other way.
- **Crowd behaviours kept:** sidestep to pass, bump / pause / gesture, near-miss dodge, car launch and recovery
  (a new path from wherever they land), recycling + reskin (the walk-graph spot snapped onto the mesh). The first
  recycle pass now waits 0.4 s: on frame 1 the centre is still the world origin, so people were recycled into a
  ring round (0, 0) and a self-test landing before the next frame measured their fresh bodies (ped_sole -8.4 m).
- **Search cost:** findPedPath runs Yuka's A* + funnel over typed arrays and the half-edge twins, capped at 4,000
  regions for crowd searches (Node, 1,643 random 25-80 m queries on the 86,839-region mesh: Yuka median 0.10 ms /
  worst 71.6 ms; capped median 0.01 ms / worst 1.9 ms, no existing path cut off). One search a frame at most, most
  urgent first; each person >= 1 s between searches.
- **Telemetry (test mode):** key `;` prints a `PEDNAV` line (walkers on mesh paths, planner counts and ms, crowd step
  ms, planned-path audit every 0.5 m, walk-trace audit every 0.5 s, no-progress counts) and draws every current
  crowd path as lime lines; key `'` sets the storefront loiterers walking (state only) so all 28 people are walkers.
- **Measured** (scripted play, test mode: T, then 60 s standing at spawn, W 10 s + 50 s, A 3 s + W 8 s + 50 s, a
  PEDNAV line per minute; 28 walkers). FootGraph baseline = this build with the rollout switched off
  (`MESH_CROWD = false`), same script:

  | per 3 minutes, 28 walkers | FootGraph | NavMesh crowd |
  |---|---|---|
  | walker-samples on a mesh path | 0 % | 99-100 % (90-96 % in the first 12 s while people join) |
  | trace samples (every 0.5 s) inside a building | 0 / 9,812 | 0 / 9,674 |
  | trace samples on a carriageway outside the crossing corridors | 126 / 9,812 (1.3 %) | 1 / 9,674 (0.01 %; rc -0.38) |
  | planned paths sampled every 0.5 m: off mesh / building / carriageway | - | 0 / 0 / 0 of 12,718 (105 paths, 6.2 km) |
  | no-progress samples (< 0.75 m in 3 s while walking) | 211 / 9,445 (2.2 %) | 99 / 9,028 (1.1 %) |
  | stuck >= 5 s episodes | 1 | 1 |
  | 12 s give-ups to the FootGraph | - | 0 |
  | crowd fixed step, mean (all 28 controllers) | 2.6-2.8 ms | 2.3-2.9 ms |

  Planner: ~35 searches a minute for 28 people (0.6/s), median 0.3 ms, p95 <= 0.9 ms, worst 2.5 ms; planner work
  per frame worst 3.2 ms (includes the test-mode audit). Spot grid 4-9 ms, once, during loading. Frame rate in these runs
  swung between 15 and 60 fps median for both builds alike (the machine was shared with other builds); the crowd
  step and planner timings above are the like-for-like comparison. Key `.` proof still works: 66-92 m paths, 0
  samples off the mesh or in a building, carriageway only at crossings. Earlier runs before the last two fixes put
  walkers in the road for 20-80 samples a minute (bump stumbles over the border, sliding round kerbside furniture),
  which is what the border clamp and the bump rule fixed.
- **Budget (spawn view, self-test key 0 after a 20 s settle, 7 runs each, vs b4e8536 built from source):** builds of
  this work 263-292 draw calls (mean 275), 658-750k triangles (mean 704k), 56 asset textures; b4e8536 259-290 (mean
  277), 669-740k (mean 715k), 54-56. **Delta: none beyond run-to-run noise (-2 calls, -11k triangles, +0
  textures)**; nothing is drawn by this change (the G lines are test-only). One branch run hit 750,164 triangles
  (budget 750k) with 10+ people and heavy traffic in view; base peaked at 740k, so the spawn view sits at the
  triangle cap in both. Self-test via tools/screenshot: 9 clean runs of the last 9 after the recycle fix.
- Files: src/world/pednav.js (bounded A*, snapToPedMesh, relaxPath, pedRegionNear), src/systems/peds.js (crowd
  planner, path following, border clamp, furniture probe, audit), src/systems/testkeys.js (G, T),
  src/systems/telemetry.js (follows the key-N walker; mesh walkers on a crossing are not "standing in the road").
- Gaps: people spawned at load start on FootGraph spots and join the mesh where they stand (the mesh loads 1.5 s
  later); recycled people are placed on it. Narrow sidewalks with a food cart and a locked bike (e.g. -68, -51)
  still hold a walker for 5 s before they turn back. The mesh doesn't know street furniture, so paths run through
  it and walkers step round it (rays, sidesteps), not plan round it. Walkers knocked into the road walk back by
  the FootGraph; a car-dodge sidestep can still leave someone a metre off the mesh until they walk back onto it.
  Crossing timing is unchanged: walkers cross without waiting for a gap in traffic (near-miss dodges as before).
## Traffic holds still at junctions and in queues (no more rolling back into the queue)
- **The lead, checked:** yes, "hold still" and "go reverse" were one control. In `Vehicle.fixedUpdate`, brake input
  below 1 m/s became reverse engine force (that is how the player and a stuck pursuer back up), and traffic's
  `drive()` presses the brake to stop. Measured, though, that path fired only on the one physics step where a braking
  car crossed 1 m/s (1-6 sampled frames per 90 s idle, `revEnginePush`), and once stopped the car sat on a weak
  12-unit coast brake. Most of the backward motion had a second cause: the HOLD audit logs who touched every car
  that rolled backward, and each roll of more than 10 cm into a queue was a nose-to-nose contact at a junction
  mouth (2nd/Mission, Anthony/Mission, 2nd near Minna). A car turning out of the box at ~5 m/s, `blockBy` 'none',
  swung wide into the street it was entering and hit the car waiting at the stop line there (contact ~4 m centre
  to centre, about 130 deg apart), shoving it 0.2-2.9 m back into the car behind.
- **Fix:**
  1. `ctrl.hold` (vehicle.js, brake logic only): lane-AI cars set it every step. With hold set, the brake is a brake
     at any speed and never falls back to reverse. It is consumed every step, so a car the player or a pursuer takes
     over drives (and reverses) normally from the next step. Player reverse and the pursuer's reverse-unstick
     (heat.js, unchanged) don't set it. Brake lights stay lit while a car is held.
  2. Settle and stay put (traffic.js `drive`): once the target speed is under 0.4 m/s and the car is below 1.5 m/s,
     it holds: a gentle 0.12 brake while still rolling, then a firm 0.3 holding brake at rest (3.5x the old coast
     brake, so the car resists a nudge). Hysteresis: it pulls away only when the target passes 1 m/s (the gap ahead
     has opened ~1.4 m), so a queue inches up in steps instead of twitching. Throttle ramps in at 1.5/s from rest.
  3. Stop line 3.5 m short of the junction box edge (was 1 m), which takes the waiting car's nose out of the
     turning car's swing.
  Courier and poaching vans use the same `drive()`, so they get the same hold.
- **Measured (idle at spawn, `?test=1`, key 9 for 90 s, HOLD line; 9 runs on b4e8536, 6 on this branch; means):**
  | | b4e8536 | hold only (2.) | this branch (1.-3.) |
  |---|---|---|---|
  | brake-as-reverse frames / run | 2.2 (0-6) | 0 | **0** |
  | backward rolls > 5 cm / run | 1.7 | 2.2 | **0** (all 6 runs) |
  | backward rolls > 30 cm / run | 1.0 | 1.5 | **0** |
  | longest backward roll | 1.12 m (2.85 m in a burst run) | 1.16 m | **0.01 m** |
  | total backward travel, all cars / run | 0.86 m | 1.48 m | **0.04 m** |
  | car-car contacts > 2 m/s (AUDIT crashes) / run | 2.2 | 2.3 | **0.7** |
  | stall5 / stall15 mean | 4.8 / 2.43 | 5.05 / 2.33 | **1.33 / 0.23** |
  | stall15 worst moment | 14 | 11 | **4** |
  | in-view queue stops: P90 / max | 8.4 s / 15.6 s | 10.0 s / 19.0 s | **4.1 s / 9.0 s** |
  Traffic count unchanged (21.9 cars on average in every set). Run-to-run spread is large (baseline stall15 per run
  0.1-7.3), so these are means. The `why` column (stalled > 15 s) drops from hundreds of junction ('j') and mutual
  ('m') samples in the bad baseline runs to tram ('t', cars waiting behind the cable car) and a few queue ('q') samples.
- **Tried and dropped:** a bumper check (stop for any stationary car whose nose, centre or tail sits < 1.5 m off our
  heading within 8 m plus braking distance). It cut contacts to 0.3/run but made nose-to-nose pairs wait for each
  other (stall15 4.0, queue max 28 s), the opposite of what was asked. Also dropped: making the right-of-way
  early pass speed-aware. Over 3 runs it showed no benefit and more mutual ('m') waits.
- **Telemetry (logging only):** key 9 now also prints a `HOLD {...}` line first: brake-as-reverse frames, backward
  travel along each car's own heading (episodes, longest, total), reverse samples by `blockBy`, the first 12 rolls
  over 10 cm with who touched the car (role, position, facing, speed, `blockBy`), in-view queue-stop durations,
  bumper gaps in queues, and stall5/stall15 means over the recording.
- **Unaffected:** player car (no `hold`: S still reverses), pursuers (heat.js untouched; its reverse-unstick sets
  brake without hold), parked car (no AI). Poaching van, same seed on both builds: key O, the van is 244 m from
  the signing at 37 s on this branch and 239 m on b4e8536; key I, the box-in fills and resolves at t = 13 s on both.
  The courier van runs the same `drive()` (not separately replayed).
- **Budget (spawn view, self-test key 0 after a 20 s settle, 9 runs each, no rendering change):** b4e8536 draw
  268-284, triangles 681-785 k (mean 712 k, 1 FAIL at 785 k), 53-56 asset textures; this branch draw 266-291,
  triangles 664-806 k (mean 725 k, 2 FAILs at 753 k / 806 k), 56 asset textures. Delta: about +0 draw calls and +13 k mean
  triangles, inside the run-to-run swing of which cars and people are in frame. b4e8536 fails the triangle budget
  the same way, so the 750 k line is already marginal at spawn. No other self-test failures in 9 branch runs (no
  `ped_sole` flake seen this time).
- Screens (local, gitignored): tools/shots/junction_near.png and tools/shots/jqueue.png (10 frames, 0.8 s apart, 2nd/Mission from the
  2nd St sidewalk). The waiting car holds at the line while cross traffic passes, then pulls away; nothing rolls back.
- Files: src/entities/vehicle.js (hold flag in the brake branch, brake light), src/systems/traffic.js (hold/creep,
  stop line), src/systems/telemetry.js (HOLD audit).

## Triangle budget: far crowd bodies, far wheels, nothing drawn behind the camera
- **Wheels** (src/entities/vehicle.js syncWheels): the per-model instanced wheel pools were frustumCulled = false,
  so every wheel in the city was drawn. Cars whose body sphere is outside the camera frustum now add no wheels, and
  wheels more than 40 m from the camera go to one shared far pool: a 96-triangle 12-sided dark tyre round a rim
  disc of alternating light/dark sectors (spokes), fitted to each model's wheel box. Near wheels (the rubber/rim
  split model) and the car you drive are unchanged.
- **Crowd bodies** (src/core/decimate.js, Avatar.create crowd, Peds.render): past 22 m from the camera (2 m
  hysteresis) a crowd person's body and head use a decimated copy made once per body type: vertex clustering in
  which every output vertex copies a real one (position + skin weights from the cluster's representative, so it
  moves as one under any pose; UV/normal per UV chart so seams stay sharp; open-edge vertices locked so head and
  body still meet). Bodies 3.7-5.2k -> 1.5-2.1k, heads 2.7-3.8k -> 1.1-1.5k triangles; same textures and
  materials; hair cards untouched. Crowd skinned meshes also get a padded (x1.6) bind-pose culling sphere instead
  of frustumCulled = false.
- **Measured** (cold load, test mode, 8 s settle + click + 3 s + 6 s more, fully streamed at 59.9 fps, then key 0;
  current main incl. the traffic-hold merge, applied on top for measurement): main 8 runs 755k / 783k / 821k
  triangles (min / median / max), 287-311 draw calls; this branch 16 runs 589k / 629k / 660k, 273-288 draw calls,
  textures 56 both. Hide-and-rerender probe: instanced wheels 46-57k -> 9k, crowd body + head 166-186k -> ~108k.
  Same-frame A/B (bodies forced far vs near): no difference at 14-22 m.
- **Tried and dropped:** a far car body from the same decimator: at 25 m the ambulance livery stripe went jagged and
  windows showed slivers.

## Storefronts stand on the paving in front of the wall
- **Cause:** the facade shader drew the shopfront band (door, kick plate, glass, fascia) at a height above
  buildings.json `base_m`, and props.js hung awnings at base + 3.35 m and wall signs at base + 4.6 / 3.6 m. `base_m` is
  one number per building; on any slope the paving in front of a wall is higher (median 0.53 m, worst 15 m on the Bush
  St hill), so shopfronts sank into the sidewalk and awnings hung at knee height or under the paving.
- **Fix (no new height system — the ground ray):** facades.js samples the ground ray (terrain, road or raised
  sidewalk slab, as curb props use) 0.4 m in front of each wall every metre and reduces it to straight runs
  (Douglas-Peucker, 8 cm). Each run is one wall quad carrying its street level over `base_m` and slope per vertex
  (`aInfo.zw`) and its u span (`aRun`); the shader measures the band from there. Each 3.2 m bay stands on the paving
  at the uphill edge of its door opening, so a sloping street steps bay by bay, a darker plinth filling the downhill
  end. Walls reach 1 m below the lowest paving in front (and >= 4 m below `base_m`, as before). Footprints gain
  `shopFloor(i, t)`; props.js hangs awnings and wall signs from the highest bay floor under their width and keeps
  2.3 m over the paving under their lowest edge (the awning valance 1.15 m out, blade discs; ray with building
  colliders skipped); a wall whose top is below the street gets none. main.js builds the facades after the first
  physics step (rays see nothing before it, so the sidewalks were never built against buildings) and steps again.
- **Measured** (test key Comma, FRONT lines: every street-facing wall every 2 m, 25,497 samples; main -> branch):
  shopfront floor within 5 cm of the paving 5.2 % -> 85.1 %; buried > 10 cm 89.7 % -> 0.2 %, > 30 cm 69.8 % -> 0 %,
  > 1 m 29.9 % -> 0 %; median -0.53 -> 0.00 m; worst -15.19 -> -0.51 m. Door-width samples (12,711): threshold
  buried > 5 cm 11,987 -> 104 (worst -0.28 m, where a bay straddles two runs); step up > 30 cm 2 -> 50 (worst
  0.83 m, 40 % grades); glass below the paving 6,651 -> 2. Awnings under 2.3 m 2,507 / 5,622 -> 0 / 5,543 (min
  -11.73 -> 2.31 m; 79 dropped on buried walls); wall signs under 2.3 m 1,470 -> 2 at 2.30 m.
- **Frontages** (test key Slash steps through them; before / after shots in the scratchpad): Bush St hill (whole
  frontage 14 m under the paving -> stepped shops with awnings and signs), Stockton St 40 % grade (stepped), 2nd St
  by Folsom (awnings at knee height -> above head, glass from the paving), Natoma and Tehama corners (glass cut by
  the slab -> meets it). Spawn view: unchanged to the eye (flat block).
- **Budget** (spawn, key 0, 3 fully streamed runs each): main 272-280 draws, 614-645 k triangles; branch 276-290
  draws, 599-653 k triangles; 56 textures both; PASS. Facade quads 17,104 -> 24,844 city-wide (<= +15.5 k
  triangles in all tiles, a few hundred in any view); same draw calls and materials.
- Files: src/world/facades.js, src/world/props.js, src/main.js, src/world/city.js, src/core/physics.js (groundY
  `skip`), src/world/frontage.js (audit + views, test mode only).
- Gaps: a 1-2 m terrain cliff in front of a wall (De Boom St, 2.8 m in 1 m) leaves a tall plinth there; on 30-40 %
  grades a door can stand up to 0.8 m above the paving at its downhill edge; the sidewalk slab itself is levelled
  to the street polyline, not the terrain, so slab and paving behind it can still disagree (not touched here).
## Pedestrians step up and down kerbs cleanly (no flicker, no pressing the face, no riding the corner)
- **Cause** (isolated Rapier harness with the game's kerb geometry and controller settings, then in game): the
  capsule (r 0.3 m) only stands on a 0.15 m kerb once its centre is over the slab — its round foot meets the kerb
  corner 0.26 m short of the face. The old walking-pace step-up lifted it 0.18 m at first contact with its centre
  still over the road; gravity took it back down and snap-to-ground set it on the corner 7 cm lower, from where it
  rode up the rounded edge at a third of walking pace (y up 18 cm, down 7, up again over 0.3 s; the visual feet
  jumped with it). At 60+ deg to the kerb it slid along the face and never got up. Walking along a kerb (the NavMesh
  lets a path run up to ~0.2 m past the kerb line) the centre left the slab and the capsule rode the kerb corner,
  0.15-0.25 m over the road, the visual feet flipping between road and body height.
- **Fix** (src/systems/kerbstep.js, used by Ped.fixedUpdate; same KCC, autostep and settings, no second controller):
  - the one step-up path is now a short state: a kerb seen 0.45 m ahead along the walk (an abrupt 0.05-0.35 m rise,
    > 0.06 m within 0.15 m, which no street grade is) or felt (pressing a near-vertical face while walking into it,
    the walk itself reaching the top) lifts the body to the top + 1.5 cm in one move and holds it there, gravity and
    snap-to-ground off, while the walk carries it over the edge (glancing walks nudged onto the kerb at >= 0.4 m/s);
    it is set down on the slab once the ground under its centre is the top. Walked away from / 1.2 s: gravity
    again. Snap-to-ground off matters: hovering just over the corner the capsule counts as grounded and the snap
    pulled it onto the corner every other step.
  - edge hold: on a slab, a move that would put the centre over a 0.08-0.4 m drop within 20 deg of the kerb line
    slides along the kerb instead; steeper, they step down as before. A walker found riding a kerb corner for
    0.2 s (walking along or into it) steps onto the kerb it rests on.
  - visual feet (render): follow the ground under the centre when grounded, as before, but at <= 1 m/s up and
    1.2 m/s down, so the one-move lift reads as a 0.15 s step. The self-test's ped_sole skips people mid-step.
- **Telemetry** (test mode, a `KERB` line with key `;`): every kerb event per walker (starts when the ground 0.45 m
  ahead is 0.08-0.35 m above/below; ends ok / stuck 4 s / away), time to stand, feet-height turning points (flicker
  = up-down-up, 2 cm hysteresis), drops after standing, steps in the air, time pressed on a face; per-frame visual
  pops > 5 cm; sole error every 0.5 s; share of steps riding a kerb edge. Key `-` (positions + one mesh path): a
  walker 2.5 m out on the nearest crossing walks up the kerb toward the founder, with a 4 s `KERBSTEP` trace.
- **Measured.** Harness (57 approaches: 0.9/1.1/1.4 m/s, 0-80 deg, straight kerb, slab end, NavMesh clamp, step
  down): flicker 46 -> 0, never got up 18 -> 5 (those 5 walk past a slab's end), contact -> standing p90 0.93 ->
  0.70 s, visual feet per frame 0.18 -> 0.02 m; walking along in the gutter 12-34 turning points -> 0-1; riding the
  corner resolved in 0.15-0.47 s. In game, 2 runs x 3 min each, 28 walkers on the NavMesh, standing at spawn:

  | | before (ae29e66 + telemetry) | after |
  |---|---|---|
  | kerb-up events | 229 | 219 |
  | up: flicker (up-down-up) | 197 (86 %) | 3 (1.4 %) |
  | up: stuck 4 s / drop after standing | 5 / 1 | 0 / 0 |
  | up: first sight -> standing, p50 / p90 per minute | 0.40-0.47 / 0.58-1.02 s (max 2.97) | 0.35-0.37 / 0.42-0.48 s (max 0.90) |
  | up: time pressed on a face | 18.5 s | 5.1 s |
  | kerb-down events: flicker / drop | 311: 80 (26 %) / 23 | 364: 25 (6.9 %) / 14 |
  | visual feet pops > 5 cm in one frame | 54.1 per 10k walker-frames | 0.8 per 10k |
  | sole > 3 cm off the ground (grounded walkers, 0.5 s samples) | 1.65 % (186 / 11,250) | 0.38 % (45 / 11,926) |
  | walker-steps riding a kerb edge | 2.93 % | 1.36 % |

  `KERBSTEP` trace (key `-`, 14 cm kerb; distance past the kerb line, body / visual feet over the road): -0.49 m
  0.006 / 0.006, -0.42 0.153 / 0.022, -0.36 0.153 / 0.072, -0.29 0.153 / 0.122, -0.22 0.153 / 0.153, then set
  down at +0.05 m on 0.138 (the slab), no dip. Burst: a walker crossing the road steps up onto the corner slab.
- **Budget** (self-test key 0, fully streamed, 3 runs): 271 / 284 / 278 draw calls, 600k / 656k / 635k triangles,
  56 asset textures — within main's range; nothing new is drawn. Self-test: 2 PASS, 1 `ped_sole` -0.030 m (at the
  ±0.03 limit, a walker on a plain sidewalk); a later 3-run set had one `ped_sole` 0.373 m at (-24.8, -127.9), a
  0.26 m kerb where a walker rides the edge (see gaps).
- Files: src/systems/kerbstep.js (new), src/systems/peds.js, src/systems/selftest.js, src/systems/testkeys.js.

## Police cars: a patrol car in traffic, police sedans among the responders
- **Cause**: the asset pack's police sedan (`vehicles-objaverse/objects/police-sedan-692c68c4`) was never loaded;
  every heat responder was the SUV painted dark (0x2E2A44), so a chase was all purple SUVs.
- **Vehicle kind** `police` (vehicle.js `CAR_MODELS`): the cab's sister model (same Sketchfab rig: one mesh, one
  1024 atlas + normal map, 1,660 triangles), set up like `cab`: `paint: null` (authored black-and-white kept),
  `wheel: 'auto'`. The usual bake reads the atlas into per-face vertex colours (black body, white doors and roof,
  dark glass, red/blue roof bar, painted head/tail lights found by `shadeBody`), drawn by the shared car toon
  material, so the GLB's two textures are never uploaded. No decimation needed: body 1,412 triangles, wheel 94
  (`COPCAR` line). `livery: true` was tried (ambulance path) and rejected: it kept the "POLICE" lettering as a black
  blob on the door. New `wheelsLike: 'cab'`: its wheel matches the cab's (94 triangles each, radius 0.359 vs
  0.354 m, width 0.230 vs 0.226 m), so police and cab share one wheel pool (one wheel draw for both, not two). The
  roof bar is a vertex colour (no glow); responders keep the existing strobing light bar on top of it.
- **Traffic** (traffic.js): a car spawned out of sight (`spawnOne` with `visibleOk` false, `spawnAhead`) is a police
  car 1 time in 10, only while no traffic police car is already in the ring; the start-up `fill`/`fillHero` never
  makes one. Fleet size is unchanged (16): it replaces the kind drawn, nothing is added. It is ordinary traffic:
  `LaneAI`, normal paint pool ignored by its `paint: null` livery, no siren, no pursuit role.
- **Pursuit** (heat.js): `Heat.nextLook()` picks the look at spawn, alternating police sedan / SUV (both 0x2E2A44
  paint; the police livery ignores it). `spawnPursuer` and key 2's `startChase` use it, so key 2 now starts with a
  police sedan 30 m back and the SUV 45 m back. Same `adopt`, same heat, pace, routeLegs/routePath driving.
- **Test key `=`** (?test=1, positions and a test camera only; Shift+= back to the player's camera): during a chase,
  a camera riding 9 m ahead of the nearest police responder looking back (`COPVIEW police responder ...`); otherwise
  presses alternate between a police car parked on 2nd St near Folsom seen from 9 m off its front three-quarter
  (`COPCAR` template line on first use) and a camera behind the traffic patrol car while its lane AI drives
  (`COPVIEW traffic patrol car on <street>, <speed> under lane AI`).
- **Seen**: police patrol car driving on Folsom St under lane AI (`=` twice, after 20 s); key 2 + `=`: the police
  sedan pursuer with the strobing bar and the SUV behind it, "GETTING CAUGHT" gauge filling; `=` close-up of the
  parked car (black body, white doors and roof, roof bar).
- **Idle traffic audit** (key 9, 55 s): crashes 0, wrongSide 0, aiOnPavement 0 (baseline 0/0/0); 46 spawns,
  spawnedInView 0.
- **Budget** (self-test key 0 at 14 s, fully streamed; draws / triangles / asset textures):
  main 284 / 682k / 56, 278 / 632k / 56, 283 / 650k / 56; this branch (a police car in the ring in all six runs)
  284 / 664k / 56, 274 / 653k / 56, 289 / 651k / 56, 276 / 648k / 56, 274 / 667k / 56, 285 / 644k / 56.
  Delta: textures 0 (56 both), draw calls and triangles within main's run-to-run spread (traffic is random). A
  police car costs what any car does (one body draw, ~1.4k triangles); its wheels add no draw where a cab is on screen.
  Self-test: 5 of 6 PASS; one `traffic_side` -0.06 m (a snapshot of one car just left of its lane centre, not repeated
  in the next 3 runs; main's 3 runs had one `ped_sole` fail of the same snapshot kind).
- Files: src/entities/vehicle.js, src/systems/traffic.js, src/systems/heat.js, src/systems/testkeys.js.
## Brake lights on the lamps only; the ambulance's cross, stripe, windscreen and lamps
- **Cab brake slab, cause:** a car with no light material (cab, ambulance, vintage) finds tail lamps painted in its
  texture: a red face on the tail. "Red" was r > 2.2 g, r > 2.2 b in linear, and the cab's orange-yellow paint is
  r 0.6, g 0.19 in linear, so 79 tail faces (0.80 m2: bumper, boot, panel) were aKind 4 and lit as one slab.
  **Fix:** lamp red is g < 0.2 r and b < 0.3 r (r > 0.03; the cab's lamps are dark red, r 0.04-0.16, g ~0): now 12
  faces, 0.069 m2, the two lamp patches. The quaternius `taxi` (robotaxi) has a TailLights material (6 faces,
  0.078 m2) and was already right; it is unchanged, as are suv/van/compact/mini (named light materials, a path the
  colour test never touches). muscle and vintage had no tail lamps before and still have none (gap).
- **Ambulance, what was still wrong** (the livery pass above kept lamp faces whole): its lamps came from the same
  face rules, so the white nose (23 faces, 0.89 m2) was a "headlamp" block and the red stripe ends and the rear
  door's "03" were big pink tail-lamp triangles (the gemstones); the cross was a ~0.35 m lopsided dagger, the stripe
  edge saw-toothed, the windscreen a white photo reflection with a black wiper wedge.
  **Fix (src/entities/livery.js, vehicle.js; same bake, same material, no texture):** a livery model skips the face
  lamp rules. Tail lamps are emitted by the livery cut: red that faces backward (n.z < -0.35) in the last 8 % of
  the length and the outer 30 % of each side, so they are the lamp strips' own outlines and the "03" stays plain
  red. Headlamps: two 0.30 x 0.14 m patches (4 triangles, aKind 3) laid on the nose by raycasting each corner onto
  the body, merged into the body geometry. In the class map, a red island shaped like a plus (filled centre, empty
  corners) is redrawn as an exact plus 1.35x its box, keeping the box's proportions (the panel's uv stretch); the
  stripes (red islands > 1,500 texels) get a 7x7 red/not-red majority. Along markings the cut is finer (straight
  cut kept under 5 cm2 misplaced, slivers under 2 cm2 painted over, were 25 / 16 cm2) and a leaf triangle keeps its
  straight cut instead of taking its majority colour, which is what made the saw teeth. Triangles raked forward and
  up (n.z > 0.55, n.y > 0.2) above the bonnet in the front 35 % are windscreen glass whatever the photo shows.
- **Measured:** ambulance per car (test key ] `CARTRIS`) 7,719 -> 8,607 triangles (body 3,383 -> 4,271: +888, the
  finer marking cut and the 4 headlamp triangles); every other kind unchanged (cab 1,692, taxi 3,758). 0 draw
  calls (lamps are in the body mesh), 0 textures.
- **Spawn view (self-test key 0, cold load, fully streamed, 3 runs, temporary console.error, reverted):** base
  6d5281e: draws 279 / 277 / 277, triangles 640k / 629k / 618k, asset textures 56 / 56 / 56 (one `ped_sole` -0.030
  m flake); this branch: draws 274 / 280 / 290, triangles 611k / 661k / 636k, textures 56 / 56 / 56, no FAIL.
  Nothing new is drawn; the spread is traffic and crowd run to run.
- **Seen (test keys ] and the new `` ` ``, ?test=1; shots in tools/shots/):** ambulance 15 m broadside: one
  straight red band, a square red cross, dark windows (b_amb15 -> a_amb15); 25 m: reads as a white ambulance with
  band and cross (a_amb25); 8 m front three-quarter: windscreen dark glass, headlamp patch, black grille (a_amb8;
  at night a_amb8_night: two lit headlamps, no glowing nose); rear quarter braking: two small lamps at the corners,
  "03" unlit (b_ambrear -> k_ambulance). Cab braking: before the whole tail pink, after only the two lamps
  (b_cab -> k_cab, side by side in cab_taxi_ba.png); robotaxi, suv, van, compact, mini braking: small lamp patches as
  before (k_sheet.png).
- **Test key `` ` `` (Backquote, needs the ] row loaded):** each press puts the row back in its slots and frames the
  next kind (taxi, cab, suv, van, compact, vintage, muscle, mini, ambulance) from its rear quarter, 7 m, 40 deg off
  its tail on the street side, with every row car's brake uniform set to 1 after the cars' own render (state only).
- Checks: `npm run build` ok; `node tools/check` ok (75 asset refs); self-test no FAIL in 4 runs on this branch.
- Files: src/entities/vehicle.js, src/entities/livery.js, src/systems/testkeys.js.
- Gaps: the cab's body is still per-face texture colour (dark facets on its boot and C-pillar), only the lamp
  tagging changed; muscle and vintage have no tail lamps; the ambulance cross is upright but its lower arm reads a
  little long on the near side (the photo's uv stretch on that panel is not uniform); the ] rear-quarter shot is
  behind a street tree.
## Riders roll up and down the kerb (bikes, e-scooters, kick scooters)
- **Cause.** Riding moves the founder's own KCC capsule (r 0.3 m), and it hit the same kerb problem the walkers had:
  the capsule's round foot meets the kerb corner 0.26 m short of the face. Rapier's autostep didn't lift it at riding
  pace, so the step lost most of its forward motion, and the head-on rule in `Ride.step` then cut the speed to what was
  made (a dead stop at the kerb). Above the crash speed (bike 6.5, e-scooter 6.0 m/s) the same rule threw the rider
  off. At a shallow angle (20-30°) the controller slid the capsule along the face for good. The front-wheel ray was
  not the cause: it doesn't probe WALK, so it never sees a kerb face.
- **Fix** (same KCC and settings, no second vehicle physics, no hop):
  - `Ride.step` runs the walkers' step-up, `kerbStepMove` (kerbstep.js), on the rider's capsule. It reacts to an abrupt
    0.05-0.35 m rise seen ahead or a kerb face pressed against. The capsule is lifted to the kerb top in one move and
    held there, with gravity and snap-to-ground off, while the ride carries it over the edge. Once its centre is over
    the slab it is set down. Two changes in kerbstep.js, both no-ops for walkers: the look-ahead grows with the step
    length (`max(0.45, 0.3 + 2 x move)`, so at 8.5 m/s the lift lands before the corner contact), and a new
    `offKerb` option lets a rider rolling off at a shallow angle go down instead of being stepped back up onto the
    corner (walkers keep -0.34).
  - `Founder.moveBy` now reports which collision groups were touched on near-vertical faces, plus a `kerbPress`
    direction for WALK faces. If the only thing pressed is a climbable kerb face, the step is neither a crash nor a
    dead stop; it scrubs 10 % and the kerb step lifts on the next step. Walls, cars, posts and furniture (STATIC / CAR /
    PROP faces) take the old rules unchanged.
  - Rolling up a kerb costs speed: on the lift the speed drops to at most walkBoost + 1 (bike 4.7, scooters 4.5 m/s).
    The existing sidewalk rule then eases it to walking pace within ~0.4 s.
  - `Founder.render` while riding eases the drawn rider and machine height at <= 3 m/s, so the one-step lift reads as
    a bump (largest per-frame visual change 0.11 m at ~30 fps, against a physics step of 0.16-0.21 m).
- **Measured** (test key Alt+B, `src/systems/kerbride.js`). It is a sweep on the 2nd St kerb (0.15 m). Each run puts
  the rider mounted a few metres from the kerb at the run's speed (initial state only), with the corridor checked
  clear of furniture and traffic, and W held through `input.sim`. One `KERBRIDE` line per run. "Clean" means standing
  grounded on the other level (up: slab >= 7 cm above the road beside the rider; down: road >= 7 cm below the slab).
  Same harness and build except for the three fix files:

  | approaches (speeds x angles 90/60/45/30/20°) | before (HEAD 6d5281e) | after |
  |---|---|---|
  | up, bike 2.5 / 5 / 8.5 m/s | 7 of 15 clean, 4 stopped dead, 2 slid along the face 6 s, 2 thrown (8.5 at 90° and 20°) | 15 of 15 |
  | up, e-scooter 2.5 / 5 / 7.2 | 9 of 15, 3 stopped, 2 slid, 1 thrown (7.2 at 90°) | 15 of 15 |
  | up, kick 2.5 / 4.8 | 1 of 9, 4 stopped, 4 slid | 10 of 10 |
  | down (1.5 m/s and the sidewalk cap, 90/45/30/20°), all kinds | 18 of 18 | 22 of 22 |
  | time from start to standing on the slab (up) | - | 0.42-2.25 s (shorter at speed) |
  | speed 0.5-1.0 s after reaching the slab | bike 0.1-5.6, e-scooter 0.1-4.4, kick 3.0 m/s | bike 2.2-3.2, e-scooter 2.4-3.0, kick 2.4-3.0 m/s |

  Approaches that found no clear spot (furniture or traffic) are left out of the counts. That was 9 before and 4
  after; the post runs for scooters were the gap both times.
- **Still stops / throws off:** a parked car in the lane at 8.5 (bike) and 7.2 (e-scooter) m/s throws the rider,
  before and after. At 4 m/s it stops the front wheel (blocked 0.5 s). A shop wall at walking pace stops, before and
  after. A post 1-2 m behind the kerb ridden at head-on at 8.5 m/s: before, the rider was thrown at the kerb itself
  (across -0.21 m). After, the kerb scrubs the speed to 4.7 m/s, under the crash speed, so the front wheel stops at
  the post instead of the rider being thrown.
- **Contact sheet:** `tools/shots/kerbride.png` (test key Ctrl+B: bike at rest in the kerbside lane of 2nd St, 2.6 m
  out, 35° to the kerb; burst 12 x 150 ms with W held). Frames 1-4 show the lane, frame 5 the slab ("sidewalk: walking
  pace"), then riding along the paving until a parking meter stops the front wheel (frames 8-12).
- **Ride proof** (B, F, W 4 s, F): `RIDE end escooter ... ridden 21.4 m in 5.2 s, max 7.2 m/s, front wheel blocked
  0.0 s` (baseline ~19.9 m).
- **Budget** (self-test key 0 after a 14 s settle, 3 runs each, `SELFTEST` vals line temporarily sent to
  console.error): before 279 / 275 / 281 draw calls, 648k / 630k / 653k triangles, 56 asset textures; after 276 / 279 /
  282 calls, 652k / 662k / 646k triangles, 56 asset textures. That is within the run-to-run swing: no new draws,
  geometry or textures (logic only). Self-test: 3 PASS on the final build, plus 6 PASS in the budget runs; no
  `SELFTEST FAIL`. `tools/check` ok.
- Files: src/systems/ride.js, src/entities/founder.js, src/systems/kerbstep.js; test only: src/systems/kerbride.js
  (new), src/systems/testkeys.js (Alt+B sweep, Ctrl+B kerb approach), src/main.js (sweep tick).
- Gaps: kerbs over 0.35 m (none measured on 2nd St; DONE notes 0.26 m kerbs near spawn) still stop the rider, but they
  never throw them, because a WALK face is exempt from the crash rule only when it is climbable. The sweep runs on one
  straight 0.15 m kerb (2nd St). Corner kerbs and the 0.2-0.3 m kerbs near spawn were not swept. Flat-out into a
  kerbside post right behind the kerb now stops rather than throws (see above). Riding along the gutter pressed
  against the kerb at < 20° can still step the rider up onto it through the walkers' edge-riding rule. The rider
  takes the kerb as one lift, with no pitch of the machine.
## One street band: paint, kerbs, joints, medians, furniture and junction throats from RoadNet

Everything that lines a street now takes its XZ layout from the RoadNet carriageway (half-width, lanePose, rowClearance)
and the WALK_W band beyond it, through one new pure module, `src/world/band.js` (`ZONE`, `laneLines`, `acrossStreet`,
`dualInner` / `isInner` / `medianStrips`); Y still comes from `groundY`. `tools/band-audit.mjs` (Node, read-only) measures
each layer against the band: `surface` (asphalt / raised slab / bare hex by zone, from the real sf-city.glb roads mesh),
`corners`, `paint`, `walk`, `dual`. `tools/check` now enforces each rule below.

| module | what it used | disagreement before -> after |
|---|---|---|
| streetmesh.js lane paint | its own 3.3 m lane width and `half / per` | 1,644 dividers; max offset from the lane centres traffic drives 0.35 m; 243 under a car, 222 of them by > 20 cm; car clearance p10 -0.31 m -> **0 off, 0 under a car** (p10 -0.09 m on 243 lane pairs narrower than a 2.1 m car + 0.12 m line, geometry, not paint) |
| streetmesh.js edge line | `inner - 0.41 .. -0.29` | now `ZONE.edgeLine`; no edge line along a dual carriageway's median (1,948 m dropped) |
| corners.js sidewalk ends | every node clipped 1 m short; kerb face across the pavement | 686 degree-2 joints (one street continues as another OSM way): half band hex in them **6,882 -> 863 m2**, slab **341,074 -> 350,079 m2**, joints closed 2,289 / 2,392 |
| corners.js junction crescent | city roads stop at the carriageway edge, corner kerb is a bezier inside it | hex at road level within 1 m of a lane edge at junctions **3,240 -> 507 m2** (band hex at junctions 5,164 -> 1,324); 216 median quads + corner fills appended to the city's own roads mesh (same material, draw call) |
| props.js | lamps/meters 0.8, shelters/carts 1.4, benches/planters/trash 2.2, signals 0.6 | `ZONE.kerb` 0.6, `furniture` 0.8, `wide` 1.4, `frontage` 3.05; BANDPROPS: bench/planter/trash p50 rowClearance 2.2 -> 3.05 m (they stood in the walking line); 0 props on a carriageway before and after (35020 placed) |
| micromobility.js | kerb scooters 0.7, wall search from 1.8 | `ZONE.furniture` 0.8, wall search from the walk line; BANDMICRO logs the same distribution |
| footgraph.js / signs.js / main.js spawn / missions.js / poach.js / parks.js | 1.7, 1.9, 2.2 and hand-doubled half-widths | `ZONE.walk` / `ZONE.frontage` / `acrossStreet`; kerbside walk lines and the spawn share the 1.9 m walk line; no kerbside walk line or furniture on a dual's median side |
| dual carriageways (band.js dualInner) | both sides of both halves lined | 124 same-name edges run abreast < 2 x WALK_W apart (Drumm, 4th, 3rd, Market, Mission, Washington, forks): inner slab **153 pieces / 1,643 m2 -> 0**, inner edge line **1,948 m -> 0**, median hex **3,596 -> 0 m2**, median asphalt 5,687 m2 in 491 quads (facing kerb 5,984 m over 124 edges); tools/check fails on any slab in a median or any median fill on a lane |
| junction throats (roadnet.js) | turn from a narrow lane cut the corner kerb | laneOffset's kerbside clamp now wins on narrowed streets (was `max(lw/2, half-1.7)`: a 2.1 m car's right wheels past the kerb on a half-1.8 one-lane ramp); `turnClear` samples every lane-to-lane join (traffic's own curve, wheel track) and `exits` withholds **46 of 1,614** legal turns whose join would ride the band (63 of 3,168 ordered edge pairs have at least one such lane join); tools/check re-samples every offered turn against the built slab polygons: **0 bad**; a street meeting itself no longer gets a corner kerb (1,134 -> 952 pieces) |
- **Budget (spawn view, key 0, three fully streamed runs):** draws 274 / 280 / 284, triangles 617,904 / 618,771 /
  649,303, asset textures 56 (main's known spread on this machine is 263-299 draws, 622-736 k triangles, 56
  textures: flat). Geometry added city-wide, in existing meshes with no new materials or maps: 4,075 corner-fill
  triangles + 982 median triangles in the city's roads mesh (same draw call); sidewalk slab 341,074 -> 346,774 m2
  (+2,167 pieces, ~+4.3 k triangles) after the degree-2 joints and the medians; 182 fewer corner pieces
  (-~1.5 k triangles). No new textures. Ped navmesh regenerated (committed): 86,634 regions, walk-graph coverage 99.2 %.
- **Proofs:** selftest PASS x3 (no FAIL; the budget lines above are those runs). GUIDEPROOF legalWrong 0 (2
  fallback routes, 429 samples, as before). NAVPROOF 0 off-mesh / 0 in buildings. Idle traffic audit, key 9, 60 s
  (AUDIT line): **0 crashes, 0 wrongSide, 0 againstOneway, 0 aiOnPavement** of 5,853 AI samples, 37 spawns, largest
  spawn drop 0.01 m (one 18 s run had a single traffic-vs-traffic contact at the Mission / New Montgomery junction,
  both cars on their own side, not a kerb event). Ride proof B, F, W: rode the e-scooter 97.9 m in 16.5 s at 7.2 m/s, 0.0 s sidewalk, 0.0 s front wheel blocked, then the designed hit reaction at the end of the 15 s throttle (RIDE crash 7.1 m/s).
- **Screens (scratchpad, not committed):** dual carriageways before/after at Drumm St (test key backslash, spot 7)
  and the Folsom St 4 m median (spot 8); 2nd/Natoma corner and the 2nd St segment joint before/after (spots 5, 6);
  the spawn view after the furniture band (benches and planters off the walking line).
- **Remaining gaps:** 507 m2 of hex ground still within 1 m of a lane edge at junctions (short connector edges with
  no slab of their own: the crescent beside a 10-13 m edge whose slab span is null); map edge and dead ends keep
  bare carriageway (RoadNet round end caps the city mesh does not paint); divided-road detection is geometric (no
  divider tag in the data), so a same-name pair 7.2 m or more apart (a real boulevard median, parts of The
  Embarcadero and King St) keeps its inner sidewalks on the median's edge rather than outside only; 18 lane pairs
  are narrower than a car + line, so a painted divider is inside the car body by up to 9 cm (street width data);
  46 of 1,614 legal junction turns are withheld as undrivable (a node keeps the only way on when every exit would
  cut the band). Read-only findings for the other agents: src/entities/vehicle.js, src/systems/traffic.js, heat.js,
  ride.js and kerbstep.js were not edited. The lane-offset clamp change moves AI lane centres on streets narrowed
  below half 3.4 by up to 0.8 m toward the centreline (Mission, 3rd, Drumm, the 1.75-1.8 half ramps); selftest's
  traffic `sideWorst` stays 1.46-1.50 m. traffic.js's `nl = min(lane, ...)` still maps a turn by lane index, not by
  lateral position, at a fork where a wide way splits into narrow ones - the exit filter above keeps those turns
  from being offered, but the lane choice itself is traffic's to fix. ride.js's sidewalk speed rule uses
  rowClearance, unaffected.

## One bake quality across the fleet: police, cab and robotaxi read like the SUV and the ambulance
- **Causes (measured):** (1) the police car and the cab (one hand-painted 1024 atlas each) still baked one texel colour
  per face: the door's "POLICE" lettering, the cab's "TAXI"/checkers/fare sticker and the black background between
  uv islands came out as black wedges on doors, boot and C-pillar, the window frames as saw teeth; no headlamps at
  all (0 head triangles on both). The ambulance livery path could not take them: its colour classes are tuned for
  a photo (the cab's orange passed as red; the police glass, (59, 64, 78), as black). (2) The robotaxi/SUV facets:
  the paint and glass "sky" reflection was a hard step on the reflected vector; across a low-poly body's
  interpolated normals its edge cut through the faces, so flanks showed light and dark patches. Raising the normal
  crease from 50 to 72 deg (136 taxi edges are 50-75 deg) made no visible difference and was dropped. (3) van and
  vintage paint: the paint shade (ratio) was per face; neighbouring faces differed by 6 % on average (1,555 van and
  3,110 vintage corners by more than 5 %): a patchwork of panels. SUV, robotaxi, compact, mini and muscle had 0.
- **Shared bake (src/entities/livery.js, `livery: 'painted'` on police and cab in CAR_MODELS; the ambulance is
  `livery: 'photo'`, its class map unchanged texel for texel, checked in Node):** a second texel classifier for
  painted atlases: white, paint (yellow/orange), black, grey trim, glass (blue-tinted), lamp red, roof-bar blue, and
  the background (near-black) padded with the nearest class first, as texture padding does. 3x3 majority instead of
  7x7 (the marks are crisp). Any island up to 2,500 texels (at 512) lying >= 85 % inside white or paint merges into
  it: the "POLICE" door is clean white, the badge and "911" go, the cab's flanks, boot and roof are clean yellow;
  inside black, islands up to 600 texels merge (the boot's licence plate and the bonnet chevrons were ragged white
  stars at the 15 cm cut); red and blue inside black stay (tail lamps, roof bar). The thin dark rubber between a
  window and the paint becomes glass, and glass borders are cut as finely as markings (`glassFine`), so windows are
  clean outlines. Glass takes aKind 2 like every car. Tail lamps come from the cut (red facing back in the last 8 %,
  outside 20 % of the width for a sedan, 35 % for the ambulance); headlamps are the patches laid on the nose
  (`lamp: [height, x]` per model), now a 3 x 2 grid of ray hits: on a sedan's wrapped corner (0.2 m deeper at the
  outer end) a flat quad between four corner hits sank under the surface.
- **vehicle.js:** paint ratio averaged per vertex over the paint faces meeting there within 50 deg (area-weighted),
  then the two-tone height shade, so a panel shades as one surface; the sky reflection is a soft ramp
  (smoothstep 0.5-0.8) instead of `step(0.62)`. Same carMaterial, same aKinds (1 paint tint, 2 glass, 3/4 lamps,
  brake only on lamp triangles, 5 puck), no texture kept, no new draw.
- **Triangles per car (test key ] `CARTRIS`, body + 4 wheels):** police 1,788 -> 3,100 (body 1,412 -> 2,724),
  cab 1,692 -> 2,900 (body 1,316 -> 2,524), ambulance 8,607 -> 8,611 (headlamp grid 4 -> 8 triangles); unchanged:
  taxi 3,758, suv 3,774, van 7,851, vintage 7,196, muscle 5,850, compact 13,640, mini 11,586. Lamp triangles
  [head, tail]: police and cab [0, 12] -> [8, 45]; others unchanged. Wheels and wheel fitting untouched.
- **Spawn view (self-test key 0, cold load, fully streamed, 3 runs each, temporary console.error, reverted):**
  03ae7a2: draws 278 / 290 / 284, triangles 646k / 644k / 685k, asset textures 56 / 56 / 56; this branch: draws
  279 / 268 / 287, triangles 630k / 606k / 666k, textures 56 / 56 / 56. 0 draw calls and 0 textures added; a
  police car or cab on screen costs ~1.2-1.3k more body triangles (drawn in the main and shadow passes); the rest
  of the spread is traffic and crowd run to run. Self-test: 3 runs on the final build, no `SELFTEST FAIL`.
- **Idle traffic audit** (key 9, 52-57 s; crashes / wrongSide / aiOnPavement): this branch 0/0/-, 1/0/0, 0/0/0,
  1/0/2 (the crash at (-21, -115), the spawn-side kerb); 03ae7a2 the same way: 0/0/0, 0/0/0, 0/3/2. Nothing here
  touches the collider, wheels or their fitting (size, track, radius and beltY come from the soup before the
  livery cut), so the spread is traffic run to run, the same on both.
- **Seen (?test=1, before = 03ae7a2 with the same test keys; sheets in tools/shots/):** `fleet_trio_day.png`
  (robotaxi, police, cab broadside at 16 m, front quarter at ~12 m, rear quarters at 7 m braking): police before a
  black wedge across the white door, faceted windscreen and roof, after black body, clean white doors and roof,
  dark-glass windows, roof bar, a headlamp on each front corner; cab before dark wedges on doors, boot, C-pillar,
  after a clean yellow body with clean windows and its roof sign; robotaxi flanks no longer patchy. Braking: only
  the lamp clusters light on all three. `fleet_trio_night.png`: police and cab headlamps lit (none before).
  `fleet_others_day.png`: van side panels smooth (were diagonal facets), vintage/suv slightly smoother, ambulance
  unchanged; `cop_ba.png` (key =, 9 m front three-quarter, day and night, before/after).
- **Test key ]** now has the police car in the row (taxi, police, cab side by side), and presses 7-11 frame them
  (16 m broadside, 12 m front quarter, 15 m rear quarter) and the other kinds (16 m and 14 m); the row slides along
  2nd St so the framed slot sits at the junction. `` ` `` adds the police car (order taxi, police, cab, suv, ...).
- Checks: `npm run build` ok; `node tools/check` ok (76 asset refs).
- Files: src/entities/livery.js, src/entities/vehicle.js, src/systems/testkeys.js.
- Gaps: the police "POLICE" lettering is gone rather than drawn (a clean white door); the cab's checker strip and
  door "TAXI" are gone too (roof sign and yellow read as the cab); the cab's boot keeps the atlas's two black
  vertical bands at its corners (painted that way in the texture, now clean-edged); wheel-arch lips are a little
  ragged at 8 m; the 15 m rear-quarter ] shot of the trio is behind a street tree (the 7 m brake views cover it);
  the vintage car's spare-wheel cover and running boards are still per-face trim colours (not paint, so the paint
  smoothing doesn't reach them); muscle and vintage still have no tail lamps.
## Traffic stops hitting the opposing car at junction mouths (left turns hold their line)

- **Mechanism (measured):** every traffic-vs-traffic crash in the idle audit was a **left-turner** clipping the
  opposing car at the mouth of the street it was turning into. Telemetry now logs, per crashing car, its offset from
  its own lane path (`dev`, + = left), the bend it is on and its yaw against the path. Over 19 baseline runs (31.4
  min) 18 crashes: 16 had a car on a left bend (44-51 deg window, i.e. a 90 deg left turn) **0.40-1.15 m left of its
  path**, still yawed 17-25 deg, 2.3-4.8 m/s, in the throat (up to 9 m into the new street); the other car was in
  its own lane at the stop line (centre 9.1-11.1 m from the node, `blockBy` junction/traffic or just pulling away). The other two are also
  left-turners (one logged before the dev field existed, one mid-curve at 5.2 m/s). Same three mouths every time:
  Mission/Anthony, Mission/2nd, 2nd near the spawn. Cause: steering is pure pursuit with a 4 + 0.45 v m look-ahead,
  which cuts every bend toward its inside. On a left turn the inside is the oncoming lane of the street being
  entered, exactly where its first car waits; 16 % of all left-turn samples ran > 0.8 m left of the path (up to
  1.6 m). The lanes there are 3 m apart for 2.1 m cars, so 0.5 m of cut plus 20 deg of yaw is contact. It was never
  right of way: the waiting car had correctly yielded to the turner; the turner just didn't drive its own curve.
  Right turns cut too, but toward the kerb corner (~20 % of right-turn samples > 0.8 m right; aiOnPavement 0).
- **Fix (traffic.js `drive` / `junction` only; same LaneAI, priorities, holds, ctrl.hold, RoadNet curves):**
  1. Left bends: when the path within the next 6 + 0.5 v m bends left (curvature from `DrivePath.maxCurv`), the aim
     point comes in to 2.6 + 0.3 v m (blended by curvature), and any offset left of the path is steered back
     (`atan(1.5 dev / (v + 2))`). Right turns keep the long look-ahead: their quadratic junction curve has an apex
     radius of ~3.5 m, tighter than the car's ~4.7 m steering lock, so they need the anticipation.
  2. Junction look-ahead from braking distance: a car asked for the box only 9 m short of it, too late to stop at
     the line from 9-12 m/s (waiters stood with their centre down to 0.3 m from the box edge). From R + 4.5 + v^2/5 m
     out it now checks the box (same conflict rules, read-only) and slows for the stop line when it is busy; it still
     queues and takes a hold only within 9 m.
  3. An oncoming car more than 15 deg off our lane (halted mid-turn, e.g. for someone on the crossing) counts by its
     four corners within our half-width + 0.15 m of the path, not by its centre. Found in the first fix runs: a car
     stopped crooked for a pedestrian at the 2nd St mouth with its tail in the opposing lane, and the car going into
     the box hit the tail. Aligned oncoming cars keep the 1.0 m centre test (no new nose-to-nose waits).
- **Measured** (idle at spawn, `?test=1`, key 9 after a 20 s load, ~100 s game time per run; baseline and fix run
  side by side, two browsers, same machine load; AB = the 11 + 7 interleaved runs):
  | | baseline 0a3d166 (AB, 11 runs, 18.4 min) | this branch (AB, 7 runs, 11.9 min) |
  |---|---|---|
  | traffic-vs-traffic crashes | 10 (**0.54 / min**) | **0 (0 / min)** |
  | left-turn samples > 0.8 m left of path | 2,663 / 16,443 (16 %) | **0 / 10,904** (max 0.80 m) |
  | junction passes / min, mean traffic speed | 79.0 / min, 4.12 m/s | **83.9 / min, 4.26 m/s** |
  | stall5 / stall15 mean, stall15 worst | 2.50 / 1.02, 11 | **1.61 / 0.25, 3** |
  | backward rolls > 5 cm, longest (HOLD) | 5, 3.37 m (crash shoves) | **0, 0.01 m** |
  | queue stop P90 / max | 4.9 s / 38.0 s | 4.7 s / 14.2 s |
  | junction-wait samples standing > 1 m past the line | 244 / 8,719 | 140 / 5,237 |
  | wrongSide / againstOneway / aiOnPavement / brake-as-reverse | 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 |
  All baseline runs together (19 runs incl. 8 earlier solo ones, 31.4 min): 18 crashes, 0.57 / min. Fix-direction
  runs including the intermediate build with item 1 only: 1 crash in 30.4 min (the crooked-tail case that item 3
  covers). Per-run baseline crashes 0-3, so single 60 s runs say little; 0 in 7 fix runs vs 10 in 11 baseline runs.
  `closeOpp` (opposing cars < 5 m apart, sideways overlap < 2 m: every pass at a junction mouth, not a contact) is
  2.7 vs 3.1 / min; the fix passes cars on its path instead of 0.6 m inside it.
- **Chase (key 2 + chase driver, 13 s, base vs fix side by side; heat.js untouched):** J left: cruiser kerb samples
  3 vs 4 of 183, 0 vs 0 on pavement, gap at 10 s 53 vs 52 m; K right: 0 vs 0, 55 vs 55 m; L straight: 0 vs 2 kerb
  (deepest -0.28 m, never on the pavement), 8 vs 8 m. Closest approach 14 / 14 / 5 m on both. 0 crashes logged.
- **Proofs:** `tools/check` ok (1568 junction turns, 46 withheld, as before). GUIDEPROOF legalWrong 0 (2 fallback
  routes, 429 samples, as before). NAVPROOF 0 off-mesh, 0 in buildings. Self-test fully streamed x5: PASS x4, one
  `ped_sole` FAIL at (-24.9, -128.0) (the known spawn kerb-corner flake in Known gaps, pedestrians, not traffic).
- **Budget (spawn view, key 0 after 14 s, self-test `console.log` temporarily switched to `console.error`,
  reverted):** draws 281 / 278 / 280 / 267, triangles 642 k / 605 k / 645 k / 582 k, asset textures 56. No rendering
  change (inside main's known 263-299 draws, 617-736 k triangles).
- **Telemetry (key 9, logging only):** crashLog entries carry `dev`, `bend`, `yaw`, `prio`, `jh` (holds the junction),
  `tgt`; AUDIT adds `turnDev` (left/right/straight bend samples: n, max left, > 0.8 / 1.2 m left, > 0.8 m right,
  |yaw| > 15 deg), `closeOpp` + `closeLog`, `jPass` (junction passes), `meanSpd`, `jWait` (where junction waiters stand).
- Files: src/systems/traffic.js, src/systems/drivepath.js (`maxCurv`), src/systems/telemetry.js.
- **Gaps:** right turns still swing: the quadratic junction curve's ~3.5 m apex is tighter than a car's lock, so a
  right-turner passes the car waiting in the street it enters at 1.5-2.0 m sideways, yawed ~30 deg (near-misses, no
  contact in 30.4 fix minutes). A circular-arc junction curve would fix that, but it has to change in three places
  together (traffic `buildPath`, `RoadNet.turnClear`, tools/check's throat check) and re-run the withheld-turn audit.
  Waiters still overshoot the line now and then (140 samples > 1 m past it), from speeds the look-ahead doesn't brake
  for in time. Measured at spawn only (the three mouths above dominate there).

## Right turns stop swinging wide (one shared junction arc)

- **Mechanism (found):** the junction join in `LaneAI.buildPath` was meant to be a quadratic Bezier, but its corner
  test had the exit parameter's sign flipped, so 988 of 1,009 turning lane pairs fell back to the **straight chord**
  from the entry point to the exit point: a kink of half the turn angle at each end. A right-turner cut inside the
  chord (median 0.5 m) and slewed round the far kink, reaching the box edge yawed 35 deg (p95) past the car waiting
  in the street it entered. `RoadNet.turnClear` and tools/check had the same flipped test, so they **skipped every
  one of those turns**; the 46 withheld turns were odd geometry the broken test let through.
- **Fix:**
  1. `RoadNet.turnCurve` is the one junction curve (traffic `buildPath` drives it, `turnClear` withholds on it,
     tools/check re-samples it against the built slab/corner polygons). It is a circular arc tangent to both lane
     lines, radius >= `TURN_R` 7 m (a car's lock is ~5 m) or 0.85 of the largest arc that fits on wide (left) turns,
     starting/ending up to 3.5 m past the entry/exit points when it needs the room. It shrinks (down to 0.7 of the
     fitting arc) until the wheel track (+-0.95 m) stays on asphalt. `RoadNet.onAsphalt` is the carriageway plus
     the corner-fill crescent; open paving where a corner slab was dropped counts as off it. Straight joins get the
     same test.
  2. A right turn ends up to 1 m toward the kerb (keeping 0.7 m to it) and eases back into its lane over 8 m. The
     reason: on a 7 m arc a car is not straight yet when it passes the waiting car's nose (~8 m in). With the arc
     ending on the lane centre, body gaps of 0-0.2 m were measured at Anthony/Mission and Mission/2nd.
  3. Right bends get the left-bend steering (short look-ahead by curvature, cross-track back from the inside). On
     the arc, the long look had cut 0.7 m toward the kerb corner.
  4. `RoadNet.exitLane`: a right turn keeps its place from the right and ends in the kerbside lane. It used to keep
     its place from the left, sweeping across a 3-lane one-way.
  5. Two cars merging onto one street: in `junction()`, same-direction cars from different lanes or streets now
     conflict when their exits are > 45 deg apart or end in the same exit lane, so one waits. Seen in a fix run at
     2nd/Howard: a car halfway round its left turn onto Howard and a Howard car turning off it both held the box and
     touched. A car re-attached to the nearest street keeps the lane it is in instead of lane 0. Seen: a
     re-attached car steered 7 m across Howard into the car beside it.
  WALK_W/CURB moved to `src/world/dims.js` (re-exported by roadnet.js) so roadnet.js can use corners.js without a
  load cycle. Left-turn fixes kept (short look on left bends, cross-track, earlier junction check, crooked
  oncoming corners).
- **Measured** (idle at spawn, `?test=1`, key 9 after 20 s, ~92 s per run, two browsers side by side). Baseline =
  main 54077ac + this branch's telemetry, 13 runs, 20.0 min. Fix = final build, 5 runs (7.6 min), each paired with a
  baseline run at the same load. The 5 paired baseline runs alone: same picture.
  | | baseline (13 runs) | fix (5 runs) |
  |---|---|---|
  | traffic crashes | 0 | 0 |
  | right turn, box edge to 8 m in: max left of own lane (p50 / p95 / max) | +0.06 / +0.20 / +0.29 m | **-0.22 / +0.15 / +0.63 m** |
  | right turn, \|yaw\| to lane there (p50 / p95 / max), passes >= 25 deg | 12 / 35 / 42 deg, 81 of 342 | **8 / 13 / 18 deg, 0 of 117** |
  | left turn, same window: left of lane p50 / max, \|yaw\| p95 | +0.84 / 1.32 m, 38 deg | **-0.16 / 0.88 m, 21 deg** |
  | right-bend samples off own path p50 / p95 | -0.50 / +0.03 m (path = chord) | -0.07 / +0.33 m (path = arc) |
  | opposing passes: closest body gap p05, passes < 0.6 m, < 0.3 m | 0.55 m, 50, 1 | **0.82 m, 0, 0** |
  | closeOpp (centres < 5 m, < 2 m sideways) | 2.35 / min | **0.00 / min** |
  | junction passes / min, mean speed | 77.7, 4.09 m/s | 71.6, 3.88 m/s (4 runs without the ped jam: 78.8, 4.07) |
  | stall5 / stall15 mean (worst) | 2.14 / 0.81 (8) | 3.37 / 1.54 (10) |
  | wrongSide / againstOneway / aiOnPavement / maxRev / sameLane | 0 / 0 / 0 / 0.01 m / 0 | 0 / 0 / 0 / 0.01 m / 0 |
  The fix's stall numbers come from one run with a pedestrian-rooted jam ('p' at the head of a 10-car queue, as in
  baseline runs D5/D11: stall15 4.99/2.21). The other 4 fix runs: stall15 0.24-1.07. Intermediate builds: 3
  crashes in ~21 fix-direction minutes, each driving a change above. 6 m radius: a right-turner's corner hit the
  Mission waiter at Anthony/Mission (change 2, 7 m radius). Re-attached lane-0 car (change 5). 2nd/Howard
  same-direction crossing holds (change 5). Final build: 0 in 7.6 min. Remaining close passes are 'cross'
  kind at New Montgomery/Natoma (3-lane one-way, a right turn from the left lane sweeping across). The baseline has
  them there too ('same' kind, 0.2 m).
- **tools/check:** before, 1568 turns offered, 46 withheld, with the chord turns never actually sampled. Now 1612
  offered, 2 withheld, every offered curve sampled densely, 0 ride a slab, and 2242 of 3339 lane-pair arcs are at
  >= 7 m. The check fails on > 20 withheld or < 60 % of arcs at TURN_R. `RoadNet.traps()` (every turnClear) takes
  190 ms in node, was 10 ms; it runs once.
- **Chase (key 2 + J/K/L, base vs fix side by side, heat.js / routepath.js untouched).** Gap at 10 s and pursuer
  pavement / kerb samples are noisy run to run:
  - J (3 pairs): pavement 0/0/3 vs 6/0/0, kerb 0/18/21 vs 13/22/13, gap 4/42/55 vs 26/43/41 m.
  - K: kerb 0 vs 3, pavement 0/0, gap 37 vs 40 m.
  - L: kerb 28 vs 0, pavement 0/0.
  No systematic change.
- **Proofs:** self-test fully streamed x3: PASS x3, no ped_sole flake seen. GUIDEPROOF legalWrong 0 (2 fallback, 429
  samples, as before). NAVPROOF 0 off-mesh, 0 in buildings. RIDE: escooter 22.3 m in 5.5 s, max 7.2 m/s, all on the
  carriageway.
- **Budget** (self-test, `console.log` -> `console.error` temporarily, reverted): draws 281 / 278 / 277, triangles
  652 k / 667 k / 616 k, asset textures 56. No rendering change.
- **Test key Alt+9** (plain 9 is still telemetry): a fixed camera over the junction of the nearest traffic car about
  to turn right, render only, logs `TURNCAM`. Contact sheets, `--wait 30000 --hold alt+9:100 --burst NAME:12x300`
  (frames ~1.5-2 s apart under load):
  - Base, Anthony/Mission: the turner comes round crosswise.
  - Fix, Mission/2nd: the cab stays on its side through the box.
- **Telemetry (logging only):** AUDIT `rTurn`, `exit` (lane-referenced swing per junction pass by turn), `bodyGap`
  (closest footprint gap per pass by kind), `sameLane`.
- Files: src/world/roadnet.js, src/world/dims.js, src/world/band.js, src/world/corners.js (import only),
  src/systems/traffic.js, src/systems/telemetry.js, src/systems/testkeys.js, tools/check.
- **Gaps:**
  - About 150 of 1,614 lane-0 turn curves (65 right, 88 left) are under 4.7 m (short or skewed boxes) and still
    tighter than the lock.
  - A right turn from the left lane of a multi-lane one-way still sweeps across the other lanes (no lane changes
    before turns).
  - The ped cone (14 m ahead, 1.9 m sideways, along the heading) still stops cars mid-turn for people on the
    corner. That roots the occasional 10-car jam, in baseline and fix alike.
  - Measured at spawn only.
## Walkers stop riding the spawn kerb corners: the junction fill is solid ground, ramps meet the real ground
- **Cause** (height maps, key Alt+-: ground on a 0.25 m grid round each corner the KERB line named): the "0.2-0.26 m
  kerbs" by spawn were not kerbs. Along every corner kerb there ran a **trench 0.3-0.5 m wide and 0.23-0.26 m deep**
  between the road and the kerb face, e.g. at (-25.5, -128): road 0, trench -25/-26 cm, corner slab +11..14 cm. The
  city's road ribbon (sf-city.glb `roads`) stops 0.25-0.75 m short of the curved corner kerb; under it the terrain
  lies 0.22-0.25 m lower by spawn; the asphalt drawn up to the kerb there (`cornerFills`, appended to the roads mesh)
  was drawing only. A walker's capsule (r 0.3) bridged the trench, resting on the kerb corner and the ribbon's edge
  with the ground under its centre 0.3-0.4 m down: that is the riding (lift 0.30-0.34 m in the ride cells at
  (-25, -128) and (-32, -120)), the 0.35-0.46 m sole misses and the `ped_sole` flake (visual feet follow the body
  once the ground under the centre is > 0.2 m away). The other two corners were slab **ramps ending in mid-air**:
  at (-11.9, -121) and (-7, -117) the ramp behind the slab ended 0.17-0.25 m over the terrain (a step off its end).
  Root of both: `buildStreets` runs before any physics step, so every ground ray in it missed (201,745 of 201,745,
  measured) and slabs, ramps and fill all took the street data's y. For slabs that is right (street centreline
  ground - street y p10-p90 -0.003..+0.005 m; kerbs along streets p10-p90 0.146-0.153 m, unchanged); for ramp ends and
  the fill it is not.
- **Fix** (street geometry, not the controller):
  - the corner fill and the bend fans are now **one static collider** (6,328 triangles, STATIC like the roads, no new
    draw), laid on the road ribbon: each vertex at the ribbon's height under it, or at the nearest ribbon point within
    1.5 m (it bridges the gap at the ribbon edge's height), 2 cm under it so the ribbon stays the surface where both
    overlap. The visual fill takes the same heights (it had floated up to 0.1 m over the ribbon in places).
  - ramp ends (behind the slab and round corners) sit on the ground actually there: city.js keeps the terrain / roads
    colliders and streetmesh.js rays them one by one (each trimesh has its own BVH from creation, no step needed);
    a ramp is halved down to ~1 m where that ground bends > 4 cm from a straight edge (+2.6 k sidewalk triangles city
    wide, 213 k -> 216 k). Open slab ends' kerb faces reach down to it too.
  - kerbstep.js: a step-up is also set down once the ground under the centre is a raised slab (> 0.08 m over where it
    started), not only its seen top. A corner slab sloping away from where its top was seen (23, -82.5) held walkers
    hovering over it until the 1.2 s timeout (ride cell n 290-359 a run, 75-93 % of it mid-step, -> 91-111).
  After (-25.5, -128): road 0, gap -2..-5 cm, slab +11..14; (-32, -121): 0, -2, +12; ramps at (-11.9, -121) and
  (-7, -117) run continuously to the ground (+26 -> -10 cm, +32 -> 0 cm).
- **Measured** (3 pairs x 3 min, before and after side by side in the same load, `--wait 16000 --hold Quote:100
  --wait 180000 --hold Semicolon:100`; 20-30 fps on this loaded machine):

  | | before (main) | after |
  |---|---|---|
  | walker-steps riding a kerb edge | 1.61 % (1.27 / 2.03 / 1.55) | 0.66 % (0.77 / 0.59 / 0.63), ~55 % of it mid step-up |
  | sole > 3 cm (0.5 s samples) | 121 / 18,441 (0.66 %), worst 0.351 / 0.385 / 0.386 m | 68 / 17,718 (0.38 %), worst 0.365 (a prop, see gaps) / 0.232 / 0.219 m |
  | kerb-up events: stuck / flicker / drop | 300: 0 / 1 / 4 | 327: 0 / 0 / 2 |
  | kerb-down events: stuck / flicker / drop | 503: 16 / 56 (11.1 %) / 37 (7.4 %) | 352: 2 / 6 (1.7 %) / 16 (4.5 %) |
  | visual feet pops > 5 cm per 10 k frames | 15.9 | 6.5 |
  | ride cells (top; before: main + this telemetry, 2 runs) | (-25,-128) lift 0.34, (-32,-120) 0.30, (14,-88) 0.21, (12,-98) 0.21 | (-15,-126) 0.14, (-19,-131) 0.14, (16,-87) 0.17, (-25,-128) 0.12-0.14 (plain 0.14 m kerb steps, ride < 0.2 s) |

  Down events fall from ~170 to ~117 a run: the trench made walking past a corner count as a 0.23-0.26 m step down.
  Pops depend on frame time at this load (two solo before runs at 60 fps: 0.6-0.9). Up-step p50 / p90 0.33-0.37 /
  0.42-0.45 s, unchanged. PEDNAV trace: bld 0 / 0; road 129 vs 85 samples of ~29.6 k, both from the same walker
  standing in the 2nd St junction by spawn in the first 10 s after `'` (seen before and after); planned paths
  offMesh 5 vs 2, bld 0 / 0. Self-test (`--wait 14000 --hold 0:200 --wait 4000`), side by side: main 2 `ped_sole`
  FAIL in 24 (0.295 m at (29.4, -80.0), 0.360 m at (-32.7, -121.2)), this branch 0 in 24 (14 on intermediate builds
  of the fill, the last 10 on the final build; worst ped_sole there 0.024 m).
- **Budget** (those last 10 pairs; self-test `console.log` switched to `console.error`, reverted): draws 266-288 vs
  274-284, triangles 585-674 k (mean 648 k) vs 623-668 k (mean 647 k), asset textures 56 / 56. Load: street build
  +~0.15 s (1.73-1.86 -> 1.94-1.99 s, ramp and fill rays).
- **Proofs:** `npm run build` ok; `tools/check` ok (ped navmesh not regenerated: the mesh rules don't read heights).
  NAVPROOF 0 off-mesh, 0 in buildings (217 samples). GUIDEPROOF legalWrong 0 (2 fallback routes, 429 samples, as
  before). Idle traffic audit, key 9, 55 s: 0 crashes, 0 wrongSide, 0 againstOneway, 0 aiOnPavement of 5,994 AI
  samples, 55 spawns, 0 in view, largest spawn drop 0.04 m. Rider kerb sweep (Alt+B, 72 runs, 2nd St): every
  approach that found a clear spot is clean, up 40 / 40, down 23 / 23 (one e-scooter 20 deg run found no clear spot;
  main in the same session: up 40 / 40, down 20 / 20 with 4 no-spot runs); car / post / wall runs as main (bike and
  e-scooter thrown or stopped by the parked car, walls stop, post runs no clear spot on both). Ride proof (B, F, W 4 s):
  e-scooter 21.5 m in 5.1 s at up to 7.2 m/s, 0.0 s front wheel blocked, 0.0 s on the sidewalk.
- **Telemetry** (KERB line): `ride` now gives `pct`, `ks` (steps mid step-up), `aborts`, and the top 1 m `cells`
  (n, ks, mean / max lift, why the riding rule had not stepped them up yet); `sole.log` the misses over 8 cm with body
  and visual height. Key Alt+-: KERBMAP height grids round the seven corners above, a citywide KERBHEIGHTS line, and a
  test camera on the (-25.5, -128) corner (Shift+Alt+- back).
- Files: src/world/streetmesh.js, src/world/city.js, src/main.js, src/systems/kerbstep.js, src/systems/peds.js
  (telemetry), src/systems/testkeys.js (Alt+-).
- **Gaps:** most sole misses left (0.13-0.23 m) are the first fixed step after a walker's centre crosses a kerb line
  stepping down, before the next render updates the visual feet (the visual is on the slab corner, the ray under the
  centre already on the road); at 60 fps that is one frame per step-down. The 0.365 m and 0.22 m misses at (14, -88)
  and (49.7, -122.5) stand on something no ground ray sees (only road and terrain under them): a low prop, not a kerb.
  181 of the fill's 18,984 vertices find no ribbon within 1.5 m and keep the street's y. The same build-time ray
  miss still places the dual-carriageway median asphalt at its fallback y = 0 rather than on the street, and makes
  `buildCrossings` skip every zebra stripe (its ray has no fallback; not checked on screen): neither touched here.

## Code cleanup (two passes)
Behaviour-preserving only; every removal was grepped across src/, tools/ and index.html first.
- **Unused code:** dead locals/params (`ada` on the poach win, `f` in `nearestCar`, `spawn` in `Traffic.fillHero`,
  `dt` in `Ride.frame`, `car` in the enterCar handler); write-only fields (camera `twoShot`, heat `lastSeen`,
  missions `passenger`, vehicle `lastImpact`/`lat`/`lon`, `phys.staticHandles`/`onContactBoundary`/`owner`, retarget
  `cycles`, livery `perTri`, Loot `label`); unused TUNE keys (`physicsDt`, `walkClipSpeed`, `runClipSpeed`), minimap
  `shore` colour, the outline pass's unused `uNight` uniform, roadnet's unused `hash01` import and re-export, the
  empty `pursuerSpawn` handler and (pass 2) its now listener-less emit; tools: band-audit's never-queried corner grid
  and an empty block, navmesh's unread `nWalk`.
- **Dead paths:** the bounds shore-cell skip that could never fire, a `dir > 0 ? s : s` ternary in the cable car, a
  `*= 1` colour branch in fx, a second identical ped yaw write in `Ped.render`.
- **Duplication:** heat's `bendWithin` replaced by the existing `DrivePath.maxCurv`; tools/check uses the shared
  `pointInPoly` instead of its own copy; the Ctrl+B test key looks the nearest edge up once, not twice.
- **Comments:** heat's stale "~8 s" alarm line removed (the code is 20 s, as the next line says); the obstacle-cone
  line moved from `onPathAhead` to `aheadIn`, which it describes; retarget's docstring now lists what it returns.
- **Verified unchanged:** `npm run build` ok; `node tools/check` output identical to before (bar the timing);
  band-audit output identical; self-test PASS before 275 draws / 630,735 tris / 56 textures, after 286 / 657,222 / 56
  and 274 / 623,575 / 56 (traffic spawns vary run to run).
- **Skipped as risky (left for a decision):** console-reachable via `window.__game` and unread in code: `Heat.level`,
  `PlayerControl.driving`, `Founder.feetPos()`, `input.locked`, `founder.visible`, `avatar.id`, `city.buildings`,
  `city.facadeMats`, the `bounds`/`props` stats returns; props `stream()` still rebuilds its unread `visible` counts
  each call; retarget still computes `meshMin` (its `computeBoundingBox()` side effect may matter); vehicle's
  `-pitch * kp * 0.0` term reads as a tuned-off gain, and `0 * NaN` would differ; events `dialogue`, `enterStart`,
  `heat`, `objective` are emitted with no listener (string hooks); the three near-identical `pct`/`r2` diagnostics
  helpers round differently; tools/check vs band-audit polygon grids; unused exports `MEDIAN_MIN`, `frontageAudit`,
  `RULES` (used locally); unused PAL colours.

## Known gaps
- Police: the roof bar of a parked or patrolling police car doesn't glow (vertex colour only); the door lettering
  is dropped (clean white door, see the fleet bake section); responders still wear the cyan/purple lab light bar, not red/blue.
  Key 2 / chase-driver (J/K/L/H/U) runs now have a police sedan as the near pursuer (slightly different size and
  wheel radius from the SUV), so chase-driver numbers are not directly comparable with older runs.
- Kerbs: walkers' capsules sit on a kerb edge 0.66 % of walking steps (was 1.6 %; over half of it the step-up's own
  hover), 0.12-0.17 m kerbs, no corner over 0.2 m left by spawn (the trenches were filled, see "Walkers stop riding
  the spawn kerb corners"). Sole misses 0.38 % of samples, mostly the first step over a kerb line stepping down; two
  spots ((14, -88), (49.7, -122.5)) have walkers standing 0.2-0.37 m up on something no ground ray sees (a low prop).
  Down events: 1.7 % up-down-up, 4.5 % a drop.
- Poaching van: it spawns ~40 m from Ada, possibly in view (a story beat, not traffic). The founder standing on
  foot in its lane also stops it (traffic brakes for the founder) but never fills the gauge: a car is needed.
  Right behind the van, the chase camera can sit inside its body (no occluder fade for vehicles).
- The 15 dropped footprints leave open lots.
- Only the opening view gets a billboard turned to face it; elsewhere boards still face across the street from
  9-32 m roofs, so in the downtown canyon they read from the far sidewalk, not from up the street.
- Pedestrians use paths.json footways; where 2nd/Mission-style streets have no mapped sidewalk footway, a kerbside walk line is
  derived from streets.json (joined to the nearest footway node).
  Right behind the van, the chase camera can sit inside its body (no occluder fade for vehicles). "Ask Jeeves" is
  the user's requested rival name; it was a real brand, so swap it if the no-real-companies rule is applied strictly.
- The 101 buildings left 2.8-3.6 m off the carriageway, and the 16 dropped footprints leave open lots.
- Billboards sit on 9-32 m roofs, so the downtown canyon at spawn hides them; they read best on lower SoMa blocks.
- Pedestrians walk the Yuka NavMesh (see above); the FootGraph (paths.json footways, plus kerbside walk lines derived
  from streets.json where a street has no mapped sidewalk) is the fallback and the source of spawn spots.
- Cable car shuttle is wired (`src/world/cablecar.js`); older notes saying it was not built are stale.
- Wayfinding: on a two-way street the driving route can still begin back behind the car (no U-turn penalty; it
  doesn't know which way the car faces); where no legal route exists (2 of 60 sampled trips: the target on a one-way
  only reachable against its arrows) it falls back to ignoring one-ways. The street label can hold the previous street for a few metres around a corner; exploration and trip stats reset on reload.

## Street crowd: 27 bodies (was 11), all colour maps packed into 10 shared atlas sheets
- **Deck:** `PED_TYPES` (systems/peds.js) went from 11 bodies to 27 (13 women, 14 men), all civilian adult/party/
  business/sports/delivery looks from the Rocketbox pack. Still reserved and never dealt: the founder's body
  `male-adult-06` and the mission cast's (`business-male-01`, `male-adult-04`, `male-adult-07`, `business-female-01`,
  `female-adult-03`), and still no uniforms (police, security, military, fire, pilot, medical, construction; the chef
  too) or bodies that carry a prop primitive (glasses, helmet, tools, weapons), so everyone costs 2-3 draw calls and
  the per-person draw count did not move (every body is 2- or 3-primitive, like the old 11).
  `crowdTint` is unchanged: three in four people still get a clothing recolour, lime/yellow-green still reserved for
  the founder. Deck order/shuffling, sex-filtered dealing, loiterer idles (`LOITER_IDLES`), reskin and `variety()` are
  untouched.
- **Why an atlas (entities/avatarAtlas.js, `Avatar.atlasCrowdBodies`):** each Rocketbox body brought 2-3 2048x2048
  colour maps of its own (body, head, alpha-tested hair), which is what capped the deck at 11 under the self-test's
  60-texture cap (rest of the scene: 28). Crowd bodies' maps are now drawn once into 2048x2048 sheets of 512 px cells
  (body map 1024 px = 2x2 cells, head 512, hair 512), each mesh's TEXCOORD_0 is remapped into its cell once at load,
  and every crowd mesh samples one of 10 shared CanvasTextures. The source maps are released (decoded 2048x2048
  bitmaps closed) once copied, so this also cuts the crowd's decoded texture memory from 71 maps (~1.2 GB decoded) to
  10 sheets (~170 MB). No new maps, no per-object meshes, no new draws; the founder and cast keep their own maps.
- **Budget ledger (spawn view, cold load, self-test key 0 after 14 s; 3 runs each; SELFTEST temporarily
  `console.error` so the shot tool keeps the line, reverted):**
  - main (d38137e): draws 264 / 283 / 279, triangles 610,488 / 645,119 / 648,148, asset textures 56.
  - this branch (3 final-code runs): draws 273 / 283 / 269, triangles 663,800 / 615,326 / 644,085, asset textures 38
    (28 scene + 10 atlas sheets). Caps 300 / 750k / 60: all PASS, as were the three runs before the last one-line
    robustness fix (draws 267-286, triangles 586,773-683,909, textures 38).
  - PEDVARIETY at spawn: main `{people 28, bodies 11, looks 25-27, inViewBodies 1-4, loadMs 1148-1299}`; branch
    `{people 28, bodies 23-27, looks 27-28, inViewBodies 2-7 (varies with where the crowd stands), loadMs 2441-2690}`.
  - PEDATLAS (new test-mode line): `{sheets 10, cells 152, bodies 27, preloadMs 921-1107, atlasMs 485-540}`.
- **Load:** ped load (all bodies downloaded, retargeted, atlased and 28 people placed) went 1.15-1.30 s -> 2.44-2.69 s
  on the loading screen, before the first frame (body preload ~0.9-1.1 s of it, atlas ~0.5 s). In-game frame timing is
  unchanged (p95 16.8 ms, 1-3 hitches over the 18 s capture, same as main). A 21-body deck measured 2.15-2.33 s; the
  6 extra bodies are kept because the spawn crowd is 28 people and 27 bodies leaves at most one repeat. The texture
  cap would allow ~35 bodies; load time, not textures, is the binding limit now.
- **Proofs:** `node tools/check`: only the pre-existing `real-world name "slack"` failure in the user's chatter line.
  `npm run build` OK. NAVPROOF (key .): offMesh 0, inBuilding 0 (111 samples). Idle audit (key 9, 59.4 s): crashes 0,
  pedStuckOver3s 0, pedRoadStillSamples 0. An earlier 60 s audit run saw one pedStuck (t=4.2 s); it did not reproduce
  (another run 0, final run 0), and a main-build audit also produced one pedStuck at t=52 s, so it is not this change.
  Visual: `tools/shots/final3.png` (spawn) and the same walk on main vs this branch, ~2-7 distinct in-view bodies with
  distinct clothes/hair/faces, atlas texture detail checked at 1-6 m (plaid, denim, faces, hair cards all intact).
- **Gaps:** 18 further civilian bodies exist (e.g. female-adult-07/09/11/14, party-01/02, male-adult-01/03/08/10/14/17,
  business-male-02/03/04/07, sports-male-02/04, wood-male-01, gardener-male-01) and would fit the texture cap, but each
  adds ~45 ms of preload + ~20 ms of atlas time and the 28-person spawn crowd is already one body per person.

## Performance audit: pedestrian probe de-duplication, measured before spatial hashing
- Production preview, 1280x720 at DPR 2, 20 s idle after settling, 28 people / 23 vehicles: 59 fps; 107.4 Rapier
  rays/frame, 0.36 ms/frame total ray time. `Peds.fixedUpdate` 1.33 ms/fixed step, `Peds.render` 1.00 ms/frame,
  `crowd` 0.025 ms and `hitCheck` 0.029 ms/fixed step, Rapier `world.step` 3.39 ms/fixed step. The O(people²) and
  vehicles-x-people loops are therefore not the current bottleneck at live counts; no spatial hash was added.
- `kerbStepMove` and `kerbEdgeHold` cast the identical downward ray at the same position in one fixed step. The
  former now passes its result (including null) to the latter. Same production scenario after: 91.7 rays/frame
  (-14.6 %), 0.30 ms/frame ray time, ped fixed step 1.26 ms (-5.1 %), render 0.92 ms. World-step time is noisy and
  unchanged within run variance (3.57 ms after). Overall frame rate remains 59-60 fps; this is CPU headroom, not an
  FPS claim.
- Test-only gating confirmed: the NavMesh audit, kerb watches, telemetry, chase bot and rider sweep are all behind
  `TEST_MODE` / optional test objects. A test-mode idle measured ped fixed step 2.53 ms mean (production 1.33), so
  test profiler numbers must not be presented as player-build cost. `planCrowd` itself was 0.006 ms/frame mean in
  production; one test run had a 6.6 ms path-search outlier despite the expansion cap.
- Vehicle bodies already use Three's frustum culling; wheel pools explicitly frustum-test and switch to far wheels
  beyond 40 m. They still simulate and update suspension every fixed step; no render/AI freeze was added without a
  measured need. Bloom remains full-resolution at DPR 2 (outline -> bloom -> output), the next GPU-side experiment
  on slower hardware. Texture budget is no longer the blocker to more civilian bodies: 27 bodies cost 10 atlas
  sheets, 38 asset textures total; load time is now the limit.
- Verification: `npm run build` OK; `node tools/check` OK; test self-test / `;` capture completed with no page
  errors and no reported `SELFTEST FAIL`. Existing intermittent ped-sole and kerb visual-pop telemetry remain open;
  the production after-run and test run were concurrent with other checks, so timing deltas are indicative, while
  the removed ray count is deterministic.

## Spawns stay out of the player's view
- General traffic startup fill no longer passes `visibleOk = true`; it uses the same frustum + building-occlusion
  check as recycling. The separately staged opening-street cars remain, so the poster view keeps its traffic.
- Pursuers no longer override the visibility check on the last few dispatch attempts, and the courier van now uses
  the same check. Pedestrian recycling already required both an out-of-frustum spot and no clear camera sightline.
- Verified with a 30 s player-page run (59.9 fps, no console/page errors), a self-test + key-2 chase run (no page
  errors), `npm run build`, and `node tools/check`. Story-directed arrivals (for example the poaching van pulling up
  to Ada) are not silent background spawns and retain their staged placement.

## HUD: radio identity, durable credits, ride speed and objective distance
- Radio changes show a fading DOM card with station, track, artist and CC0; the same eight track records drive the
  pause menu's Music Credits list, with source links and the CC0 1.0 license link. No new textures or draw calls.
- Pause now has explicit Resume / Music Credits buttons (controls and links no longer resume the game), a master
  volume slider and mute checkbox. Adjusting them while paused does not resume the suspended AudioContext.
- The existing speedometer also appears on bikes and scooters. Active objectives show straight-line distance in
  feet / miles beside the objective, including in the pause summary. No next-turn banner: street chevrons already
  carry that information.
- Verified in the running game: scooter `0 MPH` with `F Hop off`, driving `17 MPH` with `LOFI FOG FM / Dreamers /
  HoliznaCC0 · CC0`, pause controls, and all eight credits. `npm run build` and `node tools/check` OK; no page errors.

## Fleet: burnt-orange hero muscle car, utility vehicles, 22 paint colours
- The founder's parked starter is now the classic muscle car in burnt orange (`#B85C38`), not the purple SUV.
- Japanese mini truck, 12 m city bus and 9.5 m fire truck join ordinary traffic. All use measured suspension wheels,
  dynamic Rapier chassis, the shared texture-free toon material and existing lane AI. Paint choices expanded from 9
  related colours to 22 warm/cool, light/dark colours.
- The mini truck's source atlas is not retained: paint, cab glass and dark trim are explicit roles, with clipped panel
  boundaries and colour-preserving vertex clustering (27,068 -> 8,099 triangles including four wheels). The bus uses
  clipped cream/teal/glass bands (7,686 triangles); the fire truck red/silver/glass equipment zones (2,771). Both keep
  their authored silhouettes and real sizes. Fire-truck source wheel meshes are removed by their material/node names;
  all fleet wheels now consistently use dark rubber, grey rims and darker hubs rather than preserving red source hubs.
- Test-only `]` car row includes the three additions and logs per-kind triangles, sizes and wheel radii. Close-ups:
  `tools/shots/kei_final.png`, `bus_panels.png`, `fire_wheels_final.png`; the final fire truck is 2,665 triangles and
  its visible tyres/rims match the fleet.

## Citywide USD Craft street furniture, with kit far LOD
- `world/packprops.js` drops Collisions proxies and all textures, converts material roles to vertex colours, clusters
  the CAD meshes, centres them on the existing kit footprint and normalises height. `props.js` draws the pack within
  45 m and the original kit beyond it, nearest-first inside each existing radius and MAX pool. Existing colliders,
  loose-prop movement, car knock reactions, bands and mission keep-outs are shared.
- Baked source -> near triangles: lamp 10,390 -> 239; hydrant 9,648 -> 92; meter 4,831 -> 72; bench 3,768 -> 112;
  trash 7,456 -> 256; signal 11,612 -> 166; cone 6,292 -> 69; mailbox 5,744 -> 80; bus-stop sign 3,236 -> 90.
  Jersey 56 -> 56 and traffic barrier 632 -> 112 are baked and ready, but no barrier placement rule currently exists.
  Lamp/trash exceed the initial stretch targets (180/100) to preserve their silhouettes; whole-frame budgets pass.
- Added 238 shelter-adjacent bus-stop markers, 158 mailboxes and 119 sidewalk cones. Kit shelter/cart/news boxes,
  bike rack, vent, planter, awnings and greenery remain: the pack has no full shelter, food cart or news-box twin.
  Cable car, bridge and Sutra tower stay procedural; there is no streetcar GLB in this pack.
- Three cold-load self-test/key-0 captures completed with no SELFTEST FAIL or page errors, all at 59.9 fps. Exact
  settled spawn snapshot: 293 draw calls, 650,468 triangles, 38 asset textures (142 GPU textures including composer
  and bone targets), 0 stock PBR, tyre gap 0.001 m, body floor 0.006 m, 0 dead bodies. `node tools/check` and
  `node tools/band-audit.mjs` pass. The additional near/far pools leave only 7 draw calls of spawn headroom in that
  view; a future BatchedMesh consolidation would create more headroom without reducing asset detail.

## Follow-up: no furniture LOD pop; road-grade guard; cold-load intro; patrol collisions
- **Furniture:** the 45 m near/far swap made benches visibly change shape on approach. The baked pack models now draw
  throughout their existing stream radii; the far kit pools are removed. Settled spawn after: 280 draws, 747,274
  triangles, 38 asset textures, self-test clean. This is only 2,726 triangles under the 750k ceiling, so adding more
  near furniture density needs a fresh budget pass.
- **Road grades:** raw map audit of 4,926 segments: 4,767 below 10 %, 119 at 10-20 %, 25 at 20-30 %, and 18 above
  30 %. Worst: unnamed service stubs at (-710.63,-420.16), 87.0 % and (-710.42,-418.94), 82.4 %; then 1st Street
  service pieces 56.4/53.2 %. None belongs to the drivable class set. RoadNet now clamps any future drivable segment
  above 28 %, or drops a short (<25 m) unnamed over-grade connector; tools/check fails on any built segment above the
  limit. Current map: 0 clamped, 0 dropped, 0 over 28 %. Ribbons/corners/junctions all consume that cleaned graph.
- **Intro (`systems/intro.js`, player page only):** 10.4 s eased overview -> 2nd St/GPU pallet -> brief GPU hold ->
  founder's existing spawn/chase pose. HUD and player input stay out until handoff; any key/click/Esc skips. Test mode
  bypasses it. Captures `intro_gpu.png`, `intro_hold.png`, `intro_handoff.png`; keyboard skip returned `active:false`,
  HUD opacity 1, no page errors. The requested loading-page artwork is not yet a project file, so it is not wired.
- **Police patrol impacts:** a player-driven car colliding with a `kind=police, role=traffic` sedan at >=3.5 m/s
  closing speed calls the existing `Heat.add(1.5)` and `Heat.adopt(patrol)`, giving that car the existing light bar
  and chase state. Parking nudges, ordinary traffic, props and existing pursuers do not trigger it. No new meter or
  textures. Code/build/check verified; an end-to-end patrol collision -> LOS escape has not yet been driven.

## Street furniture audit, kei roles, fire-truck rear rims, Rail Island cable car
- **Furniture (src/world/packprops.js):** every pack kind shot close at sidewalk distance against its kit piece and the
  near-source mesh (`tools/shots/packprops_<kind>_before_after.png`). Raised kinds start at a finer cluster cell
  (0.008) and step 1.05 so the bake lands near its budget (1.2 steps from 0.018 undershot by up to a third: trash sat
  at 42 for a 100 budget). Source -> baked tris (budget): hydrant 9,648 -> 92 (120) **-> 219 (240)**, ports, cap and
  base back; bench 3,768 -> 112 (120) **-> 278 (300)**, both end frames with front and rear posts, armrests and slats
  (146 still lost the rear posts: `packprops_bench_frames_146_src_278_465.png`); mailbox 5,744 -> 80 (120) **-> 166
  (200)**, plinth back; cone 6,292 -> 69 (80) **-> 279 (320)**, reflective bands back. Unchanged (read fine): lamp
  10,390 -> 170, meter 4,831 -> 72, signal 11,612 -> 166, bus-stop sign 3,236 -> 90; jersey 56 / barrier 112 still
  unplaced. **Trash: kit bin (80 tris).** The slatted shell folds into an open sheet at 42 and is still crumpled at 264
  (2.6x budget), so the pack bake is dropped for it. Settled-spawn cost of the change (instances shown x tris, none of
  these cast shadows): about +4.5k triangles.
- **Kei (src/entities/vehicle.js):** the height-band service livery painted the bed, chassis and bumpers one colour and
  the single-sided source glass was back-face culled, so the cab read as an empty, melted cage. New `parts` option:
  roles per source mesh (Object_3 glass, drawn both sides; Object_8/9 cab shell, bed floor and rails = paint;
  Object_4-6 bumpers/chassis/axles = dark trim; Object_7 grille/mirrors/hooks = grey). Decimate 0.28 -> 0.45
  (8,099 -> 8,835 tris) keeps the grille, lamps and mirrors at 5-8 m. Shots vs SUV/taxi: `kei_*_before_after.png`.
- **Fire truck:** the rear rim mesh is named `bomruedaback` (no "b"), so `/bombllanta|bombrueda/` left both rear rims
  in the body as flat grey discs while the drawn rear wheels were bare tyre rings. The regex now takes `bomrueda` too:
  every wheel unit is tyre + rim (r 0.501 m, all tyres one radius, no duals in this model); tyre gap 0.000 m on all
  four wheels at rest; body 2,665 -> 2,353 tris. `fire_rear_before_after.png`.
- **Cable car (src/world/cablecar.js):** body is now Rail Island Factory's San Francisco cable car (CC0; GLB and
  NOTICE.md in `public/assets/gt-gpu/vehicles-external/sf-cable-car/`, exported 2026-12-03 from the model page's
  "ZIP of GLB files"). Baked once to vertex colours (no textures): authored colours kept, Powell maroon body ->
  International Orange, dark glass. 5,510 tris (old boxes ~400), measured 3.04 x 3.18 x 8.38 m (tpl.size for
  hitCheck), headlamp sphere at the source lamp. Path, queueing, people check, collider, bell, lamp and
  loop-out-of-sight are unchanged. `cablecar_before_after.png`, `cablecar_close_before_after.png`, `cablecar_side.png`.
- **Verified:** `npm run build`, `node tools/check`, `node tools/band-audit.mjs` OK. Three cold-load dist runs, key 0
  at the settled spawn: SELFTEST PASS each, 59.9 fps, 279 / 279 / 282 draw calls, 711,617 / 698,538 / 720,386
  triangles, 38 asset textures, tyre gap <= 0.002 m, no page errors (dev run: 287 draws, 732,843 tris,
  screenMovingCars 4 with the tram). Spawn triangles vary about +-30k with traffic; headroom to 750k is now ~17-50k.

## USDCRAFT Lane A (EV charger, vending machine), founder jump, ambulance livery, lamp patches
- **Lane A (src/world/packprops.js, props.js, kit.js):** `ev-charging-station` 10,823 -> 224 tris (budget 240) and
  `vending-machine` 48,614 -> 866 (900), baked like the rest of the furniture (cluster -> vertex colour, kit height and
  footprint, 0 textures). Vending needs a 4 mm start cell and crease normals (a box smoothed across its corners shaded
  as diagonal two-tone faces, and its thin door panels folded at 8 mm), and its bottles and labels are skipped (they
  were most of the source and melted into noise). Kit stubs for both. Placement is sparse: EV takes ~1 in 25 kerb
  meter slots, vending ~1 in 12 frontage slots (a 0.6 m clearance). At spawn: 3 EV and 1 vending shown, key 0 PASS
  (278 draws, 726,779 tris). Plazas not placed yet. Shot: `laneA_ev_vending_vs_kit.png`.
- **Founder jump (src/entities/founder.js, main.js, feedback.js, pause.js):** on foot only (Space is still the
  handbrake in a car). Gravity 9.81, no float: coyote time 110 ms, input buffer 100 ms; held jump 0.629 m peak
  (0.72 m nominal launch, measured with the capsule), early release caps the rise (tap 0.385 m). Air control is 50 % of
  ground acceleration, with no braking in the air and the take-off speed kept, so a sprint jump took off 1.52 m before
  a kerb and landed 1.26 m past it. Mantle: airborne, pressing into a static face (STATIC/WALK/PROP, never a car)
  whose top is 0.2-1.2 m up (and within 1.25 m of take-off height), and only if the whole standing capsule fits on the
  top (a shape overlap test, cars included, replaced the old single headroom ray), the founder is pulled up and over in
  0.15 s. Each step of the pull-up is a character-controller move with the walking filter (it used to be a raw
  kinematic translation along an eased path, so the capsule cut the lip and could finish inside a prop); if the
  controller cuts the climb or the top isn't reached within 0.1 s more, the founder lets go and falls, with no coyote
  jump and no second try until landing. Cars are excluded entirely: the old claim "measured onto the parked muscle
  car's hood" is retired. No wall-run, no double jump. Landing: a foot thud (step
  sample, louder with fall speed) and a small camera shake, no assist. Locked while reacting/entering a car, riding,
  in the intro, or out of foot mode. A founder standing on a parked bike stayed "airborne" forever; while falling, a
  move the KCC holds up now counts as grounded. In the car, Space still drifts (`drift: true`, founder not jumping).
  Shots: `founder_jump_{spawn_held,sprint_kerb}.png` (the `mantle_hood`/`on_hood` shots show the retired car mantle).
  - **Mantle made collision-safe (fix/mantle-safe).** Test-only Home keys place the founder (positions only) and log one
    MANTLEPROBE line: mantle start/end, the deepest capsule overlap with any solid over 4 s (contactCollider distance),
    feet. A/B, same scene and inputs, old build vs new: bike dock near spawn (Home, top 8.463): both pull up; old max
    overlap 0.025 m into the prop while cutting the lip, new 0.000, feet 8.483 at the end (top + 0.02 controller skin).
    Bike parked by a wall (Shift+Home, top 8.297, the old down ray and headroom ray both pass): old pull-up ended 0.095 m
    inside a prop collider; new: no mantle (the standing capsule doesn't fit), max overlap 0.000, the founder ends on
    the bike by the plain jump and controller, grounded. Same scene with the fit test disabled (local build, not
    committed): the controller-stepped pull-up alone also ends at 0.000 overlap. Parked car side-on (Alt+Home): old
    mantled onto the hood (feet 12.908 = hood top); new never starts. Bench (Home x3, top 8.569): pulls up, feet 8.589,
    overlap 0.000. Jump unchanged, identical old/new in the harness: held peak 0.628 / 0.629 m (old / new) above the take-off point, a 60 ms
    tap 0.491 m (harness key-up lands late; DONE's 0.385 tap was a shorter press), sprint jump off the 2nd St kerb
    5.37 m take-off to landing in both builds. Self-test key 0 PASS (its console.log line, read with a local Playwright script; no FAIL lines in
    the harness run): 289 draws, 736,149 tris, 38 asset textures.
    Not shown: the let-go branch (no scene found where the fit test passes but the controller still blocks), and a
    moving car. Still possible with no mantle: a held jump into the parked car's side can leave the founder perched
    on the collider's shoulder (feet 0.73 m over the road, `heldUp`); jump physics, not the mantle, left as is.
    Shots in tools/shots/: `{before,after}_clean_{setup,end}`, `after_clean2_{setup,end}`,
    `{before,after}_tight_{setup,end}`, `after_tight1_{setup,end}`, `kcconly_tight_end`, `{before,after}_car_{setup,end}`,
    `before_jump_{700,60}`, `after_jump_{held,tap}`, `{before,after}_sprint_kerb`, `after_selftest`.
- **Ambulance (src/entities/livery.js, vehicle.js):** the photo bake tore in three places, each fixed where it broke.
  (1) Black: the papercraft photo prints the tyres and arch shadows on its side views and the grille as dark slats, so
  738 body triangles came out as ragged black along the sills and nose. Photo black is now body white; a dark grille
  between the headlamps and dark bumpers front and back are laid on as flat patches (raycast onto the body like the
  headlamps; the bumper height is probed per end, above the spare wheel slung under the tail). (2) Windows: each glass island is grown
  to its convex hull and cut as finely as the markings, so the panes have straight sides; glass specks < 400 texels
  merge away. (3) Cross: clean in texels but smeared on the van (it sits where the side panel's uv folds), so it is
  lifted out of the map and laid back on as a flat 0.4 m red plus at the 3-D point its centre maps to (each flank's
  photo puts it in a different place, and so does the game). The photo's "03" numbers on the nose and the rear
  door take no red. Body 4,267 -> 3,971 livery tris + ~160 patch tris (CARTRIS ambulance 8,611 -> 8,479), same toon,
  +0 textures. Shots: `ambulance_before_after.png` (6 m, 8 m 3/4, 10 m side), `ambulance_cross_3m.png`,
  `ambulance_tail_nose.png`.
- **Lamps (vehicle.js):** CARTRIS `lamps` (aKind 3 / 4 triangles) showed vintage 0/0, muscle 376/0, kei 0/0, bus
  8/0, fire 8/0. A first pass laid patches on all five; most of these models have their own lamps, so they are now
  lit as modelled, and a patch is laid only where the model can't carry a lamp itself:
  - muscle: its lamps are unnamed materials marked only by their glow (`kindOf` now reads emissive: red = tail,
    white = head). Its own tail strip lights (120 tris) and the 376 "headlamps" were the white lamps plus the pale
    chrome bumper, which glowed as a slab at night: now the 184 lamp faces only.
  - vintage: its tail lenses are red texture faces 9 % in from the tail (behind the spare wheel), outside the old 8 %
    window: the colour rule looks within 12 % and only at faces under 100 cm2 (bigger faces are panels; the bus's white
    front band and the fire truck's red tail would glow). Its headlamps are modelled lens domes in the fender pods:
    `def.lens` selects them by position (23 tail / 56 head tris).
  - kei: the round headlamp lenses are their own pieces inside the cab mesh that the role map painted blue: `def.lens`
    lights them (41 tris after decimate). It has no tail lamps in mesh or texture, so `def.tail` lays two patches.
  - bus, fire: their tail lamps are painted on the rear view, smaller than the faces under them. `paintedLamps` finds
    the texture's lamp-red clusters through the uv of the rear-facing faces and lays a patch exactly there (squarish,
    at lamp height, paired across the car: the bus's 20 x 24 cm clusters at 1.47 m; the fire truck's 8 cm lenses at
    0.92 m, its right one mirrored from the left). Their headlamp patches are unchanged.
  - `withPatches` keeps an indexed body's index (the kei, after decimate). Other cars' lamp counts are unchanged.
  Shots: `lamps_before.png`, `lamps_night_after.png`, `lamps_fire_night.png`.
- **Verified:** `npm run build`, `node tools/check`, `node tools/band-audit.mjs` OK. Three cold-load dist runs, key 0
  at the settled spawn: SELFTEST PASS each, 279 / 285 / 292 draw calls, 727,434 / 693,474 / 710,529 triangles,
  38 / 38 / 37 asset textures, no page errors; median fps 59.9 / 30.0 / 59.9 (the 30 run was a one-off, not
  reproduced). Spawn draws now reach 292 of 300.

## G1: same-name through streets keep their junction corners (Embarcadero)
- **Cause:** `cornerKerbs` dropped every same-name pair as a fork / divided-street nose. At degree-3 node `65336938`
  (374.78, -1006.95), The Embarcadero OSM ways `850162154` and `283512618` are instead an entering / leaving through
  continuation, so their outside corners and `cornerFills` were missing. The end directions already point toward the
  node: opposed directions identify this through pair, while a divided street's U-shaped nose has parallel ones. Only
  the through case now uses the existing corner curves and fill; no map data or new road geometry was authored.
- **Reproduced at:** (368.59, -1002.35), rowClearance 0.51 m; (370.59, -998.85), 0.08 m; (383.59, -1006.35),
  0.83 m. Bare hex within 15 m of node `65336938`: **26.5 -> 1.5 m2** (106 -> 6 audit samples). These are G1, not
  a ribbon replacement.
- **Band audit, before -> after:** junction-edge hex **2,440 -> 810 m2**; all junction-band hex **8,337 -> 2,360 m2**;
  all band hex **17,655 -> 11,668 m2**; carriageway hex **3,075 -> 3,073 m2**, deeper-than-1 m hex **1,898 -> 1,898
  m2**. Raised corners **952 -> 1,101**. Straight sidewalk pieces / area stayed **30,367 / 346,774 m2**. Duals stayed
  **124 edges, 5,984 m facing kerb, 491 median quads, 5,687 m2 median asphalt, 0 inner slab pieces / m2**.
- **Turns / checks:** `node tools/check` OK: **1,612 drivable turns of 1,614 (2 withheld)** before and after; arcs at
  >= 7 m **2,242 -> 2,243 of 3,339**; no offered turn rides a slab. Ped navmesh re-check stays green. `npm run build`
  OK. Cold test-mode before/after captures completed with no page errors. A second cold key-0 self-test had no failures;
  the first reported one `traffic_side` (-1.87 m), not reproduced on the rerun.
  The before/after pair (`layout_embarcadero_before.png` / `_after.png`, same kerb-tour stop then the same W+A walk)
  was never on disk; it is struck, and the before state cannot be reshot on the shipped build. Current state only:
  `tools/shots/layout_embarcadero_current_topcam.png` (test-only camera 30 m above, looking at node `65336938`): the
  carriageway at the node reads as continuous asphalt, no hex wedge in it. It does not prove the before-state defect.
- **Still open:** **810 m2** of junction-edge hex remains citywide. G4 is not closed: opposing same-name one-way pairs
  wider than `MEDIAN_MIN` still get facing slabs, e.g. Embarcadero way `283512618` at (409.24, -941.72), gap 32.28 m;
  way `24335490` at (697.02, -605.69), gap 25.91 m; King Street way `397270779` at (669.70, 915.24), gap 15.96 m.
  A broad slab removal also requires a pedestrian navmesh refresh, so it was not slipped into this G1 pass.
## USDCRAFT Lane A leftovers: ATM, wayfinding and corner barriers
- **ATM:** `atm-machine` 1,752 -> 368 tris (420 budget), with its screen, keypad, slots and service door still separate
  at the ~2 m eye gate. Nine citywide, one at spawn; only sampled corner frontage stations with a real shop wall within
  2.2 m qualify. Shot: `laneA_atm_before_after.png` was never on disk (struck); current state only:
  `laneA_atm_current.png` (the ATM nearest spawn, Natoma corner, screen and keypad visible).
- **Signpost:** 22 kit wayfinding posts at sparse sampled corners. The one pack pass (4,970 -> 151 tris) twisted the
  thin pole and tore its footing at 2 m, so the pack model is rejected rather than budget-raised. The comparison sheet
  `laneA_signpost_before_after.png` was never on disk (struck; the rejected pack model is not reshot). Current state
  only: `laneA_signpost_current.png` (the kit post nearest spawn, Jessie St corner).
- **Tower light:** skipped, zero placed. `buildProps` receives paths/streets but no construction/event pocket data, and
  the source is a 0.4 m industrial stack; no invented construction district or curbside placement.
- **Jersey / traffic barrier:** place-only, existing 56 / 112-triangle bakes unchanged. Five jerseys and eight traffic
  barriers sit on sparse corner aprons, square to the kerb, outside medians and mission keep-outs. The before/after
  shots `laneA_jersey_before_after.png` / `laneA_barrier_before_after.png` were never on disk (struck). Current state
  only: `laneA_jersey_current.png` (Harrison St apron), `laneA_barrier_current.png` (New Montgomery St kerb).
- **Measured spawn:** the previous section's pre-Lane-A median was 285 draws / 710,529 tris / 38 asset textures; this
  cold production load was 267 / 663,955 / 38 with SELFTEST PASS and no page errors (whole-frame counts vary with
  traffic). Only the ATM among these kinds was visible, so their direct spawn delta is +1 draw / +368 tris / +0 textures.
  `npm run build` and `node tools/check` pass. Shot: `laneA_final_spawn.png` (recaptured later, cold production load
  at spawn, no page errors; the draw/tri numbers above are from the original run, not from this recapture).
## Deciduous tree LOD hysteresis
- **Greenery stream (`src/world/props.js`):** oak/sycamore/elm now keep `it._far` across restreams. Near -> far only beyond
  70 m; far -> near only inside 55 m; between those distances the previous geometry stays. A newly streamed tree in the
  band starts near. Other species, caps, sorting, placement, kit geometry and triangle accounting are unchanged.
- **Measured path:** a 113 m out-and-back sprint through the old 60 m ring logged near -> far starting at 70.5 m and
  far -> near at 54.3 m; 1 near + 3 far trees held state in the band outbound, then 2 near + 4 far on return. The five
  run shots named here originally were never on disk; recaptured on the merged build as stops of a ~126 m out-and-back
  sprint up 2nd St: `treelod_01_start.png` (spawn; renamed from `_01_before` because nothing pre-change is shown),
  `treelod_02_oldring.png` (63 m out, first 60 m restream), `treelod_03_outbound.png` (126 m), `treelod_04_return_oldring.png`
  (76 m back), `treelod_05_return.png` (13 m). They show street trees along the route at each stop; a still frame cannot
  prove no tree snapped, so the hysteresis evidence remains the logged 70.5 / 54.3 m transitions above.
- **Verified:** `npm run build`, `node tools/check` OK. Cold key 0 before: PASS, 292 draws / 679,672 tris / 38 asset
  textures. After, 3 runs: PASS, 282 / 291 / 286 draws, 718,943 / 724,866 / 719,616 tris, 38 textures; >=25,134 tris
  headroom to 750k, no page errors. Draw/triangle variation includes normal traffic/crowd noise; the change adds no draws
  or textures.

## Wave merge (layout + USDCraft Lane A + tree LOD), 2026-12-03
- **Merged on `main`:** `fix/layout-embarcadero` (`41084a3`) -> `fix/usdc-lane-a` (`955ad4f`) -> `fix/tree-lod-pop`
  (`fbb089d`), merge commits `e9dacaf`, `51b29d5`, `4b27459`. DONE.md conflicts kept all three sections.
- **Optional tracks, merged after the sections above:** `fix/usdc-hydrant-kit` (`3bd9dd6`, merge `f787366`) — pack hydrant failed the 2 m eye gate, kit hydrant ships; `fix/layout-g4-embarcadero` (`fc0e9f3`, merge `0b95c25`) — wide same-name medians are one divided street (160 dual edges / 8,112 m, 40,705 m2 median asphalt on street Y, 0 inner slabs), navmesh regen 85,478 regions. After both: band-audit junction-edge hex **670 m2**, band hex 9,799 m2; key-0 self-test `ok:true`, no SELFTEST FAIL, 59.9 fps, no page errors (`wave_g4_key0.png`).
- **Combined verification after the last merge:** `npm run build` OK; `node tools/check` OK (1,101 kerbed corners,
  30,367 sidewalk pieces, 124 dual edges, 1,612/1,614 offered turns); `band-audit` `hexWithin1mOfLaneEdgeAtJunctions`
  **2,440 -> 810 m2**, all band hex **17,655 -> 11,668 m2**, carriageway hex **3,075 -> 3,073 m2**, dual inner slab
  **0 m2**; cold key 0 `ok:true`, 59.9 fps, no page errors, 38 asset textures (shot `wave_final_key0.png`).
- **Still open:** 810 m2 junction-edge hex citywide; G4 wide same-name medians (Embarcadero 32.3 / 25.9 m gaps, King
  16.0 m) need a navmesh-aware slab pass; towerlight blocked on real construction/event data; Lane B/C untouched.

## Cable car collider measured from its own mesh
- **Before (src/world/cablecar.js):** one hand-sized cuboid, half-extents 1.25 x 1.4 x 4.3 centred 1.6 m up, i.e. x
  +-1.25, y 0.20-3.00, z +-4.30. The baked mesh (measured from its vertices; the bake was already centred, wheels on
  y = 0) is 3.038 x 3.180 x 8.382 m: x +-1.519, y 0-3.180, z +-4.191. Delta: **0.269 m short of each running board**
  (and a 0.20 m gap under the box), **0.109 m proud of each end**, 0.18 m short of the roof. Peds.hitCheck already
  struck with the mesh footprint (tpl.size, +-1.519 x +-4.191), so a person and a car met two different volumes.
- **Measured shape:** per material, the painted shell `ccBody` reaches |x| 1.30; the only things outboard of it are the
  running boards `ccStep` (|x| 1.519, y 0.31-0.36, z +-4.0) and their dark edge strip (|x| 1.42, y 0.363). Everything
  above 0.363 m stays within |x| 1.30 (roof, poles, body).
- **Now:** `collisionBoxes()` derives the volume from the baked vertices, no hand numbers: body half-width = the
  `ccBody` vertices' max |x|; board top = highest vertex outboard of that; one box = the bounding box of every vertex
  at or below the board top, the other = every vertex above it (stacked, no seam). Result: **low box x +-1.519,
  y 0-0.363, z +-4.191; high box x +-1.300, y 0.363-3.180, z -4.191..4.171.** Footprint from above = 3.038 x 8.382 =
  `tpl.size`, the rectangle hitCheck uses, so car and person meet the same volume. Same groups (G.CAR vs ALL); no
  rendering change (material, DoubleSide, geometry untouched).
- **Proof keys (?test=1, positions only, in cablecar.js; PageUp/PageDown because the mantle keys use Home):** `PageUp` puts the player in the parked muscle car at rest
  18 m ahead in the tram's lane facing it; `Shift+PageUp` 4.2 m off its right side, 6 m ahead of its centre, facing its
  flank; `PageDown` the founder 2.1 m right of its centre line 6.5 m ahead (outside the 1.9 m it brakes for); `Shift+PageDown`
  2.6 m right, 2.5 m ahead, facing its side. Each waits for the tram to cruise at 5.5 m/s. Test-only lines:
  TRAMCONTACT (first Rapier contact point per car, tram-local, plus `meshGap` = how far the drawn mesh reaches past the
  contact along the normal, from 5 rays cast onto the baked geometry; > 0 collider short, < 0 proud), TRAMPED
  (founder struck: centre's distance to the footprint and to the nearest drawn surface, 24 rays), TRAMSIDE (closest
  the founder got to its centre line while alongside).
- **Measured, old box (temporarily swapped back) vs now** (all `tools/shots/`):
  - car into nose: contact at z 4.300, `meshGap` **-0.159 m** (stopped 16 cm short of the drawn nose) ->
    z 4.191, **-0.038 m**. `cc_before_nose.png`, `cc_after_nose.png`.
  - car into flank: contact at x 1.250 (y 0.49) with the running board 0.269 m further out (`meshGapBoards` **+0.269**:
    the car's chassis, 0.26 m up, sat inside the drawn board) -> contact on the board edge x 1.519, `meshGap`
    **-0.003**, `meshGapBoards` **0.000**. `cc_before_flank.png`, `cc_after_flank.png`.
  - founder walking into its side as it rolls past (2 runs each): held at 1.760 m from the centre line and knocked
    (`kind: knock`, 0.241 m inside the strike footprint, which the old box let them reach) -> held at **1.839 m** both
    runs (board 1.519 + capsule 0.30 + controller offset 0.02), not knocked; the tram rolls by.
    `cc_before_pedside_1.png`/`_2`, `cc_after_pedside_1.png`/`_2`.
  - founder stepping into its path: old box, 2 strikes in 5 runs at 0.231 / 0.239 m from the footprint and 0.421 m
    from the nearest drawn surface at 0.33 m (`cc_before_ped_2.png`, `cc_before_ped_5.png`); now, 1 strike in 7 runs
    at **0.300 m** from the footprint (= hitCheck's body radius) and **0.300 m** from the drawn fender at 0.33 m, i.e.
    the body touching the mesh, 0.436 m at hip height where the open platform is set back (`cc_after_ped_6.png`). The
    other runs the tram braked in time (it brakes for people in its lane) and nobody was struck: this case is
    timing-dependent, not deterministic.
- **Known near-fit, not hidden:** the boards are two runs (outboard vertices at z 1.22..4.00 and -4.00..-3.05, from
  the vertex list); the low box spans the 4.3 m between them, so there the collider stands 0.22 m out from the drawn
  side below 0.363 m (TRAMSIDE: founder
  centre 0.62 m from the nearest drawn surface, body 0.32 m). Its front/rear corners beyond the board ends are up to
  0.19-0.21 m proud at board height (nose run `meshGapBoards` -0.19; a fire truck in the self-test run touched that
  corner with -0.209). Splitting the low box per board would remove these, but then the footprint stops being the
  rectangle hitCheck tests; kept one rectangle so car and person agree. Traffic queued beside it touches the low-box
  corners at < 0.6 m/s (bus, fire truck seen); not measured on the old box.
- **Behaviour change:** walking into the moving tram's side no longer knocks you aside; you stop against the
  running boards (the controller holds you 0.02 m outside hitCheck's strike zone). Strikes come from its ends.
- **Verified:** `npm run build`, `node tools/check` ok; key 0 self-test twice (`cc_selftest_1.png`, `_2`): no
  SELFTEST FAIL lines (that covers the <= 300 draws / 750k tris / 60 textures budgets; the PASS numbers go to
  console.log, which the harness does not capture, so I have no draw/tri counts for this branch), 59.9 fps, no page
  errors. The bursts are 1280x720 chase views: 0.1-0.3 m differences are not readable by eye in them; the numbers
  above are the evidence.

## Evidence truth-up (2026-12-03, `fix/done-evidence`)
Twelve shots cited in the layout G1, Lane A and tree LOD sections did not exist under `tools/shots/`. No code changed;
every shot below was taken on the merged build (`npm run build`, then a scratch Playwright driver outside the repo, using
`?test=1` founder teleports / test camera for staging, except `laneA_final_spawn.png`, a cold production load via
`tools/screenshot`). Each was checked by eye. Self-test (key 0) on this build: PASS on 2 of 3 runs; one run had a single
`ped_sole` 0.161 m failure, not reproduced.
- **Recaptured, current state:** `laneA_final_spawn.png`; `treelod_01_start.png` (was `_01_before`),
  `treelod_02_oldring.png`, `treelod_03_outbound.png`, `treelod_04_return_oldring.png`, `treelod_05_return.png` (run
  stops only, see that section).
- **Struck, replaced by a current-state shot (the before state no longer exists in the build, so it is not faked):**
  `layout_embarcadero_before.png` + `_after.png` -> `layout_embarcadero_current_topcam.png`;
  `laneA_atm_before_after.png` -> `laneA_atm_current.png`; `laneA_signpost_before_after.png` ->
  `laneA_signpost_current.png`; `laneA_jersey_before_after.png` -> `laneA_jersey_current.png`;
  `laneA_barrier_before_after.png` -> `laneA_barrier_current.png`.

## Wave merge: cable car collider, mantle safety, evidence truth-up, 2026-12-03
- **Merged on `main`:** `fix/cablecar-collider` (`a420d7c`, merge `bfb7c04`) -> `fix/mantle-safe` (`6393d35`,
  merge `658b87d`) -> `fix/done-evidence` (`2fce766`, merge `8ed9cb6`). DONE.md tail conflicts kept both sides. A
  follow-up commit `dedf996` rebinds the cable car proof keys from Home/End to PageUp/PageDown — both tracks had
  bound Home, and two handlers on one key would have corrupted later evidence runs.
- **Cable car collider (src/world/cablecar.js):** collider now derived from the baked vertices, not a hand box:
  low box x ±1.519 / y 0-0.363 / z ±4.191 (out to the running boards), high box x ±1.300 / y 0.363-3.180 (body,
  roof, poles), stacked with no seam; footprint = baked.size = tpl.size, so cars and Peds.hitCheck strike one
  volume. Measured old box vs mesh: 0.269 m inside each running board, 0.109 m proud of each end. Car contact
  now within 0.038-0.003 m of the drawn surface (was 0.159 m short at the nose, 0.269 m inside at the flank).
  Known near-fit, documented not hidden: the low box spans the 4.3 m between the two running-board runs (0.22 m
  proud there below board height) and its corners stand 0.19-0.21 m proud; splitting per board would break the
  rectangle Peds.hitCheck shares, so it was kept. Behaviour change: walking into the moving tram's side now stops
  at the boards instead of knocking you aside. DoubleSide rendering untouched — the collider fix was not hidden
  behind it.
- **Mantle (src/entities/founder.js):** the pull-up no longer uses raw kinematic teleports. Start requires a
  capsule-overlap-free landing spot; every step is `kcc.computeColliderMovement` with the walking filter (cars
  are obstacles); the path lifts before it steps, catch-up is capped at 0.12 m/step and the climb must land within
  0.15 s + 0.1 s or the founder lets go (airborne, no coyote jump). G.CAR is excluded from mantle faces and tops:
  `MANTLE_MASK = STATIC|WALK|PROP` — the old "mantle onto the parked car hood" claim is retired. A/B: old build
  ended 0.095 m inside a prop collider on the tight bike-by-wall case; new build 0.000 m in every run; clean bike
  dock and bench still mantle (feet = top + 0.02 controller skin). Coyote 110 ms, buffer 100 ms, held 0.629 m /
  tap 0.491 m, sprint-kerb 5.37 m unchanged old vs new. Honest gaps: the let-go path never triggered in-game (no
  scene found where the capsule fit passes but the controller blocks); the moving-car case was not tested (parked
  car only); a held jump can still leave the founder resting on a car collider's shoulder via the pre-existing
  "held up mid-fall = grounded" rule, unchanged here.
- **Evidence truth-up:** all 12 cited-but-missing shots were addressed — current-state recaptures
  (`treelod_01_start` … `_05_return`, `laneA_final_spawn`) and struck before/after pairs replaced by honest
  current-state shots (`layout_embarcadero_current_topcam`, `laneA_{atm,signpost,jersey,barrier}_current`). No
  before-state was faked; the two limits are written in the Evidence truth-up section (a still cannot prove LOD
  hysteresis; the top-cam is current state, not a before/after).
- **Combined verification after the last merge:** `npm run build` OK; `node tools/check` OK (1,101 kerbed
  corners, 30,367 sidewalk pieces, 124 dual edges, 1,612/1,614 offered turns, navmesh 86,634 regions
  re-checked); cold key-0 self-test `ok:true`, no SELFTEST FAIL, 59.9 fps, 3 hitches, no page errors
  (`wave_final_key0.png`). Caps hold: the wave adds no textures and no meshes; the collider change adds one
  collider, the mantle adds no assets.
- **Still open / untouched by this wave:** `vehicle.js` ambulance overlays (`withVanMarkings`) — deliberately not
  parallel-edited, still open; G4 wide same-name medians closed
  (`fix/layout-g4-embarcadero`, merged after this section: 160 dual edges, median fill on street Y); hydrant eye gate closed
  (`fix/usdc-hydrant-kit`, merged after this section: pack rejected at 2 m, kit hydrant ships); the wagon-size stills are not proof of LOD hysteresis (original logged 70.5/54.3 m
  transitions remain the evidence); traffic queued beside the tram can touch the low-box corners at <0.6 m/s.

## USDCRAFT hydrant eye gate: pack rejected, kit hydrant ships
- **Gate (bake rule 2):** new test key End stands a camera at eye height (1.6 m) 2 m along the sidewalk from the
  nearest hydrant (Shift+End 1 m, Alt+End back to the player camera; camera/positions only). The pack bake
  (9,648 -> 219 tris, 240 budget) melts there: the body reads as a flat plank, the side ports and bonnet flange are
  grey shards rather than rings, the steamer port is a box fused to the barrel. That is the thin/open class in rule 1,
  and rule 3 says no second budget pass, so the kind goes to kit like the trash can and signpost.
- **Change:** `hydrant` dropped from `MODELS` in `src/world/packprops.js` (and its unused enamel colour rule), so
  props.js's `pack.geos[k] || kit[k]` draws the existing kit hydrant (kit.js, 144 tris: barrel, dome, through-port,
  base flange). Placement, MAX, KIND_R, colliders and knock list untouched; no textures; one InstancedMesh either way,
  so draws are unchanged. The fire-hydrant GLB is no longer fetched or baked at load.
- **Kit's own flaws, honestly:** it is a plain toy hydrant: one stub port, no distinct steamer cap, no chains, fatter
  than the source. But every part is a clean separate shape at 1-2 m, which the pack is not.
- **Measured (cold dist, ?test=1, key 0 at the settled spawn):** hydrants drawn at spawn 7 of 529 placed (the
  InstancedMesh is not frustum-culled), 7 x 219 = 1,533 -> 7 x 144 = 1,008 tris (-525, deterministic). Whole-frame
  counts swing far more with traffic/peds: before 285 / 285 / 288 / 283 draws, 702,016 / 717,520 / 710,140 / 706,908
  tris; after 274 / 285 / 286 / 290 / 285 draws, 668,070 / 697,037 / 709,634 / 749,803 / 721,641 tris, all PASS, 38
  asset textures both. One further after run hit `SELFTEST FAIL budget_triangles: 756771 vs <= 750000` (288 draws):
  spawn-variance headroom, not this change (which can only remove triangles); spawn tris headroom stays thin.
- **Shots:** `tools/shots/hydrant_pack_2m.png`, `hydrant_kit_2m.png`, `hydrant_pack_1m.png`, `hydrant_kit_1m.png`,
  crops side by side `hydrant_pack_vs_kit_2m.png` / `_1m.png` (same hydrant, same camera). `npm run build`,
  `node tools/check` ok.

## G4: wide same-name medians are one divided street (The Embarcadero, King St) (`fix/layout-g4-embarcadero`)
- **Defect (G4):** `band.js dualInner` only joined same-name halves less than `MEDIAN_MIN` (7.2 m) apart, so the
  Embarcadero and King St medians kept a sidewalk slab, kerb furniture and kerbside walk line on both facing edges, and
  no median fill. Measured on the shipped build (scratch probe over `sidewalkPieces`, facing side of each example):
  Embarcadero way `283512618` at (409.24, -941.72), gap 32.28 m: **43 facing slab pieces** on the edge (7 within 10 m),
  0 median quads; way `24335490` at (697.02, -605.69), gap 25.92 m: **42** (6); King St way `397270779` at
  (669.70, 915.24), gap 15.96 m: **36** (5). After: **0 / 0 / 0** facing pieces, `isInner` true, 5 / 6 / 6 median
  quads within 6 m of each point, quad corners on street Y 2.99-3.14 / 3.05-3.10 / 4.56-4.99 m.
- **Rule (band.js `dividedPair`, data only: names, `oneway`, polylines, OSM way id, footprints):** a same-name pair
  abreast and `MEDIAN_MIN`..`MEDIAN_MAX` (40 m) apart is one divided street when both are one-way, travel opposed
  (dot < -0.9), each has the other on the driver's left (right-hand traffic), they are different OSM ways, and no
  building footprint lies between the kerb lines. A survey of every same-name abreast pair >= 7.2 m apart (search out
  to 150 m) finds only four streets: The Embarcadero (7.3-32.3 m) and King St (12.3-18.7 m) pass; **4th St** (8.2-8.8 m,
  both ways run the same direction: a fork by the ramps) and **South Park** (24-25 m, ONE OSM way `8916553` looping
  round the park) stay excluded. Cross streets sharing a name are never abreast nor anti-parallel; a U-shaped nose
  is still dropped by corners.js's same-name rule; a G1 through continuation is end to end, never abreast. No pair
  exists between 32.3 and 150 m, so `MEDIAN_MAX` bounds the search, it selects nothing. `RoadNet` edges now carry
  `osm` (streets.json `osm_way`), nothing else new.
- **Consumer fixes that came with it:** (1) the partner's foot point may fall up to 2.5 m past a segment end (clamped):
  a polyline bend left one 4 m slab alone in each example's median (s 130 of `283512618`); (2) unnamed ways are no
  longer paired (two freeway ramps by the Bay Bridge approach lost node `293625602`'s corners when one ramp end read as
  a median); (3) each edge's two ends are also sampled for the fill only, so the median asphalt reaches the node;
  (4) a wide median keeps its junction nose corner kerb (`isWideMedian`, corners.js); a narrow one still does not.
  Narrow duals alone (rules 1-3, `MEDIAN_MAX` set below `MEDIAN_MIN`): 124 -> 125 edges, 5,984 -> 6,139 m.
- **Median fill on the street's Y (it was y = 0 and never drawn):** `fillRoadJoins` took `groundY`'s fallback 0 for
  every median vertex (the physics query pipeline is not built yet when it runs), so all 982 pre-G4 median triangles
  lay ~3 m under the terrain. Now each quad corner carries the street's Y from streets.json, raised to the city ground
  (city.js `ground.all`, rayed per collider) where that is higher; quads are cut into <= 4 m strips across, and each
  corner is lifted by the largest terrain bulge over the triangles it belongs to + 1 cm (the 32 m median showed the
  terrain through in a zigzag otherwise). Console: `[streets] median fill: 6506 triangles ... terrain - street y p01
  -1.956 p50 0.031 p99 0.393 m, 12460 of 19170 vertices raised to the terrain, 348 with no ground within 2.5 m; terrain
  over a flat triangle p50 0.000 p90 0.027 p99 0.119 max 0.239 m`. Drawing only, in the roads mesh (no draw call).
- **Ped navmesh:** new rule `medianClear` (tools/navmesh.mjs): no walkable cell on median asphalt outside a crossing
  corridor; tools/check re-judges sampled cells against it (`band.js inMedian`). Regenerated: regions **86,634 ->
  85,478**, walkable **963,191 -> 945,253 m2**, walk-graph coverage **99.92 -> 99.86 %**.
- **band-audit, before -> after.** The surface raster did not count the drawn median strips as asphalt, so a dual's
  median band read as hex; it now does (`--no-median` gives the old reading). Same audit script on both builds:
  | metric | before | after |
  |---|---|---|
  | `cornergap hexWithin1mOfLaneEdgeAtJunctions_m2` | 682 (810 old reading) | **670** (863 old reading) |
  | `surface band.hex` | 9,907 (11,668 old) | **9,799** (16,978 old) |
  | `surface bandAtJunctions.hex` | 2,079 | **2,025** |
  | `hexwhere band.junction` / `band.midStreet` | 1,662 / 379 | **1,613 / 370** |
  | `surface carriageway.hex` / deeper than 1 m | 3,073 / 1,898 | 3,073 / 1,898 |
  | `dual innerEdges` / `innerEdgeLength_m` | 124 / 5,984 | **160 / 8,112** |
  | `dual medianQuads` / `medianArea_m2` | 491 / 5,687 | **1,032 / 40,705** |
  | `dual innerSlabPieces` / `medianHexAfter_m2` | 0 / 0 | 0 / 0 |
  | `walk kerb samples` (median-side kerb lines dropped) | 48,309 | 47,416 (inBand 0.977, onRoad 0.016 both) |
  The old-reading rise (810 -> 863, 11,668 -> 16,978) is the uncovered median band the strips now draw over.
- **`node tools/check`: green before and after.** Kerbed corners **1,101 -> 1,104**; sidewalk pieces **30,367 ->
  29,805**, slab **346,774 -> 340,665 m2** (slab floor lowered 345,000 -> 338,000: the 6,109 m2 are the median slabs);
  dual edges 124 / 5,984 m -> **160 / 8,112 m**, median asphalt 5,687 -> 40,705 m2, none on a carriageway; joints
  2,283 / 2,392 closed -> **2,246 / 2,297 (95 median sides skipped: they end with no sidewalk by design)**; turns
  1,612 / 1,614 drivable (2 withheld) and 2,243 / 3,339 arcs >= 7 m unchanged; navmesh 86,634 -> 85,478 regions.
- **Budget / self-test (cold `?test=1`, key 0):** after PASS x3: draws 278 / 294 / 281, triangles 677,285 /
  729,004 / 700,964, 38 asset textures; before (same session) 284 / 281 / 289, 765,298 (that run FAILED
  budget_triangles) / 693,590 / 715,023, 38. Spawn-view spread, not the medians (they are off screen there). No page
  errors. `npm run build` OK.
- **Shots (cold `?test=1`, scratch Playwright driver staging only through `window.__game`: founder teleport to the
  median midpoint and a `testCam` 26 m up / 38 m back along the street, or straight down):**
  `tools/shots/g4_{before,after}_{emb_mission,emb_howard,king}_{oblique,top}.png` (12 files). Before: lamps, kerbs,
  bins and a kerbside row on both facing edges, pink terrain between. After: those are gone and the median is asphalt.
  The pink barrier band in the Howard pair is the map-edge glow (bounds.js), present in both.
- **Still open:** (a) a saw-tooth of terrain along the median's kerb lines where the GLB road ribbon's edge zigzags
  inside RoadNet's carriageway edge (visible identically in `g4_before_emb_mission_top.png`; the facing slab used to
  hide part of it); (b) a tapering terrain sliver along one King St half north-west of the example (in
  `g4_after_king_oblique.png`): not traced yet; (c) the medians are now plain
  asphalt: the real Embarcadero / King St medians carry light-rail track and platforms, which the map data here does
  not describe; (d) 670 m2 of junction-edge hex remains citywide; (e) 348 median vertices found no ground within
  2.5 m and stay on the street's Y.

## Code review fixes on the wave (`fix/review-wave`, 2026-12-03)
`/code-review 443cca3..main` raised 3 important + 5 nit findings; all eight fixed and measured.
- **Median drawn twice (band.js):** both halves of a pair emitted quads over the same strip, and since G4 lifted each
  copy separately onto the terrain they lay mm-cm apart and z-fought. Quads are now tagged with the owning half
  (lower edge id); `dedupeMedian` keeps the owner's and a non-owner quad only where its centre is in no owner quad.
  Median asphalt 40,705 -> **20,791 m2** (the old figure counted the strip twice), `medianHexAfter_m2` 0. Pure
  one-side ownership left holes (band hex 9,799 -> 10,162 m2), so the fill-in rule stays: band hex **9,831**
  (+32 vs before the fix), junction-edge hex **685** (+15) — small slivers where a non-owner quad's centre was
  covered but an edge was not; accepted against a whole-median z-fight.
- **Median lifted onto non-terrain meshes (streetmesh.js, city.js):** the lift rayed `ground.all` (terrain + roads +
  every city mesh) and kept the highest hit within 2.5 m, uncapped. Now `ground.terrain` only, the hit nearest the
  street's Y (`realGround(..., nearest)`), and at most `MED_LIFT_MAX` 1.0 m over the street Y.
- **Mantle refused crowned tops (founder.js):** the free-space capsule sat ~4 cm over one down-ray's top. The top is
  now the highest of 7 samples across the capsule footprint that are within `MANTLE_CROWN` 0.12 m of the centre's
  (a higher one, e.g. a back rail, is still an obstacle the free-space test refuses). Head-block let-go now tests only
  in the purely vertical phase; the catch timeout still lets go if the top is never reached.
- **Nits:** End hydrant key guards a null `nearestEdge`; cable car key JSDoc says PageUp/PageDown and Shift is
  captured at the key press for both keys; navmesh cell corners also refuse median asphalt (regenerated: 85,473
  regions, 945,220 m2, coverage 99.86 %); tools/check slab floor 338,000 -> 340,000 m2 (measured 340,665) and a
  joint is skipped as a median side only if its whole last 4 m is inner (median sides skipped 95 -> 28; joints
  2,270 / 2,364 closed, the 94 open are under the 5 % gate — 43 more counted than before, the joints the old one-point
  test hid).
- **Measured:** `npm run build`, `node tools/check` OK; band-audit as above; key-0 self-test ok, 59.9 fps, no page
  errors (`review_key0.png`). Mantle, this build: Home x3 bench `up` feet 8.589 (top 8.569), Home x4 ledge `up` feet
  8.613 (top 8.593), max overlap 0.000 m both (`review_mantle_h3.png`, `_h4.png`); Shift+Home tight ledge never starts,
  0.000 m (`review_mantle_tight.png`). Home x1 with a standing jump lands on the dock's lower step first and never
  mantles — identical on `main` (A/B), so not this change.
