// The street crowd: spawns, streams and recycles pedestrians, plans their walks and
// handles crowd-level collisions. A single person is sim/ped.js.
import { groups, ALL, G, groundY } from '../core/physics.js';
import { atlasCrowdBodies } from '../entities/avatar.js';
import { TUNE, TEST_MODE } from '../core/config.js';
import { HitReaction, launchVelocity, isRunoverHit } from '../entities/hitreaction.js';
import { FootGraph } from '../world/footgraph.js';
import { findPedPath, snapToPedMesh, pedRegionAt, relaxPath } from '../world/pednav.js';
import { kerbSummary } from '../sim/kerbstep.js';
import { crowdTint, lookOf, preloadBodies } from '../render/pedView.js';
import { NIGHT_DENSITY } from './traffic.js';
import {
  PED_TYPES, IDLES, sexOf, LOITER_IDLES, TypeDeck,
  RADIUS, PED_FAR_D, MESH_CROWD, PLAN_CAP, spotKey, makeNav, navLeft,
  kerbStats, resetKerbStats, Ped,
} from '../sim/ped.js';
import { pickLoiter, pickStopIdle } from './pedMood.js';

export { FootGraph };

export class Peds {
  constructor(game, graph, count = 16) {
    this.g = game; this.graph = graph; this.count = count; this.list = [];
    this.deck = new TypeDeck(PED_TYPES);
    // WALK sidewalks support soles. Not PLAYER or PED: contact between people is soft (see crowd), so nobody stops dead against anybody.
    this.filter = groups(ALL, G.STATIC | G.WALK | G.BOUNDARY | G.CAR | G.PROP);
    // first recycle pass after 0.4 s: on the first frame the centre passed in is still the world origin (loop.js
    // sets the focus after drawing), so people were recycled into a ring round (0, 0), 150-170 m from the spawn,
    // each reskinned; a self-test landing before the next frame measured those new bodies (ped_sole -8.4 m and
    // -2.9 m at (-47, 64) and (74, 46), both in that ring)
    this.timer = 0.4;
    // crowd destinations (see pickDest), built here during loading (5-30 ms) rather than in a gameplay frame
    const t0 = performance.now();
    this.spots = this.spotGrid();
    this.gridMs = performance.now() - t0;
  }
  // Neighbourhood tags for a spot (world/district.js), and the motion decks that belong to them. Kept here so the
  // sim unit stays free of map concerns; every lookup is a grid read (no search, no allocation of a path).
  regionTags(x, z) { return this.g.districtAt ? this.g.districtAt(x, z).tags : ['default']; }
  tagLoiter(p, x = p.cur.x, z = p.cur.z) {
    p.tags = this.regionTags(x, z);
    return pickLoiter(p.tags, p.sex);
  }
  tagStopped(p) {
    p.tags = this.regionTags(p.cur.x, p.cur.z);
    return pickStopIdle(p.tags, p.sex);
  }
  /** Night blend 0..1 (the sky owns the value); 0 when the game has no sky (unit tests). */
  night() {
    return this.g.sky ? Math.min(1, Math.max(0, this.g.sky.state.night)) : 0;
  }
  /**
   * Walkers kept after dark, as a share of the daytime crowd (NIGHT_DENSITY). Counted over every walker in the
   * list, parked ones included, so the base is the crowd's full size and the target eases with the night blend.
   * Storefront loiterers are static dressing and are never parked: they are in the spawn view and would pop.
   */
  targetWalkers() {
    return Math.round(this.list.filter((p) => !p.loiter).length * (1 - NIGHT_DENSITY * this.night()));
  }
  /**
   * Take one walker off the street while nobody is looking: hide them, disable the kinematic capsule (a frozen
   * capsule would still be an obstacle), and keep them for a later night. Reuses the crowd's own out-of-view rule.
   */
  park(p) {
    p.parked = true;
    p.group.visible = false;
    p.view.setVisible(false);
    p.body.setEnabled(false);
  }
  /** Put a parked walker back out of view (the same spawn rule as a recycled person) and re-enable their capsule. */
  unpark(p, center) {
    const sp = this.pickSpot(center, 30, TUNE.pedRing, true);
    if (!sp) return false;
    p.parked = false;
    p.body.setEnabled(true);
    p.edge = sp.e; p.s = sp.s;
    p.place();
    p.tags = this.regionTags(p.cur.x, p.cur.z); // they may come back on a different block than they left
    p.nav = null; p.waitPlan = true; p.planAt = 0;
    p.group.visible = true;
    p.view.setVisible(true);
    return true;
  }
  pickSpot(center, minD, maxD, avoidVisible, fwd) {
    const sw = this.graph.sidewalks.filter((e) => {
      const a = e.pts[0];
      if (fwd) { const m = e.pts[Math.floor(e.pts.length / 2)]; const dx = m.x - center.x, dz = m.z - center.z, d = Math.hypot(dx, dz) || 1; if ((dx * fwd.x + dz * fwd.z) / d < 0.75) return false; }
      return Math.hypot(a.x - center.x, a.z - center.z) < maxD + e.len;
    });
    if (!sw.length) return null;
    for (let k = 0; k < 60; k++) {
      const e = sw[Math.floor(Math.random() * sw.length)];
      const s = Math.random() * e.len;
      const p = this.graph.sample(e, s, {});
      const d = Math.hypot(p.x - center.x, p.z - center.z);
      if (d < minD || d > maxD) continue;
      if (fwd && ((p.x - center.x) * fwd.x + (p.z - center.z) * fwd.z) / d < 0.8) continue;
      if (this.g.net.rowClearance(p.x, p.z) < 0.3) continue; // never place anyone on a carriageway
      if (avoidVisible && this.g.traffic.seen(p.x, p.z)) continue;
      if (avoidVisible && this.g.isVisible(p.x, p.z) && d < 70) continue;
      return { e, s };
    }
    return null;
  }
  async fill(center, fwd) {
    // deal every body first and download their templates four at a time (1-2.6 MB each), then place people; half
    // of them near the spawn sidewalk
    const types = Array.from({ length: this.count }, () => this.deck.next());
    const tLoad = performance.now();
    await preloadBodies([...types, ...this.loiterTypes()]);
    const tAtlas = performance.now();
    // one shared atlas for every crowd body's colour maps (avatar.js atlasCrowdBodies); the texture budget's
    // per-body cost stops growing with the deck
    const atlas = await atlasCrowdBodies(this.deck.types);
    if (TEST_MODE) console.error('PEDATLAS ' + JSON.stringify({ ...atlas, bodies: this.deck.types.length, preloadMs: Math.round(tAtlas - tLoad), atlasMs: Math.round(performance.now() - tAtlas), t: Math.round(performance.now()) }));
    for (let i = 0; i < this.count; i++) {
      const hero = i < 12 && fwd;
      const sp = this.pickSpot(center, hero ? 7 : 4, hero ? 55 : TUNE.pedRing, false, hero ? fwd : null);
      if (!sp) continue;
      try {
        // hero walkers mostly head away from the camera; a few loiter at storefronts
        let dir = Math.random() < 0.5 ? 1 : -1;
        if (hero) { const a = this.graph.sample(sp.e, sp.s, {}), b = this.graph.sample(sp.e, sp.s + 1, {}); const away = (b.x - a.x) * fwd.x + (b.z - a.z) * fwd.z > 0; dir = (away ? 1 : -1) * (Math.random() < 0.8 ? 1 : -1); }
        const p = await Ped.create(this.g.scene, types[i], sp.e, sp.s, dir);
        p.tags = this.regionTags(p.cur.x, p.cur.z);
        if (hero && i % 3 === 2) {
          p.loiter = true;
          const a = this.graph.sample(sp.e, sp.s, {});
          p.yaw = Math.atan2(center.x - a.x, center.z - a.z) + (Math.random() - 0.5);
          await p.view.setIdle(pickLoiter(p.tags, p.sex)); // business/park/street loiter deck, not the walker idle
        }
        if (!p.loiter) { const a = this.graph.sample(sp.e, sp.s, {}), b = this.graph.sample(sp.e, sp.s + dir, {}); p.yaw = Math.atan2(b.x - a.x, b.z - a.z); }
        this.list.push(p);
      } catch (err) { console.warn('ped load', err); }
    }
  }
  // Storefront loiterers' bodies (pairs chatting, someone on the phone), one per fixed LOITER_IDLES entry so the
  // sex mix stays as before; their standing clips now come from each spot's neighbourhood deck (tagLoiter).
  // fill preloads them with the walkers'.
  loiterTypes() {
    if (!this._loiterTypes) this._loiterTypes = LOITER_IDLES.map((idle) => this.deck.next(new Set(), idle[0]));
    return this._loiterTypes;
  }
  // People hanging out in front of the spawn-street storefronts (pairs chatting, someone on the phone):
  // they stay put, so the poster frame has life before the player moves.
  async addLoiterers(spots) {
    const types = this.loiterTypes();
    for (let i = 0; i < spots.length; i++) {
      const sp = spots[i];
      try {
        const k = i % LOITER_IDLES.length;
        const p = await Ped.create(this.g.scene, types[k], null, 0, 1);
        // Ped.create put the body in the scene unplaced (at the world origin), and the loiter idle may still be
        // downloading: with the game already running (loop.js streams the crowd in) they would stand at (0, 0) for
        // those frames, so they stay hidden until they stand on their spot (Peds.render moves the group there)
        p.group.visible = false;
        // The idle comes from this spot's neighbourhood deck (office paperwork, a park lean, a bar drink), not the
        // single fixed LOITER_IDLES list; LOITER_IDLES now only deals the loiterers' bodies.
        await p.view.setIdle(this.tagLoiter(p, sp.x, sp.z));
        p.edge = this.graph.sidewalks[0]; p.loiter = true; p.place({ x: sp.x, z: sp.z }); p.yaw = sp.yaw;
        p.group.visible = true;
        this.list.push(p);
      } catch (e) { console.warn('loiterer', e); }
    }
  }

