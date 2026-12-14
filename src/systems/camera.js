// Third-person spring-arm camera: sphere-cast so it never enters walls (pitch rises instead of collapsing),
// on-foot orbit, two damped driving cams (chase / low chase), dialogue two-shot, brief decaying shake.
import * as THREE from 'three';
import { phys, G, groups, ALL, rayToi } from '../core/physics.js';
import { TUNE } from '../core/config.js';
import { input } from '../core/input.js';
import { settings } from '../core/settings.js';
import { clamp, damp, angDiff } from '../utils/math.js';

const _pivot = new THREE.Vector3(), _dir = new THREE.Vector3(), _want = new THREE.Vector3(), _look = new THREE.Vector3(), _fwd = new THREE.Vector3();
const CAST_FILTER = groups(ALL, G.STATIC | G.CAR);

export class CameraRig {
  constructor(camera) {
    this.cam = camera;
    this.yaw = 0; this.pitch = 0.12;
    this.dist = TUNE.camDist; this.curDist = TUNE.camDist;
    this.driveCam = 0;
    this.shakeT = 0; this.shakeAmp = 0;
    this.pos = new THREE.Vector3();
    this.ball = null; this.fov = 62; this.inited = false;
  }
  // positive movementX turns the view right (yaw decreases with our forward = (sin, cos) convention)
  static yawDelta(dx) { return -dx * TUNE.mouseSens; }
  // ease the view toward a world point (e.g. the next objective after a conversation)
  turnToward(x, z, from) { this.yawGoal = Math.atan2(x - from.x, z - from.z); }
  shake(amp, dur = 0.3) {
    if (settings.reducedMotion) { this.shakeAmp = 0; this.shakeT = 0; return; } // reduced motion: never shake
    this.shakeAmp = Math.max(this.shakeAmp, amp); this.shakeT = Math.min(0.3, Math.max(this.shakeT, dur));
  }

  castArm(px, py, pz, dx, dy, dz, maxLen) {
    const R = phys.R;
    if (!this.ball) this.ball = new R.Ball(TUNE.camProbe);
    const hit = phys.world.castShape({ x: px, y: py, z: pz }, { x: 0, y: 0, z: 0, w: 1 }, { x: dx, y: dy, z: dz }, this.ball, 0, maxLen, true, undefined, CAST_FILTER, this.exclude || undefined);
    return hit ? hit.time_of_impact ?? hit.toi ?? hit.timeOfImpact ?? maxLen : maxLen;
  }

