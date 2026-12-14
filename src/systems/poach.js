// Series A opposition: the talent war. The moment Dr. Ada Doom joins, a rival lab's poaching van pulls up, she hops in
// for the signing bonus, and it drives her to its offer-signing on the road network. The verb is the BOX-IN: get a car
// in front of the van in its lane and hold it stopped (the van's own lane AI brakes for whatever sits on its path; the
// gauge fills only while YOUR car is the thing stopping it). Ramming does nothing — that was Seed's verb.
// Lose her and she signs, and is poached straight on by the next rival: a new van run from the signing, a fee each time.
import { ZONE } from '../world/band.js';
import { Vehicle } from '../entities/vehicle.js';
import { makeMarker, MARKER_GLOW } from '../entities/npc.js';
import { LaneAI } from './traffic.js';
import { groundY } from '../core/physics.js';
import { MinHeap } from '../utils/heap.js';
import { updateMarkerVisibility } from './markerOcclusion.js';
import { settings } from '../core/settings.js';

// Rival labs, in the order they poach her. Parody names only (tools/check bans the real ones).
const RIVALS = [
  { name: 'ClosedAI', perk: 'free kombucha and a closed-source hug', color: 0xFF5A5F, paint: 0xF7F3E8 },
  { name: 'MisAnthropic', perk: 'a nap pod and a constitution to read in it', color: 0xF2C14E, paint: 0xE3A9A0 },
  { name: 'ShallowBrain', perk: 'a Go board and unlimited reinforcement', color: 0x3EE6FF, paint: 0xA9C4D9 },
  { name: 'Hallucinity', perk: 'a butler who answers before you ask. Confidently', color: 0x9B6BFF, paint: 0x3A3A55 },
];

export const BOX_TIME = 2.5;    // seconds the van must be held stopped by your car
const ROUTE_MIN = 340, ROUTE_MAX = 520; // road distance to each signing (m)
const SIGN_R = 14;              // van this close to the signing corner: she signs

// Shortest legal road distance (one-ways respected) from every node to `goal`, or from `start` to every node when
// `forward`. MinHeap (utils/heap.js); the drivable network is a few thousand nodes.
function dijkstra(net, src, forward) {
  const dist = new Map([[src, 0]]), heap = new MinHeap();
  heap.push(0, src);
  while (heap.size) {
    const [d, n] = heap.pop();
    if (d > (dist.get(n) ?? Infinity)) continue;
    for (const e of net.adj.get(n) || []) {
      const o = e.from === n ? e.to : e.from;
      // forward: may we drive n -> o? backward (distance TO src): may we drive o -> n?
      if (e.oneway && (forward ? e.from !== n : e.from !== o)) continue;
      const nd = d + e.len;
      if (nd < (dist.get(o) ?? Infinity)) { dist.set(o, nd); heap.push(nd, o); }
    }
  }
  return dist;
}

export class Poach {
  constructor(missions) { this.M = missions; this.g = missions.g; this.van = null; this.zone = null; this.rival = 0; }

  get rivalDef() { return RIVALS[this.rival % RIVALS.length]; }

  // A road network that always turns toward the signing: the van's LaneAI asks it for the next street at every junction.
  navTo(goal) {
    const net = this.g.net, dist = dijkstra(net, goal, false);
    const nav = Object.create(net);
    nav.nextEdge = (n, cur) => {
      let best = null, bd = Infinity;
      for (const e of net.exits(n, cur)) { const d = e.len + (dist.get(e.from === n ? e.to : e.from) ?? Infinity); if (d < bd) { bd = d; best = e; } }
      return best ? { e: best, dir: best.from === n ? 1 : -1 } : net.nextEdge(n, cur);
    };
    return nav;
  }