  /**
   * A person recycled out of view comes back as someone else: a body not used by anyone within 40 m of where they
   * reappear (templates are already loaded: fill deals every type). Skipped if they walk into view while it builds.
   */
  async reskin(p, center) {
    if (p.reskinning) return;
    p.reskinning = true;
    const near = new Set(this.list.filter((q) => Math.hypot(q.cur.x - p.cur.x, q.cur.z - p.cur.z) < 40).map((q) => q.type));
    const type = this.deck.next(near);
    try {
      const tint = crowdTint(), sex = sexOf(type);
      // the view owns the body swap; abandon it if they walked into view while the template loaded
      const swapped = await p.view.setBody(type, sex, tint, IDLES[sex],
        () => !(Math.hypot(p.cur.x - center.x, p.cur.z - center.z) < 50 && this.g.isVisible(p.cur.x, p.cur.z)));
      if (!swapped) return;
      p.type = type; p.sex = sex; p.look = lookOf(type, tint);
      // a new body in a new area: its own idle/loiter deck for where it now stands (setBody put the neutral sex
      // idle on; loiterers get their tag's standing clip back)
      p.tags = this.regionTags(p.cur.x, p.cur.z);
      if (p.loiter) await p.view.setIdle(pickLoiter(p.tags, p.sex));
    } catch (e) { console.warn('ped reskin', e); } finally { p.reskinning = false; }
  }