  update(dt, target, ctx) {
    // ctx: { mode:'foot'|'drive'|'talk', heading, speed, other }
    const sens = TUNE.mouseSens;
    this.yaw += CameraRig.yawDelta(input.mouseDX);
    if (this.yawGoal !== undefined && ctx.mode === 'foot') {
      const d = angDiff(this.yaw, this.yawGoal);
      this.yaw += d * (1 - Math.exp(-5 * dt));
      if (Math.abs(d) < 0.02 || Math.abs(input.mouseDX) > 2) this.yawGoal = undefined;
    }
    this.pitch = clamp(this.pitch + input.mouseDY * sens, -0.35, 1.1);
    if (ctx.mode === 'drive') {
      // auto-align behind the car heading when not looking around
      if (Math.abs(input.mouseDX) < 0.5) this.yaw += angDiff(this.yaw, ctx.heading) * (1 - Math.exp(-3.2 * dt));
      const low = this.driveCam === 1;
      const want = low ? 0.06 : 0.16;
      if (Math.abs(input.mouseDY) < 0.5) this.pitch = damp(this.pitch, want, 2.5, dt);
      this.dist = low ? 5.0 : 7.6;
      const fovT = 62 + clamp(ctx.speed / 40, 0, 1) * 13;
      this.fov = damp(this.fov, fovT, 3, dt);
      _pivot.set(target.x, target.y + (low ? 1.15 : 1.6), target.z);
    } else if (ctx.mode === 'talk' && ctx.other) {
      // over-the-shoulder two-shot
      const o = ctx.other;
      const ang = Math.atan2(o.x - target.x, o.z - target.z);
      this.yaw += angDiff(this.yaw, ang - 0.38) * (1 - Math.exp(-5 * dt));
      this.pitch = damp(this.pitch, 0.08, 4, dt);
      this.dist = 2.6;
      this.fov = damp(this.fov, 50, 4, dt);
      _pivot.set(target.x, target.y + 1.62, target.z);
    } else {
      this.dist = TUNE.camDist;
      this.fov = damp(this.fov, 62, 3, dt);
      _pivot.set(target.x, target.y + TUNE.camHeight, target.z);
    }
    // keep the arm's pivot out of nearby walls so a ball cast along a wall doesn't collapse to zero
    for (const [ax, az] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const t = rayToi(_pivot.x, _pivot.y, _pivot.z, ax, 0, az, 0.45, G.STATIC);
      if (t >= 0) { _pivot.x -= ax * (0.45 - t); _pivot.z -= az * (0.45 - t); }
    }
    // spring arm
    const cp = Math.cos(this.pitch);
    _dir.set(-Math.sin(this.yaw) * cp, Math.sin(this.pitch), -Math.cos(this.yaw) * cp);
    let len = this.castArm(_pivot.x, _pivot.y, _pivot.z, _dir.x, _dir.y, _dir.z, this.dist);
    if (len < TUNE.camMinDist) {
      // swing the arm off the wall first (small yaw offsets, eased), then elevate a little; never flip overhead
      let best = { len, yo: 0, po: 0 };
      for (const [yo, po] of [[0.3, 0], [-0.3, 0], [0.6, 0.1], [-0.6, 0.1], [0, 0.2], [0, 0.4]]) {
        const p = this.pitch + po, c2 = Math.cos(p), y = this.yaw + yo;
        const l = this.castArm(_pivot.x, _pivot.y, _pivot.z, -Math.sin(y) * c2, Math.sin(p), -Math.cos(y) * c2, this.dist);
        if (l > best.len + 0.2) best = { len: l, yo, po };
        if (l >= TUNE.camMinDist + 0.5) break;
      }
      if (best.yo || best.po) {
        this.yaw += best.yo * (1 - Math.exp(-6 * dt));
        const p = this.pitch + best.po, c2 = Math.cos(p), y = this.yaw + best.yo;
        _dir.set(-Math.sin(y) * c2, Math.sin(p), -Math.cos(y) * c2);
        len = best.len;
      }
    }
    // arm shortens instantly, lengthens smoothly
    this.curDist = len < this.curDist ? len : damp(this.curDist, len, 4, dt);
    if (!this.inited) { this.curDist = len; this.inited = true; }
    _want.copy(_pivot).addScaledVector(_dir, Math.max(0.3, this.curDist - 0.05));
    if (ctx.mode === 'drive') this.pos.lerp(_want, 1 - Math.exp(-14 * dt)); else this.pos.copy(_want);
    if (this.pos.distanceTo(_want) > 6) this.pos.copy(_want);
    _look.copy(_pivot);
    if (ctx.mode === 'drive') _look.addScaledVector(_fwd.set(Math.sin(ctx.heading), 0, Math.cos(ctx.heading)), 3);
    this.cam.position.copy(this.pos);
    if (this.shakeT > 0 && !settings.reducedMotion) {
      this.shakeT -= dt;
      const a = this.shakeAmp * Math.max(0, this.shakeT / 0.3);
      this.cam.position.x += (Math.random() - 0.5) * a; this.cam.position.y += (Math.random() - 0.5) * a;
      if (this.shakeT <= 0) this.shakeAmp = 0;
    }
    this.cam.lookAt(_look);
    if (Math.abs(this.cam.fov - this.fov) > 0.05) { this.cam.fov = this.fov; this.cam.updateProjectionMatrix(); }
  }
}
