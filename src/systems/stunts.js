// Stunt readouts for the player's car: drift feet and hangtime (seconds with all four wheels off the ground).
//
// Pure state, no Three.js or DOM: feedback.js feeds it physics samples and the drift feet the guide already
// measures, and hud.js draws the view it returns. Airborne state is derived here from the wheel contacts the
// Rapier vehicle controller reports, with its own hysteresis, so it does not lean on the vehicle's contact-shadow
// timer (whose reset rules serve the shadow, not a stopwatch).

/** Airtime below this never shows: curb hops, speed bumps and a wheel unloading over a crest. */
export const HANG_MIN = 0.4;
/** Wheels must stay down this long before a landing counts. A shorter touch is a graze and the jump goes on. */
export const HANG_TOUCH = 0.05;
/** A car this slow for this long with no wheels down is resting on its body (roof, belly on a kerb), not flying. */
const STILL_SPEED = 0.6;
const STILL_T = 0.25;
/** This long off its wheels (rolling, on its side) voids the jump: a crash is not a stunt. */
const TUMBLE_T = 0.4;
/** Slides shorter than this just fade; longer ones hold their final distance for a moment. */
export const DRIFT_SETTLE_MIN = 20;
/** How long a finished drift or jump holds its result before fading. */
export const SETTLE_HOLD = 1.3;

/**
 * Times one airborne spell of a car from per-step wheel contact samples.
 *
 * Takeoff is the first step with no wheel in contact. Landing is the first step a wheel touches again, but it is
 * only committed once contact has lasted {@link HANG_TOUCH}; a brief graze mid-air (clipping a kerb edge) is folded
 * back into the airtime. The reported time therefore runs from the last contact to the first lasting contact.
 */
export class HangTimer {
  constructor() {
    this.reset();
  }

  /** Forget any jump in progress (car changed, teleported, player got out). */
  reset() {
    this.air = false;
    this.t = 0;
    this.touch = 0;
    this.still = 0;
    this.tumble = 0;
    this.void = false;
  }

  /**
   * Advance one fixed step.
   * @param {number} dt step length, s
   * @param {{ wheels: number, speed: number, upright: boolean }} s wheels in contact, body speed (m/s), and whether
   *   the chassis is the right way up
   * @returns {number | null} the committed airtime on the step a qualifying jump lands, otherwise null
   */
  step(dt, { wheels, speed, upright }) {
    const off = wheels === 0;
    if (!this.air) {
      if (off) {
        this.reset();
        this.air = true;
        this.t = dt;
      }
      return null;
    }
    if (!off) {
      this.touch += dt;
      if (this.touch < HANG_TOUCH) return null;
      const t = this.t, ok = !this.void && t >= HANG_MIN;
      this.reset();
      return ok ? t : null;
    }
    // a graze that did not last: it was part of the flight
    if (this.touch > 0) {
      this.t += this.touch;
      this.touch = 0;
    }
    this.t += dt;
    this.still = speed < STILL_SPEED ? this.still + dt : 0;
    this.tumble = upright ? 0 : this.tumble + dt;
    if (this.still > STILL_T || this.tumble > TUMBLE_T) this.void = true;
    return null;
  }

  /** Seconds airborne so far, once past the display threshold; null while grounded, too short or voided. */
  get live() {
    return this.air && !this.void && this.t >= HANG_MIN ? this.t : null;
  }
}

/**
 * One HUD readout's presentation state: hidden, counting live, or holding a finished result ("settle").
 * Keeps the session best so a result that beats it can say so.
 */
export class Readout {
  /** @param {number} hold seconds a finished result stays up */
  constructor(hold = SETTLE_HOLD) {
    this.hold = hold;
    this.best = 0;
    /** how many results have beaten the session best (lets the caller chime once per record) */
    this.records = 0;
    this.mode = 'off';
    this.value = 0;
    this.isBest = false;
    this.t = 0;
  }

  /** Show a live, still-changing value. */
  live(v) {
    this.mode = 'live';
    this.value = v;
    this.isBest = false;
  }

  /** Hold a finished result; it is a new best only if it beats an earlier one (the first jump is not a record). */
  settle(v) {
    this.isBest = this.best > 0 && v > this.best;
    if (this.isBest) this.records++;
    this.best = Math.max(this.best, v);
    this.mode = 'settle';
    this.value = v;
    this.t = this.hold;
  }

  /** Drop the readout without a result (a voided jump, getting out mid-slide). */
  clear() {
    this.mode = 'off';
    this.isBest = false;
  }

  /** Count the settle hold down. */
  tick(dt) {
    if (this.mode === 'settle' && (this.t -= dt) <= 0) this.mode = 'off';
  }

  /** @returns {{ mode: string, value: number, best: boolean }} */
  view() {
    return { mode: this.mode, value: this.value, best: this.isBest };
  }
}

/**
 * Drift and hangtime readouts for whichever car the player is driving.
 * `step` runs in the fixed physics step (airtime needs step resolution); `frame` runs once per rendered frame.
 */
export class Stunts {
  constructor() {
    this.hangTimer = new HangTimer();
    this.hang = new Readout();
    this.drift = new Readout();
    this.car = null;
    this.lx = 0;
    this.ly = 0;
    this.lz = 0;
    this.lastFt = null;
  }

  /** Drop any jump in progress without a result (car changed, teleported). */
  abortJump() {
    this.hangTimer.reset();
    if (this.hang.mode === 'live') this.hang.clear();
  }

  /**
   * @param {number} dt fixed step, s
   * @param {{ curP: {x:number,y:number,z:number}, curQ: {x:number,z:number}, body: any, wheelsInContact(): number } | null} car
   *   the player's car, or null on foot / on a bike
   */
  step(dt, car) {
    if (car !== this.car) {
      this.car = car;
      this.abortJump();
      if (car) {
        this.lx = car.curP.x;
        this.ly = car.curP.y;
        this.lz = car.curP.z;
      }
    }
    if (!car) return;
    const p = car.curP;
    // a reset or test teleport moves the car metres in one step: whatever jump was running is not a jump any more
    const jump = Math.hypot(p.x - this.lx, p.y - this.ly, p.z - this.lz);
    this.lx = p.x; this.ly = p.y; this.lz = p.z;
    if (jump > 4) {
      this.abortJump();
      return;
    }
    const q = car.curQ, v = car.body.linvel();
    const landed = this.hangTimer.step(dt, {
      wheels: car.wheelsInContact(),
      speed: Math.hypot(v.x, v.y, v.z),
      upright: 1 - 2 * (q.x * q.x + q.z * q.z) > 0.5,
    });
    if (landed !== null) this.hang.settle(landed);
    else if (this.hangTimer.live !== null) this.hang.live(this.hangTimer.live);
    else if (this.hang.mode === 'live') this.hang.clear(); // voided mid-air
  }

  /**
   * @param {number} dt frame time, s
   * @param {number | null} driftFt feet of the slide in progress (Guide.drift), null when not sliding
   */
  frame(dt, driftFt) {
    this.hang.tick(dt);
    this.drift.tick(dt);
    if (driftFt !== null) this.drift.live(driftFt);
    else if (this.lastFt !== null) {
      // the slide just ended: hold a worthwhile result, let a scrap of one go (and getting out is not a finish)
      if (this.lastFt >= DRIFT_SETTLE_MIN && this.car) this.drift.settle(this.lastFt);
      else this.drift.clear();
    }
    this.lastFt = driftFt;
  }
}