  // How varied the crowd looks: people, distinct bodies, distinct looks (body + clothing colour), and the same for
  // people within 50 m in view.
  variety(center) {
    const inView = this.list.filter((p) => p.group.visible && Math.hypot(p.cur.x - center.x, p.cur.z - center.z) < 50 && this.g.isVisible(p.cur.x, p.cur.z));
    const n = (list, k) => new Set(list.map((p) => p[k])).size;
    return { people: this.list.length, bodies: n(this.list, 'type'), looks: n(this.list, 'look'), inView: inView.length, inViewBodies: n(inView, 'type'), inViewLooks: n(inView, 'look') };
  }
  fixedUpdate(dt) {
    const t0 = performance.now();
    for (const p of this.list) {
      if (!p.group.visible) continue;
      p.fixedUpdate(dt, this.graph, this.filter, this.g.net, this.g.pedNav);
      // A walker who has stood still for a moment sometimes checks a phone, looks around or coughs instead of
      // holding the neutral idle. The idle action's weight follows planar speed, so it blends away the instant
      // they walk again; a new stop re-rolls from the deck for wherever they now are. Never while moving.
      if (!p.loiter && !p.reacting) {
        if (p.planar < 0.08) {
          p.stopT = (p.stopT || 0) + dt;
          if (p.stopT > 2.4 && !p.stopIdleOn) {
            p.stopIdleOn = true;
            // the clip is a lazy GLB load: clear the latch if it fails, or this person never gets a stop idle again
            p.view.setIdle(this.tagStopped(p)).catch(() => { p.stopIdleOn = false; });
          }
        } else if (p.planar > 0.2) { p.stopT = 0; p.stopIdleOn = false; }
      }
    }
    const st = this.st; // crowd step cost (PEDNAV): mean and worst per fixed step
    if (st) { const ms = performance.now() - t0; st.stepMs += ms; st.steps++; st.stepMax = Math.max(st.stepMax, ms); }
  }

  /**
   * Sends one person to (bx, bz) along a path on the Yuka pedestrian NavMesh (game.pedNav, see world/pednav.js).
   * They walk it corner to corner with the usual controller (gravity, kerbs, sidestepping people) and stand still at
   * the end. Returns the path ({ pts, len, ms }), or null when either end is off the mesh or they aren't connected.
   */
  navTo(p, bx, bz) {
    const nav = this.g.pedNav;
    if (!nav) return null;
    const t0 = performance.now();
    const pts = findPedPath(nav, p.cur.x, p.cur.z, bx, bz);
    if (!pts) return null;
    p.nav = makeNav(pts, false, performance.now() - t0);
    p.loiter = false; p.pauseT = 0; p.restYaw = undefined; p.waitPlan = false;
    this.proof = p; // telemetry follows this walker
    return p.nav;
  }

  /**
   * The crowd on the NavMesh (per frame, once game.pedNav has loaded). At most one path search a frame, most urgent
   * first: (0) someone standing at the end of a walk, (1) someone within 6 m of the end, whose next walk is planned
   * now so they carry straight on into it, or someone 4 s without progress, who turns back on a new path planned
   * the other way from where they stand, (2) a FootGraph walker moving onto the mesh (from where they stand,
   * once they stand on the mesh or within 1 m of it). Each person waits >= 1 s between searches (0.3 s while standing).
   * Searches are capped at PLAN_CAP regions (<= 2 ms; see findPedPath), and a job tries at most two.
   * Standing at a walk's end with three searches failed, or 12 s without progress on a walk (Ped.fixedUpdate): the
   * FootGraph for 4 s, then back onto the mesh.
   */
  planCrowd(dt, center) {
    const nav = this.g.pedNav;
    if (!nav) return;
    const now = performance.now() / 1000, st = this.navStats();
    this.center = center;
    if (TEST_MODE) this.audit(now, nav); // measures the FootGraph baseline too
    let job = null, pri = 9;
    for (const p of this.list) {
      if (!p.group.visible || p.reacting || p.loiter || now < (p.planAt || 0)) continue;
      let k = 9;
      if (p.waitPlan) k = 0;
      else if (p.nav) { if (p.nav.wander && (p.nav.stale || (!p.nav.next && navLeft(p) < 6))) k = 1; }
      else if (now >= (p.meshAfter || 0) && !(p.pauseT > 0) && !(p.edge && p.edge.crossing)) k = 2;
      if (k < pri) { pri = k; job = p; if (k === 0) break; }
    }
    if (!job) return;
    const t0 = performance.now();
    const back = pri === 1 && job.nav.stale, ok = this.wander(job, pri === 1 && !back, back);
    if (back) st.back++;
    st.plans++; st.ms.push(performance.now() - t0); if (st.ms.length > 4000) st.ms.shift();
    if (pri === 1) st.ahead++;
    if (pri === 2) ok ? st.onto++ : st.ontoFail++;
    if (!ok) st.fail++;
    job.planAt = now + (ok ? 1 : pri === 0 ? 0.3 : 1.5);
    if (ok) job.waitFails = 0;
    else if (pri === 0 && (job.waitFails = (job.waitFails || 0) + 1) >= 3) {
      job.waitFails = 0; job.waitPlan = false; job.rejoin = true; job.meshAfter = now + 4; st.toGraph++;
    }
  }

