// Street dimensions shared by the road graph and the street band. Its own module (re-exported by roadnet.js) so
// band.js / corners.js don't need roadnet.js at load time: roadnet.js imports corners.js (the junction curves are
// checked against the corner asphalt), and band.js reads WALK_W while it loads.

/** Visual kerb height above road (metres). */
export const CURB = 0.15;
/** Sidewalk ribbon width beyond the carriageway edge (metres). */
export const WALK_W = 3.6;
/**
 * Two streets whose carriageways overlap in plan but lie more than this far apart in height (metres) are on
 * different levels: a kept bridge deck and the street under it (gradeSep.js). Their sidewalks do not trim each other.
 */
export const LEVEL_SEP = 4;
