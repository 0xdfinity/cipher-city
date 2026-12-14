// Tech-Twitter archetype NPCs (Rocketbox avatars playing rocketbox-motions talk/gesture clips),
// small floating markers, and the GPU loot pickup.
import * as THREE from 'three';
import { Avatar, emoteClip } from './avatar.js';
import { makeContactShadow } from './shadowblob.js';
import { loadGLTF } from '../core/assets.js';
import { toonifyObject } from '../core/toon.js';
import { phys, G, groups, ALL, groundY } from '../core/physics.js';
import { settings } from '../core/settings.js';

const markerGeo = new THREE.OctahedronGeometry(0.16, 0);
// Shared dark inverted hull behind every marker: BackSide + a 1.4x scale draws only the silhouette, so the
// bright gem keeps a contrast ring over pale facades and blown-out sky. Depth-tested like the gem itself
// (it cannot show through a wall) and texture-free; one extra draw call per visible marker.
const markerOutlineMat = new THREE.MeshBasicMaterial({ color: 0x171426, side: THREE.BackSide });
// 1.25 keeps the gem above the bloom threshold but not so far over it that the glow swallows the outline.
export const MARKER_GLOW = 1.25;
export function makeMarker(color = 0xB6F03C) {
  const m = new THREE.Mesh(markerGeo, new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(MARKER_GLOW) }));
  const outline = new THREE.Mesh(markerGeo, markerOutlineMat);
  outline.scale.setScalar(1.4);
  m.add(outline);
  m.userData.outline = outline;
  m.scale.y = 1.5;
  m.userData.marker = true;
  return m;
}

function labelSprite(text, color = '#3EE6FF') {
  const c = document.createElement('canvas'); c.width = 512; c.height = 96;
  const g = c.getContext('2d');
  g.font = '600 44px Rajdhani, sans-serif';
  const w = Math.min(500, g.measureText(text).width + 36);
  g.fillStyle = 'rgba(29,27,58,0.78)'; g.fillRect((512 - w) / 2, 14, w, 64);
  g.fillStyle = color; g.fillRect((512 - w) / 2, 14, 5, 64);
  g.fillStyle = '#FFF4E0'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, 256, 47);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: true, transparent: true, sizeAttenuation: false }));
  s.scale.set(0.2, 0.0375, 1);
  return s;
}

