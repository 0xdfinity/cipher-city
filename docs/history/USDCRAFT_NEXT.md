# USDCraft next — San Silicon street / heist

Pack = bake + InstancedMesh (`packprops.js`); kit = density fallback.
Caps: ≤60 textures, ≤300 draws, ≤750k tris. One lane / one kind per agent turn.
Mark **Done** here and in `DONE.md` when a kind ships.

## Bake rules (read before any packprops change)

The bake is a meat grinder: voxel cluster + hard tri cap + textures → name-guessed vertex colours.
Cursed looks mean thin parts fused or roles smeared — not a broken GLB.

1. **Triage by silhouette, not by “we have a GLB.”**
   - Chunky → bake (lamp, jersey, EV, mailbox body, traffic light).
   - Thin / open / chained → **kit or skip** (hydrant ports/chains, trash slats, vending bottles, fused bench legs).
2. **Eye gate at ~2 m before Done.** Ports, legs, and caps must read as separate shapes. Budget notes alone don’t ship.
3. **Don’t “fix” a melt by only raising the budget.** One bake pass; if it still melts, kit that kind (trash pattern) and move on.
4. **When baking:** start with a fine cell; coarsen only while the silhouette holds. Prefer separate role parts (body / metal / glass) before merge so colours don’t smear.
5. **Placement:** new kinds sparse; don’t re-density the whole city in the same pass. Prefer place-only for already-baked jersey/barrier before new GLBs.
6. **Near vs kit:** far LOD may stay kit; near pack only if the close shot actually looks better than kit.

## Lane A — sidewalk (do first)

| Asset | Kind key | Place | Status |
|---|---|---|---|
| ev-charging-station | ev | kerb / furniture band, sparse | **Done** 2026-12-03: 10,823 -> 224 tris, ~1 in 25 meter slots, faces the kerb lane |
| vending-machine | vending | frontage / plazas | **Done** 2026-12-03: 48,614 -> 866 tris (bottles skipped, 4 mm cell), ~1 in 12 frontage slots, back to the shop wall; plazas not yet |
| atm-machine | atm | corners near “bank” / shop fronts | **Done** 2026-12-03: 1,752 -> 368 tris, 9 citywide / 1 at spawn; corner frontage slots require a shop wall within 2.2 m |
| street-sign-post | signpost | wayfinding; parody plates OK | **Done (kit)** 2026-12-03: 22 citywide / 0 at spawn; pack 4,970 -> 151 tris twisted the pole and tore the foot at 2 m, so rejected |
| signal-tower-light | towerlight | construction / event pockets only | **Skip** 2026-12-03: 0; buildProps receives paths/streets, no construction/event sites; do not invent a district for this 0.4 m industrial stack |
| jersey-barrier / traffic-barrier | jersey / barrier | already baked — place for runoff / closures | **Done (place-only)** 2026-12-03: 56 / 112 tris unchanged, 5 jerseys + 8 barriers at sparse corner aprons, 0 at spawn |
| fire-hydrant | hydrant | unchanged (529 citywide, 7 drawn at spawn) | **Done (kit)** 2026-12-03: pack 9,648 -> 219 tris failed the 2 m eye gate (plank-flat body, side ports and bonnet flange as grey shards, boxy steamer port); kit hydrant (144 tris) now draws. `hydrant_pack_2m.png` vs `hydrant_kit_2m.png` (+ `_1m`, `hydrant_pack_vs_kit_2m.png`) |

## Lane B — gates (HQ / lab / transit)

boom-barrier-gate · flap-barrier-gate · turnstile — garage HQ + lab entries, not citywide spam.

| Asset | Status |
|---|---|
| boom-barrier-gate | open |
| flap-barrier-gate | open |
| turnstile | open |

## Lane C — dock / steal set dressing

HQ apron / warehouse lots only (not every sidewalk).

| Asset | Status |
|---|---|
| forklift | open |
| pallet-jack | open |
| hand-truck | open |
| platform-truck | open |
| pallet-rack | open |
| battery-rack | open |
| corrugated-parcel-box | open |
| autonomous-mobile-robot | open |

## Skip outdoors

desks, monitors, servers, safes, wi-fi — HQ interiors later.
Food cart / bus shelter / news boxes: no pack twin → stay kit.
