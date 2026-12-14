// Cartoon hit reaction shared by pedestrians and mission characters: a kinematic flight (no ragdoll physics to blow
// up) — launched, backflip and spin through the air, splat against a wall if one is in the way, one bounce, lie flat,
// get back up. Also the sideways dive people make to get out of a car's path.
//
// A second path (opts.runover) covers a fast car striking someone dead-on rather than clipping them: instead of a
// clean launch over the rooftops, the body is scooped onto the bonnet for a beat, tossed low, skids along the road
// on its front, lies longer and gets up shakily. It is still a kinematic cartoon, not ragdoll physics.

// Launch velocity for a person struck by a car moving at (lvx, lvz) m/s, speed sp: far more than the car's own
// speed, a random sideways kick so they leave the car's path, and a high arc. At 15 m/s: ~2.3 s airborne, ~45 m.
export function launchVelocity(lvx, lvz, sp) {
  const l = Math.hypot(lvx, lvz) || 1, fx = lvx / l, fz = lvz / l;
  const fwd = Math.max(sp * 1.4, 9), side = (Math.random() < 0.5 ? -1 : 1) * sp * (0.2 + Math.random() * 0.25);
  return { vx: fx * fwd - fz * side, vy: Math.min(14, 5 + sp * 0.4), vz: fz * fwd + fx * side, spin: 8 + sp * 0.4 };
}

// A hit reads as "run over" (not a glancing launch) when the car is quick and the body is near the centre of its
// swept path. Outside the lateral window the old launch/dodge still applies: a side clip flicks someone away, it
// does not scoop them under the car.
export const RUNOVER_MIN_SPEED = 6; // m/s
export const RUNOVER_LAT_FRAC = 0.55; // fraction of the car's half width (car side + body radius)

/** Whether a contact at speed sp, lateral offset lat (m), half width hw (m) should use the run-over beat. */
export function isRunoverHit(sp, lat, hw) {
  return sp >= RUNOVER_MIN_SPEED && Math.abs(lat) <= hw * RUNOVER_LAT_FRAC;
}

// Fold over the bonnet while the scoop carries the body: leaning forward past flat onto the front, not a backflip.
const SCOOP_PITCH = 1.15;

export class HitReaction {
  /**
   * Args:
   *   v: {vx, vy, vz} launch velocity (m/s); spin: backflip rate (rad/s, negative leans forward for a dive);
   *   downT: seconds lying down before getting up; dive: a dive (face-down, no flip, no twist).
   *   opts.runover: {speed, dirX, dirZ} opts into the scoop -> low air -> scrape beat. speed is the car's speed
   *   (m/s) and (dirX, dirZ) its unit travel direction at impact; v is ignored for a run-over.
   */
  constructor(v, spin, downT, dive = false, opts = null) {
    this.spin = spin; this.downT = downT; this.dive = dive;
    this.phase = 'air'; this.t = 0; this.bounced = false; this.tumble = 0; this.upT = 0.45;
    this.twist = dive ? 0 : (Math.random() - 0.5) * 9; // spin about the vertical too, for a cartwheeling tumble
    this.splat = false;
    this.runover = !!(opts && opts.runover);
    if (this.runover) {
      const sp = (this.carSpeed = opts.speed ?? RUNOVER_MIN_SPEED);
      this.carDir = { x: opts.dirX, z: opts.dirZ };
      // carried with the car for a short beat, then a low toss; all speeds scale with the impact
      this.phase = 'scoop'; this.vx = 0; this.vy = 0; this.vz = 0;
      this.scoopT = 0.12 + sp * 0.006; // 8 m/s: ~0.17 s, 20 m/s: ~0.24 s
      this.tossFwd = sp * (0.55 + Math.random() * 0.1);
      this.tossVy = 1.4 + sp * 0.1; // low arc: 8 m/s tops out ~1.1 m, 20 m/s ~1.5 m (vs ~7 m for a launch)
      this.scrapeT = 0;
      this.downT = 1.8 + sp * 0.06; // 8 m/s: ~2.3 s, 20 m/s: ~3.0 s on the ground
      this.upT = 0.55 + sp * 0.01; // shaky get-up, longer than the 0.45 s of a clean landing
    } else {
      this.vx = v.vx; this.vy = v.vy; this.vz = v.vz;
    }
  }