export class NPC {
  static async create(scene, def, x, z, yaw) {
    const n = new NPC();
    n.def = def;
    n.avatar = await Avatar.create(def.avatar, { tint: def.tint || null });
    await n.avatar.setIdle(def.idle);
    n.group = new THREE.Group();
    n.group.add(n.avatar.root, makeContactShadow(0.8, 0.8));
    const gy = groundY(x, z, 300) ?? 5;
    n.group.position.set(x, gy, z);
    n.group.rotation.y = yaw;
    n.baseYaw = yaw;
    n.label = labelSprite(def.name, def.color);
    n.label.position.y = 2.25;
    n.group.add(n.label);
    n.marker = makeMarker(0xB6F03C);
    n.marker.position.y = 2.6;
    n.group.add(n.marker);
    n.marker.visible = false;
    scene.add(n.group);
    // A capsule in the PED group: nothing on foot is blocked by it (the founder bumping them is Peds.crowd: nudged
    // aside, they walk back), and it isn't solid to cars (a car strike launches them: Peds.hitCheck -> react).
    // It was a fixed PROP body, so the founder stopped dead against them like a wall.
    const R = phys.R;
    n.body = phys.world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(x, gy + 0.9, z));
    phys.world.createCollider(R.ColliderDesc.capsule(0.6, 0.28).setCollisionGroups(groups(G.PED, ALL & ~G.CAR)), n.body);
    n.talkT = 0; n.facing = yaw; n.home = { x, z };
    n.sex = def.avatar.includes('female') ? 'f' : 'm';
    return n;
  }
  get pos() { return this.group.position; }

  // Struck by a car: fly (HitReaction), and get back up where they land — or back at their post if that's a road or
  // a building. The mission's objective target is this.pos, so it follows them.
  react(hr, yaw) {
    if (this.reacting || this.talking) return;
    this.reacting = hr; this.facing = yaw;
  }

  stepReaction(dt) {
    const r = this.reacting, p = this.group.position, net = NPC.net;
    const pos = { x: p.x, y: p.y, z: p.z };
    this.facing += r.step(Math.min(dt, 0.05), pos, (x, z, y) => groundY(x, z, y + 3, 40), (x, z) => !!net && net.insideBuilding(x, z, 0.2));
    p.set(pos.x, pos.y, pos.z);
    this.group.rotation.y = this.facing;
    this.avatar.root.rotation.x = r.pitch();
    // a run-over adds a light roll while the body skids and a wobble while it pushes itself up (crowd peds get this
    // from PedView; mission characters pose themselves here)
    this.avatar.root.rotation.z = r.roll();
    this.avatar.updateLoco(0, dt);
    if (!r.done) return;
    this.reacting = null; this.avatar.root.rotation.x = 0; this.avatar.root.rotation.z = 0;
    // back up: dust off / shake it out (a car), or an annoyed beat (knocked down on foot); maybe a line (Peds.hitCheck)
    const byCar = r.kind === 'car' || r.runover;
    this.gotUp = r.runover ? 'runover' : r.kind || 'shove';
    this.emote(byCar ? 'recover' : 'annoyed', 2.2);
    if (net && (net.rowClearance(p.x, p.z) < 0.3 || net.insideBuilding(p.x, p.z, 0.3))) p.set(this.home.x, groundY(this.home.x, this.home.z, 300) ?? p.y, this.home.z);
    this.body.setTranslation({ x: p.x, y: p.y + 0.9, z: p.z }, true);
  }

  // A gameplay gesture (avatar.js emoteClip mood) for `secs`, unless mid-dialogue (the talk clips own the body then).
  emote(mood, secs) {
    if (this.talking || this.reacting) return;
    this.avatar.emote(emoteClip(mood, this.sex), secs);
  }

  // A car about to pass through where they stand (Peds.hitCheck near-miss): a quick step of `dist` m out of its
  // path (0: flinch in place) and a nervous gesture; they walk back to their spot after. Never airborne.
  dodge(dx, dz, dist) {
    if (this.reacting || this.talking) return false;
    if (dist > 0) this.push = { x: (dx * dist) / 0.15, z: (dz * dist) / 0.15 };
    this.emote('nervous', 2);
    return true;
  }

  // Bumped by the founder (Peds.crowd): a push (m/s) that moves them aside and decays over ~0.15 s.
  shove(x, z) {
    this.push = this.push || { x: 0, z: 0 };
    this.push.x += x; this.push.z += z;
    const l = Math.hypot(this.push.x, this.push.z);
    if (l > 4) { this.push.x *= 4 / l; this.push.z *= 4 / l; }
  }

  // Moves them by any push, then walks them back to their spot once it's spent. Returns their walking speed.
  stepPush(dt) {
    const p = this.group.position, net = NPC.net;
    let vx = 0, vz = 0;
    if (this.push) {
      vx = this.push.x; vz = this.push.z;
      const k = Math.exp(-dt / 0.15); this.push.x *= k; this.push.z *= k;
      if (Math.hypot(this.push.x, this.push.z) < 0.05) this.push = null;
    } else {
      const hx = this.home.x - p.x, hz = this.home.z - p.z, hd = Math.hypot(hx, hz);
      // only from a nudge (a few metres); after a car launch they get up where they land, as before
      if (hd > 0.15 && hd < 6) { const sp = Math.min(1.2, hd * 3); vx = (hx / hd) * sp; vz = (hz / hd) * sp; }
    }
    const sp = Math.hypot(vx, vz);
    if (sp < 1e-3) return 0;
    const nx = p.x + vx * dt, nz = p.z + vz * dt;
    if (net && net.insideBuilding(nx, nz, 0.3)) { this.push = null; return 0; } // never into a wall
    p.set(nx, groundY(nx, nz, p.y + 2, 4) ?? p.y, nz);
    this.body.setTranslation({ x: nx, y: p.y + 0.9, z: nz }, true);
    return this.push ? 0 : sp; // stagger in place while shoved; walk when heading home
  }

  update(dt, founderPos, talking) {
    if (this.reacting) { this.stepReaction(dt); return; }
    const walk = talking ? 0 : this.stepPush(Math.min(dt, 0.05));
    const p = this.group.position;
    const d = Math.hypot(founderPos.x - p.x, founderPos.z - p.z);
    // walking back to their spot: face the way they walk; otherwise turn toward the founder when close
    const want = walk > 0.2 ? Math.atan2(this.home.x - p.x, this.home.z - p.z) : d < 7 ? Math.atan2(founderPos.x - p.x, founderPos.z - p.z) : this.baseYaw;
    let diff = want - this.facing; while (diff > Math.PI) diff -= Math.PI * 2; while (diff < -Math.PI) diff += Math.PI * 2;
    this.facing += diff * Math.min(1, dt * 4);
    this.group.rotation.y = this.facing;
    // mid-dialogue: their own talk clip first, then every 3-4.5 s another talking gesture for their sex, so a long
    // conversation isn't one looping clip
    if (talking && !this.talking) { this.avatar.playGesture(this.def.talk); this.talkT = 3 + Math.random() * 1.5; }
    else if (talking && (this.talkT -= dt) <= 0) { this.avatar.playGesture(emoteClip('talk', this.sex)); this.talkT = 3 + Math.random() * 1.5; }
    if (!talking && this.talking) this.avatar.playGesture(null, false);
    this.talking = talking;
    this.avatar.tickGesture(dt);
    const show = d < 85;
    if (this.avatar.root.visible !== show) this.avatar.root.visible = show;
    if (show) this.avatar.updateLoco(walk, dt);
    this.label.visible = d < 16;
    // Reduced motion keeps the marker steady: the bob/spin is decoration, not information.
    if (!settings.reducedMotion) {
      this.marker.position.y = 2.6 + Math.sin(performance.now() * 0.004) * 0.08;
      this.marker.rotation.y += dt * 2;
    }
  }
}

