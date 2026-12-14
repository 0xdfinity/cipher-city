// The pedestrian's view: body, idle/emote animation, contact shadow and the per-frame pose. The simulation
// (steering, kerbs, pushes) lives in sim/ped.js and never touches Three.js scene objects directly.
import * as THREE from 'three';
import { Avatar, emoteClip } from '../entities/avatar.js';
import { makeContactShadow } from '../entities/shadowblob.js';
import { groundY } from '../core/physics.js';
import { TEST_MODE } from '../core/config.js';
import { kerbVisY, kerbVisWatch } from '../sim/kerbstep.js';

// A clothing colour for three in four people: any saturated non-skin clothing pixel is recoloured (Avatar tint, a
// shader uniform: no extra textures or draws). Lime/yellow-green is the founder's hoodie, so it's never used.
const CROWD_HUES = [0.0, 0.04, 0.09, 0.55, 0.6, 0.66, 0.72, 0.8, 0.88, 0.95];
export function crowdTint() {
  if (Math.random() < 0.25) return null;
  const h = CROWD_HUES[Math.floor(Math.random() * CROWD_HUES.length)];
  return { from: 0.5, width: 0.5, to: new THREE.Color().setHSL(h, 0.6, 0.45).getHex(), sat: 0.45 + Math.random() * 0.3, gain: 1.0 };
}

// A pedestrian's identity as a player reads it: body id plus its clothing colour (or 'own' when untinted).
export function lookOf(type, tint) {
  return `${type}:${tint ? tint.to : 'own'}`;
}

// Downloads (and retargets) bodies four at a time instead of one after another.
export async function preloadBodies(types, n = 4) {
  const queue = [...new Set(types)];
  await Promise.all(Array.from({ length: n }, async () => {
    while (queue.length) { const t = queue.shift(); try { await Avatar.preload(t); } catch (e) { console.warn('ped body', t, e); } }
  }));
}

/**
 * Everything a pedestrian needs to be seen: the body, its idle/emote animation, the contact shadow and the group
 * the crowd moves and hides. One instance per simulated Ped (see Ped.create); reskinning swaps the body in place.
 */
export class PedView {
  // Creates the body, starts its idle and adds it (with its contact shadow) to the scene.
  static async create(scene, type, { tint = null, idle, sex = null } = {}) {
    const v = new PedView();
    v.type = type; v.sex = sex;
    v.avatar = await Avatar.create(type, { castShadow: false, tint, crowd: true });
    await v.avatar.setIdle(idle);
    v.group = new THREE.Group();
    v.group.add(v.avatar.root, makeContactShadow(0.8, 0.8));
    scene.add(v.group);
    return v;
  }

  /** A fresh body of `type`, swapped into the same group and shadow. keep() is checked before the swap (a
   *  reskin that became visible while its template loaded is abandoned). Returns whether the body was swapped. */
  async setBody(type, sex, tint, idle, keep = () => true) {
    const av = await Avatar.create(type, { castShadow: false, tint, crowd: true });
    await av.setIdle(idle);
    if (!keep()) { av.dispose(); return false; }
    this.group.remove(this.avatar.root);
    this.avatar.dispose();
    this.group.add(av.root);
    this.avatar = av; this.type = type; this.sex = sex;
    return true;
  }

  setIdle(name) { return this.avatar.setIdle(name); }

  // Plays a gameplay gesture for `secs` seconds: a mood from avatar.js, picked for this person's sex and (when
  // the crowd has tagged them) their neighbourhood, so the same bump reads a little differently by block.
  emote(mood, secs, tags = null) { return this.avatar.emote(emoteClip(mood, this.sex, tags), secs); }

  // Lowest toe in world space, relative to the rig's toe rest: how high the feet are off the ground.
  soleWorldY() { return this.avatar.soleWorldY(); }

  get far() { return this.avatar.far; }
  setFar(far) { this.avatar.setFar(far); }

  get visible() { return this.avatar.root.visible; }
  setVisible(visible) { this.avatar.root.visible = visible; }

  /**
   * Poses the body for this frame from the pedestrian's simulation state (`p`): interpolated position and yaw,
   * hit-reaction pitch, stagger lean, dodge hop, kerb-height easing (kerbVisY) and locomotion blending.
   * stats: the shared KERB telemetry object (sim/ped.js); only sampled in test mode.
   */
  render(p, alpha, dt, stats) {
    const group = this.group;
    group.position.lerpVectors(p.prev, p.cur, alpha);
    const r = p.reacting;
    // hit reaction pose (HitReaction.pitch / roll): tumbling, lying flat, getting up; a run-over adds a light roll
    // while the body skids and a wobble while it pushes itself up
    const pitch = r ? r.pitch() : 0;
    // pitch only the body: the contact shadow (also in the group) must stay flat on the ground
    group.rotation.y = p.yaw;
    this.avatar.root.rotation.x = pitch;
    if (r) { this.avatar.root.rotation.z = r.roll(); this.avatar.updateLoco(0, dt); p.visY = undefined; return; }
    // visual feet: on the surface under the body centre when grounded (a capsule resting on a kerb edge), climbing
    // and stepping down kerbs at walking-step speed rather than in one frame (kerbVisY)
    group.position.y = kerbVisY(p, group.position.y, dt, groundY);
    // stagger lean: in over 0.1 s, springs back over ~0.5 s
    if (p.lean) {
      const L = p.lean, e = L.t < 0.1 ? L.t / 0.1 : Math.exp(-(L.t - 0.1) / 0.18);
      this.avatar.root.rotation.x = L.pitch * e; this.avatar.root.rotation.z = L.roll * e;
    } else this.avatar.root.rotation.z = 0;
    if (p.hop) group.position.y += 0.12 * Math.sin(Math.PI * Math.min(1, p.hop.t / 0.3));
    if (TEST_MODE) kerbVisWatch(p, group.position.y, dt, stats);
    this.avatar.tickGesture(dt);
    this.avatar.updateLoco(p.planar || 0, dt);
  }
}