  /**
   * Advances the flight one step. pos {x, y, z} (feet) is updated in place. groundAt(x, z, nearY) returns the ground
   * height or null; blocked(x, z) is true inside a building. Returns the yaw change this step (twist).
   */
  step(dt, pos, groundAt, blocked) {
    this.t += dt;
    if (!this.origin) { this.origin = { x: pos.x, z: pos.z }; this.originY = pos.y; }
    if (this.runover) return this.stepRunover(dt, pos, groundAt, blocked);
    if (this.phase !== 'air') {
      if (this.phase === 'down' && this.t > this.downT) { this.phase = 'up'; this.t = 0; }
      else if (this.phase === 'up' && this.t > this.upT) this.phase = 'done';
      return 0;
    }
    this.vy -= 9.81 * dt;
    let nx = pos.x + this.vx * dt, nz = pos.z + this.vz * dt;
    // cartoon splat: hitting a building stops them dead against it, then they slide down the wall
    if (blocked(nx, nz)) { this.vx = 0; this.vz = 0; this.splat = true; nx = pos.x; nz = pos.z; this.vy = Math.min(this.vy, 0); }
    let ny = pos.y + this.vy * dt;
    this.tumble -= this.spin * dt;
    if (this.dive) this.tumble = Math.min(this.tumble, Math.PI / 2); // lean into a dive, no flip
    const gy = groundAt(nx, nz, pos.y);
    // safety: no ground found under them for 4 s (off the map, a gap in the ground mesh) ends the flight where they
    // are, so nobody falls through the world
    if (gy === null && this.t > 4) { this.phase = 'down'; this.t = 0; this.dist = Math.hypot(nx - this.origin.x, nz - this.origin.z); }
    if (gy !== null && ny <= gy && this.vy < 0) {
      ny = gy;
      if (!this.bounced && this.vy < -3) { this.bounced = true; this.vy *= -0.35; this.vx *= 0.5; this.vz *= 0.5; } // one bounce
      else { this.phase = 'down'; this.t = 0; this.dist = Math.hypot(nx - this.origin.x, nz - this.origin.z); }
    }
    pos.x = nx; pos.y = ny; pos.z = nz;
    this.peakY = Math.max(this.peakY ?? ny, ny); this.originY ??= ny;
    return this.twist * dt;
  }