  // The next signing: a junction ROUTE_MIN..ROUTE_MAX of road ahead of where the van is, inside the map, as far as the
  // crow flies as possible (so the route reads as a getaway, not a lap of the block).
  pickSigning(fromNode, avoid) {
    const net = this.g.net, d = dijkstra(net, fromNode, true), a = net.nodePos(fromNode);
    this.reach = d.size;
    // widen the road-distance window if nothing fits (a corner of the map with few junctions)
    for (const k of [1, 1.6, 2.5]) {
      let best = null, bs = -Infinity;
      for (const [n, rd] of d) {
        if (rd < ROUTE_MIN / k || rd > ROUTE_MAX * k || (net.deg.get(n) || 0) < 3) continue;
        const p = net.nodePos(n);
        if (!p || Math.abs(p.x) > 760 || Math.abs(p.z) > 1120) continue;
        let s = Math.hypot(p.x - a.x, p.z - a.z);
        if (avoid) s -= 0.5 * Math.max(0, 200 - Math.hypot(p.x - avoid.x, p.z - avoid.z)); // not back where she came from
        if (s > bs) { bs = s; best = n; }
      }
      if (best != null) return best;
    }
    return null;
  }

  // Ada is at `ada` (her NPC). The van starts ~40 m before her along the way traffic may drive her street, in the
  // kerbside lane (spawnDoomer puts her on that kerb): back down her street, or on the street leading into it when she
  // stands near its start. It drives to her first; the signing is picked once she is in.
  async start() {
    const g = this.g, net = g.net, M = this.M, ada = M.npcs.doomer;
    const n = net.nearestEdge(ada.pos.x, ada.pos.z, 60);
    if (!n) return false;
    let pick = null;
    const traps = net.traps();
    for (const dir of n.e.oneway ? [1] : [1, -1]) {
      const lane = net.lanesFor(n.e, dir) - 1, sAda = dir > 0 ? n.s : n.e.len - n.s;
      const q = net.lanePose(n.e, dir, lane, sAda, {});
      const d = Math.hypot(q.x - ada.pos.x, q.z - ada.pos.z) + (traps.has(`${n.e.id}:${dir}`) ? 1000 : 0);
      if (!pick || d < pick.d) pick = { dir, lane, sAda, d };
    }
    this.adaEdge = n.e; this.adaDir = pick.dir;
    let st = { e: n.e, dir: pick.dir, lane: pick.lane, s: pick.sAda - 40 };
    if (st.s < 2) {
      // the street that runs straightest into hers, long enough to start on
      const node = pick.dir > 0 ? n.e.from : n.e.to, h = net.lanePose(n.e, pick.dir, 0, 0.5, {});
      let best = -2;
      for (const e of net.adj.get(node) || []) {
        if (e === n.e || (e.oneway && e.to !== node)) continue;
        const dir = e.to === node ? 1 : -1, need = 40 - pick.sAda;
        if (e.len < need + 4) continue;
        const q = net.lanePose(e, dir, 0, e.len - 1, {}), al = q.fx * h.fx + q.fz * h.fz;
        if (al > best) { best = al; st = { e, dir, lane: net.lanesFor(e, dir) - 1, s: e.len - need }; }
      }
      st.s = Math.max(2, st.s);
    }
    const p = net.lanePose(st.e, st.dir, st.lane, st.s, {});
    this.rival = 0;
    const R = this.rivalDef;
    const v = await Vehicle.create(g.scene, 'van', p.x, p.z, Math.atan2(p.fx, p.fz), { paint: R.paint, role: 'poacher', y: groundY(p.x, p.z) ?? p.y });
    v.ai = new LaneAI(net, st.e, st.dir, st.lane, st.s); v.ai.cruise = 9;
    v.ai.net = this.navTo(pick.dir > 0 ? n.e.to : n.e.from); // through her street
    v.prio = -1; // right of way over traffic at mutual blocks: it is in a hurry
    const mk = makeMarker(R.color); mk.position.y = v.tpl.size.y + 0.9; mk.scale.multiplyScalar(2.4); v.group.add(mk); v.marker = mk;
    g.vehicles.push(v);
    this.van = v; this.adaIn = false; this.picking = false; this.wrecked = false; this.flipT = 0; this.box = 0; this.boxing = false; this.stopT = 0; this.ramT = 0;
    this.goal = null; this.routeLeft = null;
    return true;
  }

