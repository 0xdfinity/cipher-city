// Retarget universal-animation-library (DEF- rig, A_TPose with horizontal arms) onto Rocketbox (Bip01, 42deg A-pose).
// 1) Align each mapped Rocketbox limb's bind vector (bone -> its mapped child) to the source T-pose direction.
// 2) Bake targetWorld = srcWorld * inv(srcTPoseWorld) * alignedTargetRestWorld, root travel stripped.
import * as THREE from 'three';
import { loadGLTF } from '../core/assets.js';

// [source, target, sourceChild, targetChild]
const MAP = [
  ['DEF-hips', 'Bip01_Pelvis', 'DEF-neck', 'Bip01_Neck'],
  ['DEF-spine001', 'Bip01_Spine', 'DEF-spine002', 'Bip01_Spine1'],
  ['DEF-spine002', 'Bip01_Spine1', 'DEF-spine003', 'Bip01_Spine2'],
  ['DEF-spine003', 'Bip01_Spine2', 'DEF-neck', 'Bip01_Neck'],
  ['DEF-neck', 'Bip01_Neck', 'DEF-head', 'Bip01_Head'],
  ['DEF-head', 'Bip01_Head', null, null],
];
for (const s of ['L', 'R']) {
  MAP.push(
    [`DEF-shoulder${s}`, `Bip01_${s}_Clavicle`, `DEF-upper_arm${s}`, `Bip01_${s}_UpperArm`],
    [`DEF-upper_arm${s}`, `Bip01_${s}_UpperArm`, `DEF-forearm${s}`, `Bip01_${s}_Forearm`],
    [`DEF-forearm${s}`, `Bip01_${s}_Forearm`, `DEF-hand${s}`, `Bip01_${s}_Hand`],
    [`DEF-hand${s}`, `Bip01_${s}_Hand`, `DEF-f_middle01${s}`, `Bip01_${s}_Finger2`],
    [`DEF-thigh${s}`, `Bip01_${s}_Thigh`, `DEF-shin${s}`, `Bip01_${s}_Calf`],
    [`DEF-shin${s}`, `Bip01_${s}_Calf`, `DEF-foot${s}`, `Bip01_${s}_Foot`],
    [`DEF-foot${s}`, `Bip01_${s}_Foot`, `DEF-toe${s}`, `Bip01_${s}_Toe0`],
  );
}

let srcPromise = null;
function loadSource() {
  if (!srcPromise) {
    srcPromise = loadGLTF('quaternius-animations/universal-animation-library-1.glb').then((g) => {
      const holder = new THREE.Group();
      holder.add(g.scene);
      const bones = {};
      g.scene.traverse((o) => { if (o.isBone || o.type === 'Bone' || o.name.startsWith('DEF-')) bones[o.name] = o; });
      // hide the mannequin mesh; never shown in game
      g.scene.traverse((o) => { if (o.isMesh) o.visible = false; });
      const mixer = new THREE.AnimationMixer(g.scene);
      const clips = Object.fromEntries(g.animations.map((c) => [c.name, c]));
      return { holder, root: g.scene, bones, mixer, clips };
    });
  }
  return srcPromise;
}

const _v = new THREE.Vector3(), _v2 = new THREE.Vector3();
function wpos(o, out) { return o.getWorldPosition(out); }
function wquat(o, out) { return o.getWorldQuaternion(out); }

function poseAt(src, clip, t) {
  src.mixer.stopAllAction();
  const a = src.mixer.clipAction(clip);
  a.reset().play();
  src.mixer.setTime(t);
  src.holder.updateMatrixWorld(true);
}

function sideAxis(bones, l, r) { return wpos(bones[l], new THREE.Vector3()).sub(wpos(bones[r], new THREE.Vector3())).setY(0).normalize(); }

/**
 * Build retargeted clips for one Rocketbox avatar instance (its skeleton must be in bind pose).
 * Returns { clips: {name: AnimationClip}, speeds: {name: m/s}, headRest, ratio, toeRest }.
 */