  /** A new mesh walk for p: from the end of their current path (ahead) or from where they stand. True on success. */
  wander(p, ahead, back = false) {
    const nav = this.g.pedNav;
    let from, lead = null, hx, hz;
    if (ahead) {
      const q = p.nav.pts, a = q[q.length - 2], b = q[q.length - 1];
      from = b; hx = b.x - a.x; hz = b.z - a.z;
    } else {
      // a walk-graph walker joins the mesh only where they stand on it (or within 1 m): from further off, the first
      // leg could cross a carriageway (measured: a walker from a small traffic island the mesh leaves out walked
      // across the junction to the nearest mesh point). Further off, the walk graph brings them closer first.
      from = snapToPedMesh(nav, p.cur.x, p.cur.z, p.nav || p.waitPlan ? 3 : 1);
      if (!from) return false;
      if (from.d > 0.3) lead = { x: p.cur.x, z: p.cur.z }; // walk onto the mesh first
      hx = Math.sin(p.yaw) * (back ? -1 : 1); hz = Math.cos(p.yaw) * (back ? -1 : 1);
    }
    for (let k = 0; k < 2; k++) {
      const dest = this.pickDest(nav, from, hx, hz);
      if (!dest) continue;
      const pts = findPedPath(nav, from.x, from.z, dest.x, dest.z, PLAN_CAP);
      if (!pts) continue;
      relaxPath(nav, pts);
      if (lead) pts.unshift(lead);
      const nv = makeNav(pts, true, 0);
      if (TEST_MODE && this.st) this.st.pathQ.push(pts); // audited sample by sample in audit()
      if (ahead) p.nav.next = nv;
      else { p.nav = nv; p.waitPlan = false; p.lostT = 0; }
      return true;
    }
    return false;
  }

  /**
   * Where to walk next: a sidewalk point (the FootGraph's, so people head along the pavement, not into the middle of
   * a plaza) 20-80 m from `from`, mostly ahead (within +-63 deg of the way they face for 8 of 12 tries), no further
   * from the player than the crowd ring (or than they already are), clear of the carriageway, snapped onto the mesh.
   */
  pickDest(nav, from, hx, hz) {
    const spots = this.spots;
    const c = this.center, base = Math.atan2(hx, hz), ring = c ? Math.max(TUNE.pedRing, Math.hypot(from.x - c.x, from.z - c.z)) : Infinity;
    for (let k = 0; k < 12; k++) {
      const ang = base + (Math.random() - 0.5) * (k < 8 ? 2.2 : 2 * Math.PI), r = 25 + Math.random() * 45;
      const cell = spots.get(spotKey(from.x + Math.sin(ang) * r, from.z + Math.cos(ang) * r));
      if (!cell) continue;
      const q = cell[Math.floor(Math.random() * cell.length)], d = Math.hypot(q.x - from.x, q.z - from.z);
      if (d < 20 || d > 80) continue;
      if (c && Math.hypot(q.x - c.x, q.z - c.z) > ring) continue;
      if (this.g.net.rowClearance(q.x, q.z) < 0.3) continue;
      const s = snapToPedMesh(nav, q.x, q.z, 2);
      if (s) return s;
    }
    return null;
  }

  // sidewalk points every 5 m, bucketed in 20 m cells (built once, in the constructor)
  spotGrid() {
    const m = new Map();
    for (const e of this.graph.sidewalks) {
      for (let s = 2; s < e.len - 1; s += 5) {
        const q = this.graph.sample(e, s, {}), k = spotKey(q.x, q.z);
        let a = m.get(k); if (!a) m.set(k, (a = [])); a.push(q);
      }
    }
    return m;
  }

  // planner counters (and, in test mode, the walk audit); key ; prints them as PEDNAV
  navStats() {
    return this.st ||= { since: performance.now(), plans: 0, ahead: 0, back: 0, onto: 0, ontoFail: 0, fail: 0, toGraph: 0, ms: [], frameMs: 0, stepMs: 0, steps: 0, stepMax: 0,
      modes: { mesh: 0, wait: 0, graph: 0 }, trace: { n: 0, bld: 0, road: 0, log: [] }, prog: { n: 0, none: 0, stuck5: 0, log: [] }, pathQ: [], paths: { n: 0, m: 0, samples: 0, offMesh: 0, bld: 0, road: 0, log: [] } };
  }

