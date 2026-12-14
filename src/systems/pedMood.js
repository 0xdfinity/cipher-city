// Per-neighbourhood pedestrian motion decks (world/district.js supplies the tags). Every clip is a Rocketbox
// motion base name; both `f-` and `m-` variants exist for every entry (tools/check proves it). Entries carry a
// weight so a "sparingly" tag (a lone cheer or dance outside a bar) stays rarer than standing and chatting.
//
// Decks are greedy: the first tag present in LOITER_DECKS/STOP_DECKS wins (`downtown` and `default` are fallbacks
// for a block with no stronger use). No clips are preloaded here: Avatar.setIdle lazy-loads one motion GLB the
// first time a person actually uses it, exactly as it already did for the sex idle.
//
// clip ids are built as `${sex}-${base}` at pick time. Avoid sex-asymmetric bases (e.g. `cell-phone-talk-01`
// exists only for m): every base below was checked against both `f-` and `m-` GLBs.

// Longer standing pools. Loiterers hold these while they stand at a storefront or a park edge.
export const LOITER_DECKS = {
  // Business frontage: paperwork, a phone check, a work call.
  office: [
    ['documents-idle', 3],
    ['documents-check', 2],
    ['cell-phone-textmessage', 2],
    ['gestic-talk-neutral-01', 2],
    ['gestic-listen-neutral-01', 1.5],
    ['gestic-talk-cool', 1],
  ],
  // Bars, clubs, restaurants: mostly standing with a drink or talking, with the party clips kept rare.
  nightlife: [
    ['drink-idle', 3],
    ['gestic-talk-excited-01', 2],
    ['gestic-laugh-low', 2],
    ['cell-phone-textmessage', 1.5],
    ['gestic-talk-cool', 1.5],
    ['drink-drinking', 0.8],
    ['cheer-01', 0.4],
    ['claphands-01', 0.35],
    ['dancing-cool', 0.3],
  ],
  // Park edge / plaza: relaxed standing, looking around, headphones on. (Seated clips exist in the pack but
  // would sit a person on air: no bench anchor is wired, so they are deliberately not used.)
  park: [
    ['gestic-listen-relaxed-01', 2.5],
    ['idle-look-around-02', 2],
    ['idle-shake-leg-01', 1.5],
    ['headphones-idle', 1.5],
    ['gestic-talk-relaxed-01', 1.5],
    ['idle-neutral-02', 1],
  ],
  // A stop / station frontage: waiting, checking a phone, shifting from foot to foot.
  transit: [
    ['idle-look-around-01', 2.5],
    ['cell-phone-textmessage', 2.5],
    ['idle-shake-leg-01', 1.5],
    ['gestic-listen-neutral-01', 1.5],
    ['idle-cough-01', 0.8],
    ['gestic-talk-relaxed-01', 1],
  ],
  // The old storefront/default pool: phone, talk, listen.
  default: [
    ['cell-phone-textmessage', 2.5],
    ['gestic-talk-neutral-01', 2],
    ['gestic-listen-neutral-01', 2],
    ['gestic-talk-relaxed-01', 1.5],
    ['idle-neutral-02', 1],
    ['idle-look-around-01', 1],
  ],
  // Downtown sidewalk with no stronger use: still busier than the fringe, more phones and looking about.
  downtown: [
    ['cell-phone-textmessage', 2.5],
    ['gestic-talk-neutral-01', 1.5],
    ['idle-look-around-01', 1.5],
    ['gestic-listen-neutral-01', 1.5],
    ['gestic-talk-relaxed-01', 1],
  ],
  // Quiet residential street: looking around, a cough, shifting weight.
  residential: [
    ['idle-look-around-02', 2.5],
    ['idle-shake-leg-01', 1.5],
    ['idle-cough-01', 1.5],
    ['gestic-talk-relaxed-01', 1.5],
    ['idle-neutral-02', 1],
  ],
};

// Short non-walk upper-body idles a walker can drop into after standing still for a moment, then blend straight
// back to Walk_Loop when they move (the idle weight already follows planar speed). Never chosen while moving.
export const STOP_DECKS = {
  office: [
    ['cell-phone-textmessage', 2.5],
    ['documents-idle', 2],
    ['idle-look-around-02', 1.5],
    ['idle-cough-01', 0.8],
  ],
  nightlife: [
    ['cell-phone-textmessage', 2],
    ['gestic-talk-relaxed-01', 1.5],
    ['idle-look-around-01', 1.5],
    ['gestic-laugh-low', 0.8],
  ],
  park: [
    ['idle-look-around-03', 2.5],
    ['idle-shake-leg-01', 1.5],
    ['headphones-idle', 1.5],
    ['idle-cough-01', 1],
  ],
  transit: [
    ['idle-look-around-01', 2],
    ['cell-phone-textmessage', 2],
    ['idle-shake-leg-01', 1.5],
    ['idle-cough-01', 1],
  ],
  default: [
    ['idle-look-around-01', 2],
    ['cell-phone-textmessage', 2],
    ['idle-cough-01', 1.2],
    ['idle-shake-leg-01', 1],
  ],
  downtown: [
    ['idle-look-around-01', 2],
    ['cell-phone-textmessage', 2],
    ['idle-cough-01', 1],
    ['idle-shake-leg-01', 1],
  ],
  residential: [
    ['idle-look-around-02', 2.5],
    ['idle-cough-01', 1.5],
    ['idle-shake-leg-01', 1.5],
  ],
};

// Weighted pick, with a deterministic `rand` injectable for tests. `tags` is districtAt().tags.
function pickFrom(decks, tags, rand) {
  let pool = null;
  for (const t of tags || []) { if (decks[t]) { pool = decks[t]; break; } }
  if (!pool) pool = decks.default;
  let total = 0;
  for (const [, w] of pool) total += w;
  let r = rand() * total;
  for (const [base, w] of pool) { if ((r -= w) <= 0) return base; }
  return pool[pool.length - 1][0];
}

/** A loiter idle clip id for a person of `sex` ('f' | 'm') in a region tagged `tags`. */
export function pickLoiter(tags, sex, rand = Math.random) {
  return `${sex}-${pickFrom(LOITER_DECKS, tags, rand)}`;
}

/** A standing-still idle clip id for a walker of `sex` in a region tagged `tags`. */
export function pickStopIdle(tags, sex, rand = Math.random) {
  return `${sex}-${pickFrom(STOP_DECKS, tags, rand)}`;
}