  setGoal(fromNode, avoid) {
    const net = this.g.net;
    this.goalNode = this.pickSigning(fromNode, avoid);
    this.goal = this.goalNode != null ? net.nodePos(this.goalNode) : null;
    if (this.goal) this.goal.y = groundY(this.goal.x, this.goal.z) ?? this.goal.y;
    this.van.ai.net = this.goal ? this.navTo(this.goalNode) : net;
    this.van.ai.plan = null; this.van.ai.path = null; this.van.ai.next = null; // rebuild with the new turns
    if (this.zone) { this.g.scene.remove(this.zone); this.zone = null; }
    if (this.goal) this.zone = this.M.makeZone(this.goal, this.rivalDef.color);
    this.routeLeft = this.goal ? dijkstra(net, this.goalNode, false) : null;
  }

  // Road distance left to the signing (m), for the objective line.
  distLeft() {
    const v = this.van, ai = v.ai;
    if (!this.routeLeft) return 0;
    const node = ai.dir > 0 ? ai.e.to : ai.e.from;
    return Math.max(0, ai.e.len - ai.s) + (this.routeLeft.get(node) ?? 0);
  }

  // per frame; returns 'won' | 'signed' | null
  update(dt) {
    const g = this.g, v = this.van, M = this.M;
    if (!v) return null;
    if (this.zone) { if (!settings.reducedMotion) this.zone.userData.mk.rotation.y += dt * 2; updateMarkerVisibility(g.net, g.camera.position, this.zone.userData.mk); }
    if (!settings.reducedMotion) {
      v.marker.position.y = v.tpl.size.y + 0.9 + Math.sin(performance.now() * 0.004) * 0.1;
      v.marker.rotation.y += dt * 2;
    }
    updateMarkerVisibility(g.net, g.camera.position, v.marker);
    if (this.ramT > 0) this.ramT -= dt;
    const pc = g.player.car;
    if (pc) this.lastCar = pc;
    // pickup: roll up to Ada, stop beside her for a beat, and she climbs in
    const ada = M.npcs.doomer;
    if (!this.adaIn) {
      if (!this.picking && Math.hypot(v.curP.x - ada.pos.x, v.curP.z - ada.pos.z) < 13) this.picking = true;
      if (this.picking) {
        v.ai.cruise = 0; this.stopT += dt;
        if (this.stopT > 1.1 && Math.abs(v.speed) < 1.5) {
          this.adaIn = true; ada.group.visible = false; v.ai.cruise = 12.5;
          this.setGoal(v.ai.dir > 0 ? v.ai.e.to : v.ai.e.from, null);
          g.events.emit('toast', `ADA GOT IN THE ${this.rivalDef.name.toUpperCase()} VAN`, `They offered her ${this.rivalDef.perk}`);
          g.audio && g.audio.play('err', 0.6);
        }
      }
    } else {
      // the van floors it once you're on its tail
      const toP = pc ? Math.hypot(pc.curP.x - v.curP.x, pc.curP.z - v.curP.z) : 1e9;
      v.ai.cruise = toP < 30 ? 15 : 12.5;
    }
    // the box-in: the van's own lane AI has stopped for the player's car sitting on its path
    const blocker = v.ai.blocker;
    const mine = blocker && (blocker === pc || blocker === this.lastCar || blocker === g.parkedCar);
    const boxing = mine && Math.abs(v.speed) < 1.2;
    if (boxing && !this.boxing) { g.audio && g.audio.play('metal', 0.35, 1.4); g.rig.shake(0.08, 0.15); }
    this.boxing = boxing;
    this.box = boxing ? this.box + dt : Math.max(0, this.box - dt * (Math.abs(v.speed) > 2 ? 1.5 : 0.5));
    if (this.box >= BOX_TIME) return 'won';
    // Wedged on geometry with nothing ahead of it for 6 s (the lane AI's blockT) and out of the player's sight: put it
    // back in its lane a few metres on, the way traffic recycles its stuck cars unseen (measured: a 745 m-away van
    // stood wedged on a bend of Main St for good, so the beat could neither be won nor lost)
    if (v.ai.blockT > 6 && g.traffic && !g.traffic.seen(v.curP.x, v.curP.z)) {
      const ai = v.ai, s = Math.min(ai.e.len - 1, ai.s + 6), p = this.g.net.lanePose(ai.e, ai.dir, ai.lane, s, {});
      v.teleport(p.x, p.z, Math.atan2(p.fx, p.fz));
      ai.s = s; ai.blockT = 0; ai.path = null; ai.plan = null; ai.next = null;
      this.unstuck = (this.unstuck || 0) + 1;
    }
    // knocked onto its side or roof it can't drive on (and would never reach the signing): she climbs out all the same
    const q = v.curQ, upY = 1 - 2 * (q.x * q.x + q.z * q.z);
    this.flipT = upY < 0.3 ? (this.flipT || 0) + dt : 0;
    if (this.flipT > 2) { this.wrecked = true; return 'won'; }
    // the signing
    if (this.adaIn && this.goal && Math.hypot(v.curP.x - this.goal.x, v.curP.z - this.goal.z) < SIGN_R) return 'signed';
    return null;
  }