export async function retargetFor(avatarRoot) {
  const names = ['Walk_Loop', 'Jog_Fwd_Loop', 'Sprint_Loop'];
  const src = await loadSource();
  const tb = {};
  avatarRoot.traverse((o) => { if (o.isBone || o.name.startsWith("Bip01")) tb[o.name] = o; });
  const restLocal = new Map();
  for (const b of Object.values(tb)) restLocal.set(b, b.quaternion.clone());
  const restPos = new Map();
  for (const b of Object.values(tb)) restPos.set(b, b.position.clone());

  // Facing alignment: rotate the source holder so its left->right axis matches the target's.
  src.holder.quaternion.identity();
  poseAt(src, src.clips.A_TPose, 0);
  avatarRoot.updateMatrixWorld(true);
  const sAx = sideAxis(src.bones, 'DEF-thighL', 'DEF-thighR');
  const tAx = sideAxis(tb, 'Bip01_L_Thigh', 'Bip01_R_Thigh');
  const yawFix = Math.atan2(sAx.x, sAx.z) - Math.atan2(tAx.x, tAx.z);
  src.holder.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -yawFix);
  poseAt(src, src.clips.A_TPose, 0);
  const srcT = {};
  for (const [s] of MAP) srcT[s] = wquat(src.bones[s], new THREE.Quaternion());
  const srcHipT = wpos(src.bones['DEF-hips'], new THREE.Vector3());
  const srcFootT = wpos(src.bones['DEF-footL'], new THREE.Vector3());

  // Head rest height (bind pose) for the rig self-test.
  const rootInv = new THREE.Matrix4().copy(avatarRoot.matrixWorld).invert();
  const headRest = wpos(tb.Bip01_Head, new THREE.Vector3()).applyMatrix4(rootInv).y;
  const toeRest = Math.min(wpos(tb.Bip01_L_Toe0, new THREE.Vector3()).applyMatrix4(rootInv).y, wpos(tb.Bip01_R_Toe0, new THREE.Vector3()).applyMatrix4(rootInv).y);
  const tgtHip = wpos(tb.Bip01_Pelvis, new THREE.Vector3());
  const tgtFoot = wpos(tb.Bip01_L_Foot, new THREE.Vector3());
  const ratio = (tgtHip.y - tgtFoot.y) / Math.max(0.1, srcHipT.y - srcFootT.y);

  // Align target bind vectors to the source T-pose (parents first: MAP order is hierarchical).
  for (const [s, t, sc, tc] of MAP) {
    if (!sc) continue;
    const bone = tb[t];
    const dT = wpos(tb[tc], new THREE.Vector3()).sub(wpos(bone, new THREE.Vector3())).normalize();
    const dS = wpos(src.bones[sc], new THREE.Vector3()).sub(wpos(src.bones[s], new THREE.Vector3())).normalize();
    const delta = new THREE.Quaternion().setFromUnitVectors(dT, dS);
    const w = wquat(bone, new THREE.Quaternion());
    const nw = delta.multiply(w);
    const pw = wquat(bone.parent, new THREE.Quaternion());
    bone.quaternion.copy(pw.invert().multiply(nw));
    bone.updateMatrixWorld(true);
  }
  const aligned = {};
  for (const [, t] of MAP) aligned[t] = wquat(tb[t], new THREE.Quaternion());
  const bip = tb.Bip01;
  const bipParentInv = new THREE.Matrix4().copy(bip.parent.matrixWorld).invert();
  const bipRest = bip.position.clone();

  const mapIndex = Object.fromEntries(MAP.map(([, t], k) => [t, k]));
  const out = { clips: {}, speeds: {}, headRest, ratio, toeRest };
  for (const name of names) {
    const clip = src.clips[name];
    if (!clip) continue;
    const fps = 30, n = Math.max(2, Math.round(clip.duration * fps) + 1);
    const times = new Float32Array(n);
    const qTracks = MAP.map(() => new Float32Array(n * 4));
    const pTrack = new Float32Array(n * 3);
    const hip = [], footL = [];
    for (let i = 0; i < n; i++) {
      const t = Math.min(clip.duration, i / fps);
      times[i] = t;
      poseAt(src, clip, t);
      hip.push(wpos(src.bones['DEF-hips'], new THREE.Vector3()));
      footL.push(wpos(src.bones['DEF-toeL'], new THREE.Vector3()));
      // world rotations for mapped target bones, solved down the target hierarchy
      const Dm = {};
      MAP.forEach(([sn, t]) => { Dm[t] = wquat(src.bones[sn], new THREE.Quaternion()).multiply(srcT[sn].clone().invert()).multiply(aligned[t]); });
      const solve = (bone, pw) => {
        let w;
        if (Dm[bone.name]) {
          w = Dm[bone.name];
          const local = pw.clone().invert().multiply(w);
          local.toArray(qTracks[mapIndex[bone.name]], i * 4);
        } else w = pw.clone().multiply(bone.quaternion);
        for (const c of bone.children) if (c.isBone || c.name.startsWith("Bip01")) solve(c, w);
      };
      solve(bip, wquat(bip.parent, new THREE.Quaternion()));
    }
    // strip root travel: remove the linear trend of the source hips over the clip
    const h0 = hip[0], h1 = hip[n - 1];
    for (let i = 0; i < n; i++) {
      const f = i / (n - 1);
      _v.copy(hip[i]).sub(_v2.copy(h0).lerp(h1, f));
      _v.y = hip[i].y - srcHipT.y;
      _v.multiplyScalar(ratio);
      // world offset -> Bip01 parent space (direction only)
      const o = _v.clone().transformDirection(bipParentInv).multiplyScalar(_v.length());
      pTrack[i * 3] = bipRest.x + o.x; pTrack[i * 3 + 1] = bipRest.y + o.y; pTrack[i * 3 + 2] = bipRest.z + o.z;
    }
    // authored speed: planted-toe velocity relative to the hips, scaled to target size
    const minY = Math.min(...footL.map((p) => p.y));
    let vsum = 0, vc = 0;
    for (let i = 1; i < n; i++) {
      if (footL[i].y < minY + 0.02 && footL[i - 1].y < minY + 0.02) {
        const r1 = _v.copy(footL[i]).sub(hip[i]), r0 = _v2.copy(footL[i - 1]).sub(hip[i - 1]);
        vsum += Math.hypot(r1.x - r0.x, r1.z - r0.z) / (times[i] - times[i - 1]); vc++;
      }
    }
    const vs = vc ? vsum / vc : 0;
    const tracks = MAP.map(([, t], k) => new THREE.QuaternionKeyframeTrack(`${t}.quaternion`, times, qTracks[k]));
    tracks.push(new THREE.VectorKeyframeTrack('Bip01.position', times, pTrack));
    out.clips[name] = new THREE.AnimationClip(name, clip.duration, tracks);
    out.speeds[name] = vs > 0.2 ? vs * ratio : 1.4;
  }
  // restore bind pose
  for (const [b, q] of restLocal) b.quaternion.copy(q);
  for (const [b, p] of restPos) b.position.copy(p);
  avatarRoot.updateMatrixWorld(true);
  src.mixer.stopAllAction();
  return out;
}