let gpuProto = null;
async function makeGPU() {
  if (!gpuProto) {
    const g = await loadGLTF('gpu/graphics-card-light.glb');
    gpuProto = g.scene;
    toonifyObject(gpuProto, { rim: true });
    gpuProto.traverse((o) => {
      if (o.isMesh && /light_strip|rgb/i.test(o.name)) { o.material = o.material.clone(); o.material.emissive = new THREE.Color(0x3EE6FF); o.material.emissiveIntensity = 2.5; o.userData.rgb = true; }
    });
  }
  const obj = gpuProto.clone(true);
  obj.scale.setScalar(2.2);
  return obj;
}

// A GPU pickup: glowing card on a pallet, bobbing, with fans spinning.
export class Loot {
  static async create(scene, x, z, { pallet = true } = {}) {
    const l = new Loot();
    l.group = new THREE.Group();
    const gy = groundY(x, z, 300) ?? 5;
    l.group.position.set(x, gy, z);
    if (pallet) {
      const pg = await loadGLTF('usdcraft-props/pallet.glb').catch(() => null);
      if (pg) { const p = pg.scene.clone(true); toonifyObject(p); l.group.add(p); }
      const crate = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.55, 0.7), new THREE.MeshLambertMaterial({ color: 0xC9A85C }));
      toonifyObject(crate); crate.position.y = 0.42; crate.castShadow = true; l.group.add(crate);
    }
    l.card = await makeGPU();
    l.card.position.y = pallet ? 1.0 : 0.6;
    l.group.add(l.card);
    l.marker = makeMarker(0x3EE6FF); l.marker.position.y = 1.75; l.group.add(l.marker);
    l.group.add(makeContactShadow(1.3, 1.1));
    scene.add(l.group);
    l.taken = false; l.t = Math.random() * 5;
    return l;
  }
  get pos() { return this.group.position; }
  update(dt) {
    if (this.taken) return;
    this.t += dt;
    this.card.rotation.y += dt * 0.9;
    this.card.position.y = (this.card.userData.baseY ??= this.card.position.y) + Math.sin(this.t * 2.2) * 0.06;
    this.card.traverse((o) => { if (/fan.*rotor/i.test(o.name)) o.rotation.y += dt * 20; if (o.userData.rgb) o.material.emissive.setHSL((this.t * 0.2) % 1, 0.9, 0.55); });
    if (!settings.reducedMotion) this.marker.position.y = 1.75 + Math.sin(this.t * 3) * 0.07;
  }
  take() {
    this.taken = true;
    // pop: quick scale-up then vanish
    const g = this.card; let t = 0;
    const tick = () => { t += 0.016; g.scale.setScalar(2.2 * (1 + t * 3)); g.position.y += 0.05; if (t < 0.18) requestAnimationFrame(tick); else this.group.visible = false; };
    tick();
  }
  respawn() { this.taken = false; this.group.visible = true; this.card.scale.setScalar(2.2); }
}