  // Ramming it is the Seed-stage trick: here it only earns a hint.
  onHit() {
    if (this.ramT > 0) return;
    this.ramT = 4;
    this.g.events.emit('toast', 'RAMMING WON\'T STOP IT', 'Get <b>in front</b> in its lane and box it in');
  }

  // She signed: the next rival is already waiting outside the signing, and the same van leaves for their office.
  nextRival() {
    const v = this.van;
    const old = this.rivalDef;
    this.rival++;
    const R = this.rivalDef;
    v.marker.material.color.set(R.color).multiplyScalar(MARKER_GLOW);
    this.box = 0;
    const node = v.ai.dir > 0 ? v.ai.e.to : v.ai.e.from;
    this.setGoal(node, { x: this.goal.x, z: this.goal.z });
    return { old, R };
  }

  // Boxed in: the doors pop and Ada steps out onto the kerb beside the van; the van leaves as ordinary traffic.
  release() {
    const g = this.g, v = this.van, net = g.net, ada = this.M.npcs.doomer;
    const n = net.nearestEdge(v.curP.x, v.curP.z, 30);
    let x = v.curP.x, z = v.curP.z;
    if (n) {
      for (const sgn of [Math.sign(n.lat) || 1, -(Math.sign(n.lat) || 1)]) {
        const px = n.qx - n.dz * sgn * (n.e.half + ZONE.frontage), pz = n.qz + n.dx * sgn * (n.e.half + ZONE.frontage);
        if (!net.insideBuilding(px, pz, 0.4)) { x = px; z = pz; break; }
      }
    }
    const y = groundY(x, z, 300) ?? ada.pos.y;
    ada.group.position.set(x, y, z); ada.body.setTranslation({ x, y: y + 0.9, z }, true);
    ada.home = { x, z }; ada.group.visible = true;
    this.cleanup(true);
  }

  cleanup(leaveAsTraffic) {
    const g = this.g, v = this.van;
    if (this.zone) { g.scene.remove(this.zone); this.zone = null; }
    if (v) {
      v.group.remove(v.marker);
      v.ai.net = g.net; v.ai.plan = null; v.ai.path = null; v.ai.cruise = 13; v.prio = undefined;
      if (leaveAsTraffic) v.role = 'traffic';
    }
    this.van = null;
  }
}