  /**
   * Test mode, every 0.5 s: what each street walker is doing (mesh path / waiting for one / FootGraph), whether they
   * stand inside a building or on a carriageway outside the mesh's crossing corridors (the mesh covers carriageway
   * only there), and whether they are getting anywhere (moved < 0.75 m in the last 3 s while walking the whole time).
   * Skips people being pushed, paused after a bump, or walking back after a hit / dodge.
   */
  audit(now, nav) {
    if (now < (this.auditAt || 0)) return;
    this.auditAt = now + 0.5;
    const st = this.navStats(), net = this.g.net;
    // planned crowd paths, every 0.5 m (two paths per tick): off the mesh, inside a building, on a carriageway
    // outside the crossing corridors. pts[0] of a path from off the mesh is where the walker stood: skipped.
    for (let k = 0; k < 2 && st.pathQ.length; k++) {
      const pts = st.pathQ.shift(), P = st.paths;
      P.n++;
      let start = pedRegionAt(nav, pts[0].x, pts[0].z) ? 0 : 1;
      for (let i = start + 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i], L = Math.hypot(b.x - a.x, b.z - a.z);
        P.m += L;
        for (let u = 0; u <= L; u += 0.5) {
          const x = a.x + (b.x - a.x) * (u / L || 0), z = a.z + (b.z - a.z) * (u / L || 0);
          P.samples++;
          const off = !pedRegionAt(nav, x, z), inB = net.insideBuilding(x, z, 0), road = net.rowClearance(x, z) < -0.3 && off;
          if (off) P.offMesh++; if (inB) P.bld++; if (road) P.road++;
          if ((off || inB) && P.log.length < 6) P.log.push({ at: [Math.round(x * 10) / 10, Math.round(z * 10) / 10], off, inB, road });
        }
      }
    }
    for (const p of this.list) {
      if (!p.group.visible || p.reacting || p.loiter) { p._ph = null; continue; }
      st.modes[p.nav ? 'mesh' : p.waitPlan ? 'wait' : 'graph']++;
      const busy = p.push || p.pauseT > 0 || now < (p.recoverUntil || 0);
      const x = p.cur.x, z = p.cur.z;
      if (!busy && !p.waitPlan) {
        st.trace.n++;
        const inB = net.insideBuilding(x, z, 0), onRoad = !inB && net.rowClearance(x, z) < -0.3 && !pedRegionAt(nav, x, z);
        if (inB) st.trace.bld++;
        if (onRoad) st.trace.road++;
        if ((inB || onRoad) && st.trace.log.length < 8) st.trace.log.push({ at: [Math.round(x * 10) / 10, Math.round(z * 10) / 10], what: inB ? 'bld' : 'road', mode: p.nav ? 'mesh' : 'graph', crossingEdge: !p.nav && !!(p.edge && p.edge.crossing), rc: Math.round(net.rowClearance(x, z) * 100) / 100, leg: p.nav ? `${p.nav.i}/${p.nav.pts.length}` : null, t: p.nav ? Math.round(p.nav.t * 10) / 10 : null, prop: p.nav ? p.nav.dodgedProps || 0 : null });
      }
      // no-progress: positions at 0.5 s ticks, counted only while they were walking the whole 3 s
      // sole vs the ground under the body, as the self-test's ped_sole check, on every grounded walker not mid-step
      // (KERB line)
      if (p.grounded && p.avatar.root.visible && !p.kstep && !(p.visLag > 0.01)) {
        const gy = groundY(x, z, p.cur.y + 2, 4);
        if (gy !== null) { const e = p.view.soleWorldY() - gy, S = kerbStats().sole; S.n++; if (Math.abs(e) > 0.03) { S.bad++; if (Math.abs(e) > 0.08 && S.log.length < 12) S.log.push({ at: [Math.round(x * 10) / 10, Math.round(z * 10) / 10], e: +e.toFixed(3), body: +(p.cur.y - gy).toFixed(3), vis: +(p.visY - gy).toFixed(3), rideT: +(p.rideT || 0).toFixed(2), why: p.rideWhy || null, holds: p.edgeHolds || 0 }); } if (Math.abs(e) > Math.abs(S.worst)) S.worst = e; }
      }
      if (busy || p.waitPlan) { p._ph = null; p._stuckT = 0; continue; }
      (p._ph ||= []).push({ x, z });
      if (p._ph.length > 7) p._ph.shift();
      if (p._ph.length < 7) continue;
      st.prog.n++;
      const o = p._ph[0];
      if (Math.hypot(x - o.x, z - o.z) < 0.75) {
        st.prog.none++;
        p._stuckT = (p._stuckT || 0) + 0.5;
        if (p._stuckT >= 5 && !p._stuckLogged) { p._stuckLogged = true; st.prog.stuck5++; if (st.prog.log.length < 8) st.prog.log.push({ at: [Math.round(x), Math.round(z)], mode: p.nav ? 'mesh' : 'graph', hit: p.nav ? p.nav.hit : 0, kerb: !!p.kerbPress, rc: Math.round(net.rowClearance(x, z) * 100) / 100, step: (() => { const g0 = groundY(x, z, p.cur.y + 1.5, 4), g1 = groundY(x + Math.sin(p.yaw) * 0.6, z + Math.cos(p.yaw) * 0.6, p.cur.y + 1.5, 4); return g0 !== null && g1 !== null ? Math.round((g1 - g0) * 100) / 100 : null; })(), side: p.nav ? p.nav.sidesteps : 0, props: p.nav ? p.nav.dodgedProps || 0 : 0, yaw: Math.round(p.yaw * 100) / 100, avoid: Math.round((p.avoidOff || 0) * 10) / 10 }); }
      } else { p._stuckT = 0; p._stuckLogged = false; }
    }
  }

  /** Test mode (key ;): one PEDNAV line with the planner and crowd-audit counters since the last one. */
  dumpNavStats() {
    const st = this.navStats(), ms = [...st.ms].sort((a, b) => a - b);
    const q = (f) => (ms.length ? +ms[Math.min(ms.length - 1, Math.floor(ms.length * f))].toFixed(2) : null);
    const m = st.modes, tot = m.mesh + m.wait + m.graph || 1, pct = (v) => +((100 * v) / tot).toFixed(1);
    const walkers = this.list.filter((p) => p.group.visible && !p.loiter && !p.reacting);
    console.error('PEDNAV ' + JSON.stringify({
      mesh: MESH_CROWD, s: Math.round((performance.now() - st.since) / 1000), people: this.list.length,
      walkersNow: walkers.length, onMeshNow: walkers.filter((p) => p.nav && p.nav.wander).length,
      modePct: { mesh: pct(m.mesh), wait: pct(m.wait), graph: pct(m.graph) },
      plans: st.plans, ahead: st.ahead, back: st.back, onto: st.onto, ontoFail: st.ontoFail, fail: st.fail, toGraph: st.toGraph,
      giveUps: this.list.reduce((a, p) => a + (p.giveUps || 0), 0), borderSteps: this.list.reduce((a, p) => a + (p.clamps || 0), 0),
      planMs: { median: q(0.5), p95: q(0.95), max: q(1) }, frameMsMax: +st.frameMs.toFixed(2), stepMs: { mean: st.steps ? +(st.stepMs / st.steps).toFixed(3) : null, max: +st.stepMax.toFixed(2) }, gridMs: +this.gridMs.toFixed(1),
      paths: st.paths, trace: st.trace, prog: { ...st.prog, pct: st.prog.n ? +((100 * st.prog.none) / st.prog.n).toFixed(2) : null },
    }));
    this.st = null;
    console.error('KERB ' + JSON.stringify(kerbSummary(kerbStats())));
    resetKerbStats();
  }

  /**
   * People on foot sharing the sidewalk (fixed step). Capsules are kinematic — infinite mass — so physics contact
   * made everyone an immovable post (the founder stopped dead against a pedestrian; pedestrians walked through each
   * other). Instead, like people do:
   *  1. Walkers look ~2.5 m ahead and sidestep someone in their way (pass on the right, or the left if that person
   *     is already to their right), easing back onto their path after.
   *  2. Contact is a bump: one stagger (Ped.bump), a pause to look round at whoever did it, sometimes an annoyed
   *     gesture. Walking pace barely moves them, running a clear stumble, sprinting a hard one; only a dead-on
   *     sprint (> 5.5 m/s, straight at them) sits them down — a short fall backwards, no flip.
   *  3. Mission characters (Vance & co.) get nudged and walk back to their spot.
   * The founder brushes past, losing a little speed per bump. founder: on foot or null; npcs: visible mission cast.
   */
  crowd(dt, founder, npcs) {
    const R2 = 0.62; // two 0.3 m shoulders, plus a hair
    const people = this.list.filter((p) => p.group.visible && !p.reacting);
    const obstacles = founder && !founder.reacting ? people.concat([founder]) : people;
    // 1. sidestep ahead of contact
    for (const p of people) {
      if (p.loiter || p.pauseT > 0) continue;
      const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw);
      for (const o of obstacles) {
        if (o === p) continue;
        const dx = o.cur.x - p.cur.x, dz = o.cur.z - p.cur.z;
        if (Math.abs(dx) > 2.6 || Math.abs(dz) > 2.6) continue;
        const fwd = dx * fx + dz * fz, lat = dx * -fz + dz * fx; // lat > 0: to their right
        if (fwd < 0.3 || fwd > 2.5 || Math.abs(lat) > 0.8) continue;
        if (!(p.avoidT > 0)) p.avoidSide = lat > 0.15 ? -1 : 1; // keep right unless they're already on our right
        p.avoidT = 0.7; p.avoidMag = 0.8;
        break;
      }
    }
    // 2. founder contact
    if (founder && !founder.reacting) {
      const fv = founder.vel, fs = Math.hypot(fv.x, fv.y);
      const hx = fs > 0.1 ? fv.x / fs : Math.sin(founder.yaw), hz = fs > 0.1 ? fv.y / fs : Math.cos(founder.yaw);
      for (const o of people.concat(npcs)) {
        const q = o.cur || o.pos;
        const dx = q.x - founder.cur.x, dz = q.z - founder.cur.z, d = Math.hypot(dx, dz) || 1e-3;
        // fires a little before shoulders meet (0.75 m), so the person is already stepping aside as they touch
        if (d > 0.75 || Math.abs(q.y - founder.cur.y) > 1.2) continue;
        if (o.talking || o.reacting) continue;
        // people part sideways when they bump: mostly out of the founder's line (the side they're already on), a
        // little away from them. Pushed straight ahead, they were just shoved along in front of the founder.
        const side = (dx * -hz + dz * hx) >= 0 ? 1 : -1;
        let ox = -hz * side * 0.95 + (dx / d) * 0.3, oz = hx * side * 0.95 + (dz / d) * 0.3;
        const ol = Math.hypot(ox, oz); ox /= ol; oz /= ol;
        const headOn = (dx * hx + dz * hz) / d;
        if (fs > 5.5 && headOn > 0.85 && o.react && o.bump) {
          // sprinted straight into: knocked onto their backside, a small hop backwards, up again in ~1.3 s
          o.react(new HitReaction({ vx: hx * 1.8, vy: 1.3, vz: hz * 1.8 }, 4, 0.5), Math.atan2(-hx, -hz));
          founder.vel.multiplyScalar(0.6);
        } else if (o.bump) {
          // one quick stumble step aside, enough to clear the founder's shoulder (0.65 m): walking ~0.45 m, running
          // ~0.6 m, sprinting ~0.65 m; the founder gives a little the other way and loses some pace, a shoulder-brush
          if (o.bump(ox, oz, Math.min(3.2, 1.8 + fs * 0.35), founder.cur.x, founder.cur.z)) {
            // a mesh walker bumped twice on one path: the founder stands in their way (the pause after a bump
            // stops the no-progress clock), so they turn back on a new path, as when anything else blocks them
            if (o.nav && o.nav.wander && (o.nav.bumps = (o.nav.bumps || 0) + 1) >= 2) o.nav.stale = true;
            this.g.chatter?.react(o, 'bump');
            founder.vel.multiplyScalar(0.85);
            founder.vel.x += hz * side * 1.4; founder.vel.y += -hx * side * 1.4;
          }
        } else if (o.shove && !(o.bumpT > 0)) {
          o.shove(ox * Math.min(2.2, 1.0 + fs * 0.25), oz * Math.min(2.2, 1.0 + fs * 0.25)); // a mission character
          o.bumpT = 0.8;
          o.emote?.('annoyed', 1.5);
          this.g.chatter?.react(o, 'bump');
          founder.vel.multiplyScalar(0.8);
        }
      }
      for (const n of npcs) if (n.bumpT > 0) n.bumpT -= dt;
    }
    // pedestrians who still touch (a sidestep came too late): a light brush apart, no fuss
    for (let i = 0; i < people.length; i++) {
      const a = people[i];
      for (let j = i + 1; j < people.length; j++) {
        const b = people[j];
        const dx = b.cur.x - a.cur.x, dz = b.cur.z - a.cur.z;
        if (Math.abs(dx) > R2 || Math.abs(dz) > R2) continue;
        const d = Math.hypot(dx, dz);
        if (d > R2 || Math.abs(b.cur.y - a.cur.y) > 1.2) continue;
        const nx = d > 1e-3 ? dx / d : 1, nz = d > 1e-3 ? dz / d : 0;
        a.bump(-nx, -nz, 0.6, b.cur.x, b.cur.z, true);
        b.bump(nx, nz, 0.6, a.cur.x, a.cur.z, true);
      }
    }
  }
  /**
   * Cars vs people (fixed step). A car striking a person at >= 4 m/s launches them far into the distance (see
   * launchVelocity: backflip, spin, splat on walls, bounce, lie down, get up); slower contact nudges them aside.
   * A fast strike near the centre of the swept path is a run-over instead (see HitReaction.stepRunover): scooped
   * onto the bonnet, low toss, skid, longer lie, shaky get-up. A glancing side clip keeps the old launch. Near-misses
   * stay on the ground. Only someone actually in the car's path reacts: their body inside the car's swept width along
   * its current arc (the turn rate bends the path), and the car < 1.2 s from reaching them at > 5 m/s.
   * They roll once per approach: 55 % sidestep out of the path with a small hop (Ped.dodge), the rest flinch where
   * they stand (and get launched if the car keeps coming). People on the pavement beside a passing car are outside
   * its path and stay planted; before, anyone within 0.8 m of the car's side dived 4.5 m sideways through the air.
   * extra: mission characters (NPC.react / NPC.dodge), treated the same way.
   * onHit(vehicle, person, speed, kind) lets feedback add sound and a small speed toll; kind is 'runover' or 'launch'.
   */
  hitCheck(vehicles, onHit, dt, extra = []) {
    this.clock = (this.clock || 0) + dt;
    const st = this.stats ||= { launch: 0, runover: 0, dodge: 0, flinch: 0, log: [] };
    const note = (k, v, ped, sp, lat, hw) => { st[k]++; if (st.log.length < 40) st.log.push({ k, sp: +sp.toFixed(1), gap: +(Math.abs(lat) - hw).toFixed(2), pave: +this.g.net.rowClearance((ped.cur || ped.pos).x, (ped.cur || ped.pos).z).toFixed(2), me: v === this.g.player.car ? 1 : 0 }); };
    const people = extra.length ? this.list.concat(extra) : this.list;
    // back on their feet after a car launch (or a sprint knockdown): maybe a line about it. A run-over gets its own
    // "I have been under a car" reactions (chatter 'runover'); both reuse the same got-up slot.
    for (const ped of people) if (ped.gotUp) { this.g.chatter?.react(ped, ped.gotUp === 'runover' ? 'runover' : ped.gotUp === 'car' ? 'hit' : 'bump'); ped.gotUp = null; }
    for (const v of vehicles) {
      const sp = Math.abs(v.speed);
      if (sp < 0.5) continue;
      const p = v.curP, h = v.heading(), fx = Math.sin(h), fz = Math.cos(h);
      const hl = v.tpl.size.z / 2 + RADIUS, hw = v.tpl.size.x / 2 + RADIUS;
      const lv = v.body.linvel();
      // path curvature from the turn rate: a positive yaw rate bends the path to the car's left (see the derivation:
      // d(forward)/dt . right = -w), so at distance s ahead the path sits -(w / sp) s^2 / 2 to the right
      const bendK = v.speed > 0 ? v.body.angvel().y / sp : 0;
      for (const ped of people) {
        const q = ped.cur || ped.pos;
        if (ped.reacting || !ped.group.visible || ped.hitCool > this.clock) continue;
        const rx = q.x - p.x, rz = q.z - p.z;
        if (Math.abs(rx) > 14 || Math.abs(rz) > 14 || Math.abs(q.y - p.y) > 2) continue;
        const lon = rx * fx + rz * fz, lat = rx * -fz + rz * fx;
        // the car's travel direction (reversing cars hit with their rear)
        const ahead = lon * (v.speed >= 0 ? 1 : -1);
        if (Math.abs(lon) < hl && Math.abs(lat) < hw) {
          // the cable car's long flank brushes people off sideways (knock / shove) instead of launching them along it,
          // through its own body; only its ends strike
          if (sp >= 4 && !(v.isTram && ahead < hl - 1.2)) {
            // dead-on and quick: run over. Glancing (lat outside the centre window) and slower strikes keep the
            // clean launch, so a side clip still flicks someone clear rather than scooping them under the car.
            // The founder keeps their shorter launch: the player is back in control quickly.
            const runover = !ped.isPlayer && isRunoverHit(sp, lat, hw);
            let hr, kind;
            if (runover) {
              const l = Math.hypot(lv.x, lv.z) || 1;
              hr = new HitReaction({ vx: 0, vy: 0, vz: 0 }, 0, 0, false, { runover: true, speed: sp, dirX: lv.x / l, dirZ: lv.z / l });
              // face along travel: the body folds forward over the bonnet and lands face-down, skidding that way
              kind = 'runover';
            } else {
              const lvec = launchVelocity(lv.x, lv.z, sp);
              // face back toward the car, so the fall reads as being knocked backwards
              hr = new HitReaction(lvec, lvec.spin, 1.6);
              kind = 'launch';
            }
            hr.kind = 'car';
            // one clear hit per approach: the reaction owns them until they are up, and a short cool-down stops the
            // same chassis re-launching them the frame they get up while still overlapping.
            ped.hitCool = this.clock + 1.2;
            ped.react(hr, runover ? Math.atan2(lv.x, lv.z) : Math.atan2(-lv.x, -lv.z));
            note(kind, v, ped, sp, lat, hw);
            onHit && onHit(v, ped, sp, kind);
          } else if (ped.knock) ped.knock(lv, lat, fx, fz, sp); // the founder: knocked aside, never carried along
          else if (sp >= 1.5 && ped.shove) ped.shove(lv.x * 0.8, lv.z * 0.8);
        } else if (!ped.isPlayer && sp > 5 && ahead > hl && (ahead - hl) / sp < 1.2 && !(ped.braveUntil > this.clock)) {
          const latP = lat + (bendK * ahead * ahead) / 2; // offset from the car's path where it will pass them
          if (Math.abs(latP) >= hw - 0.1) continue; // beside the path, not in it (a kerb-lane car passing the pavement)
          ped.braveUntil = this.clock + 2.5; // one reaction per approach
          if (!ped.dodge) continue;
          const step = Math.random() < 0.55;
          // sidestep away from the path centre, just far enough to clear the car's side (0.6-1.8 m)
          const side = Math.abs(latP) > 0.05 ? Math.sign(latP) : Math.random() < 0.5 ? -1 : 1;
          const dist = step ? Math.max(0.6, Math.min(1.8, hw - Math.abs(latP) + 0.35)) : 0;
          if (ped.dodge(-fz * side, fx * side, dist, p.x, p.z)) {
            note(step ? 'dodge' : 'flinch', v, ped, sp, latP, hw);
            this.g.chatter?.react(ped, 'dodge');
          }
        }
      }
    }
  }
  render(alpha, dt, center) {
    if (this.g.pedNav) {
      const t0 = performance.now();
      this.planCrowd(dt, center);
      if (this.st) this.st.frameMs = Math.max(this.st.frameMs, performance.now() - t0);
    }
    const cam = this.g.camera.position;
    for (const p of this.list) {
      if (p.parked) { if (p.view.visible) p.view.setVisible(false); continue; }
      const d = Math.hypot(p.cur.x - center.x, p.cur.z - center.z);
      const show = d < 50;
      if (p.view.visible !== show) p.view.setVisible(show);
      if (show) {
        p.view.render(p, alpha, dt, kerbStats());
        // run-over skid: a small dust puff off the tarmac while the body slides (a puff every ~70 ms, pooled FX)
        const r = p.reacting;
        if (r && r.runover && r.phase === 'scrape' && (r.dustT = (r.dustT || 0) - dt) <= 0) {
          r.dustT = 0.07; const q = p.group.position;
          this.g.fx?.smoke({ x: q.x, y: q.y + 0.12, z: q.z });
        }
        // far body past PED_FAR_D from the camera (2 m of hysteresis so nobody flickers between the two)
        const dc = p.group.position.distanceTo(cam);
        p.view.setFar(p.view.far ? dc > PED_FAR_D - 2 : dc > PED_FAR_D);
      } else { p.group.position.copy(p.cur); }
    }
    this.timer -= dt;
    if (this.timer > 0) return;
    this.timer = 0.4;
    // recycle far pedestrians into the ring around the player, out of view
    for (const p of this.list) {
      if (p.parked) continue; // off the street for the night: it keeps its body and spot until unpark (below)
      const d = Math.hypot(p.cur.x - center.x, p.cur.z - center.z);
      if (p.reacting || (p.nav && !p.nav.wander)) continue; // a one-off NavMesh walker (key .) finishes its walk first
      if (d > TUNE.pedRing + 25 && !this.g.isVisible(p.cur.x, p.cur.z)) {
        const sp = this.pickSpot(center, 30, TUNE.pedRing, true);
        if (sp) {
          p.edge = sp.e; p.s = sp.s;
          // with the mesh loaded: the walk-graph spot snapped onto the mesh, and a mesh walk from there next
          const nav = this.g.pedNav, q = nav && this.graph.sample(sp.e, sp.s, {}), at = nav && snapToPedMesh(nav, q.x, q.z, 3);
          p.place(at || undefined);
          // recycled into a new neighbourhood: re-tag, and a loiterer gets that block's standing clip (walkers
          // will roll their next stop idle from the new tag when they stop)
          p.tags = this.regionTags(p.cur.x, p.cur.z);
          if (p.loiter) p.view.setIdle(pickLoiter(p.tags, p.sex));
          if (at && !p.loiter) { p.waitPlan = true; p.planAt = 0; }
          this.reskin(p, center);
        }
      } else if (p.lostT > 4 && !this.g.traffic.seen(p.cur.x, p.cur.z)) {
        // stuck off their path for 4 s (a wall between them and it): put them back on it while nobody's looking
        p.lostT = 0; p.place();
      }
    }
    // Night crowd: park the surplus walkers once they are well outside the drawn crowd and out of view (the same
    // distance/visibility rules the recycle above uses), and bring them back when the day returns. Nothing is
    // deleted; a parked walker keeps its body for the next night.
    const target = this.targetWalkers();
    let walkers = this.list.filter((p) => !p.loiter && !p.parked).length;
    if (walkers > target) {
      const cand = this.list
        // out of view (behind the camera, or outside the drawn 50 m crowd) — never the people on screen
        .filter((p) => !p.loiter && !p.parked && !p.reacting && (Math.hypot(p.cur.x - center.x, p.cur.z - center.z) > 50 || !this.g.isVisible(p.cur.x, p.cur.z)))
        .sort((a, b) => Math.hypot(b.cur.x - center.x, b.cur.z - center.z) - Math.hypot(a.cur.x - center.x, a.cur.z - center.z));
      for (const p of cand) {
        if (walkers <= target) break;
        this.park(p); walkers--;
      }
    } else if (walkers < target) {
      for (const p of this.list) {
        if (walkers >= target) break;
        if (p.parked && this.unpark(p, center)) walkers++;
      }
    }
  }
}