  /**
   * The run-over beat: scoop (carried on the bonnet, low) -> air (short low toss, forward tumble) -> scrape (skid
   * flat along the road, friction bleeding the slide) -> down (lie longer) -> up (shaky). Tuned off carSpeed so the
   * difference between a slow-ish and a fast strike is visible in distance, height and down time.
   */
  stepRunover(dt, pos, groundAt, blocked) {
    if (this.phase === 'scoop') {
      // short stick to the car: move with its travel, lifting the feet toward the bonnet while the body folds over
      const k = Math.min(1, this.t / this.scoopT);
      let nx = pos.x + this.carDir.x * this.carSpeed * 0.9 * dt;
      let nz = pos.z + this.carDir.z * this.carSpeed * 0.9 * dt;
      if (blocked(nx, nz)) { nx = pos.x; nz = pos.z; }
      const gy = groundAt(nx, nz, pos.y) ?? pos.y;
      const lift = 0.28 + this.carSpeed * 0.02; // 8 m/s: ~0.44 m, 20 m/s: ~0.68 m
      pos.x = nx; pos.z = nz; pos.y = gy + lift * Math.sin(k * Math.PI * 0.5);
      this.peakY = Math.max(this.peakY ?? pos.y, pos.y);
      if (this.t >= this.scoopT) {
        // off the bonnet: a low forward toss with a small sideways kick, slower than the car (it drives out from under)
        const side = (Math.random() < 0.5 ? -1 : 1) * this.carSpeed * 0.12 * (0.2 + Math.random() * 0.25);
        this.phase = 'air'; this.t = 0;
        this.vx = this.carDir.x * this.tossFwd - this.carDir.z * side;
        this.vz = this.carDir.z * this.tossFwd + this.carDir.x * side;
        this.vy = this.tossVy;
        this.tumble = SCOOP_PITCH; // carries the fold forward instead of resetting upright
        this.spin = 1.1; // slow forward roll into the skid
      }
      return 0;
    }
    if (this.phase === 'air') {
      this.vy -= 9.81 * dt;
      let nx = pos.x + this.vx * dt, nz = pos.z + this.vz * dt;
      if (blocked(nx, nz)) { this.vx = 0; this.vz = 0; this.splat = true; nx = pos.x; nz = pos.z; this.vy = Math.min(this.vy, 0); }
      let ny = pos.y + this.vy * dt;
      this.tumble += this.spin * dt; // forward, so the body arrives face-down for the skid
      const gy = groundAt(nx, nz, pos.y);
      if (gy === null && this.t > 4) { this.phase = 'down'; this.t = 0; }
      if (gy !== null && ny <= gy && this.vy < 0) {
        ny = gy;
        // no bounce: the body lands into a skid instead of springing off the tarmac
        this.phase = 'scrape'; this.t = 0; this.scrapeT = 0;
      }
      pos.x = nx; pos.y = ny; pos.z = nz;
      this.peakY = Math.max(this.peakY ?? ny, ny);
      return 0;
    }
    if (this.phase === 'scrape') {
      // friction bleeds the slide; the body stays on the road surface (skid) and can still be stopped by a wall
      const decay = Math.exp(-dt / 0.55);
      this.vx *= decay; this.vz *= decay;
      let nx = pos.x + this.vx * dt, nz = pos.z + this.vz * dt;
      if (blocked(nx, nz)) { this.vx = 0; this.vz = 0; nx = pos.x; nz = pos.z; }
      const gy = groundAt(nx, nz, pos.y);
      pos.x = nx; pos.z = nz; if (gy !== null) pos.y = gy;
      this.scrapeT += dt;
      if (Math.hypot(this.vx, this.vz) < 1.2 || this.scrapeT > 1.6 || this.splat) {
        this.phase = 'down'; this.t = 0;
        this.dist = Math.hypot(pos.x - this.origin.x, pos.z - this.origin.z);
      }
      return 0;
    }
    if (this.phase === 'down' && this.t > this.downT) { this.phase = 'up'; this.t = 0; }
    else if (this.phase === 'up' && this.t > this.upT) this.phase = 'done';
    return 0;
  }

  get done() { return this.phase === 'done'; }

  // Body pitch for the pose: tumbling in the air, flat while down (face-down after a dive, on the back after a
  // launch), swinging back upright while getting up. A run-over folds over the bonnet, lands face-down, skids flat
  // and gets up with a shaky sway (see roll()).
  pitch() {
    if (this.runover) {
      if (this.phase === 'scoop') return SCOOP_PITCH * Math.min(1, this.t / 0.09);
      if (this.phase === 'air') return Math.min(Math.PI / 2, this.tumble);
      const flat = Math.PI / 2;
      if (this.phase === 'down' || this.phase === 'scrape') return flat;
      if (this.phase === 'up') {
        const sway = Math.sin(this.t * 22) * 0.07 * Math.max(0, 1 - this.t / this.upT);
        return flat * Math.max(0, 1 - this.t / this.upT) + sway;
      }
      return 0;
    }
    const flat = this.dive ? Math.PI / 2 : -Math.PI / 2;
    if (this.phase === 'air') return this.splat ? flat * 0.5 : this.tumble;
    if (this.phase === 'down') return flat;
    return this.phase === 'up' ? flat * (1 - Math.min(1, this.t / 0.45)) : 0;
  }

  // Light roll while the body skids on its front, and a wobble while it pushes itself up (run-over only; a launch
  // stays on the plain pitch).
  roll() {
    if (!this.runover) return 0;
    if (this.phase === 'scrape') return Math.sin(this.scrapeT * 16) * 0.16 * Math.max(0, 1 - this.scrapeT / 1.6);
    if (this.phase === 'up') return Math.sin(this.t * 20) * 0.1 * Math.max(0, 1 - this.t / this.upT);
    return 0;
  }
}
