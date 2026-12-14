// Cold-load establishing shot: overview -> GPU pallet -> the founder's normal chase camera. Test mode skips it so
// screenshots and self-tests always measure the ordinary spawn view. Any input ends it immediately.
import * as THREE from 'three';

const smooth = (t) => t * t * (3 - 2 * t);

export class Intro {
  constructor(game, gpuSpot) {
    this.g = game; this.active = true; this.t = 0;
    this.from = new THREE.Vector3(); this.to = new THREE.Vector3(); this.look = new THREE.Vector3();
    const s = game.spawn;
    this.overview = new THREE.Vector3(s.x - s.fx * 85 - s.rx * 75, 125, s.z - s.fz * 85 - s.rz * 75);
    this.gpu = new THREE.Vector3(gpuSpot.x, (gpuSpot.y ?? game.founder.cur.y) + 1.2, gpuSpot.z);
    this.gpuCam = new THREE.Vector3(gpuSpot.x + s.rx * 8 - s.fx * 7, game.founder.cur.y + 4.5, gpuSpot.z + s.rz * 8 - s.fz * 7);
    this.end = new THREE.Vector3(s.x - s.fx * 4.4, game.founder.cur.y + 2.05, s.z - s.fz * 4.4);
    game.hud.root.style.opacity = '0';
    this.skip = () => this.finish();
    addEventListener('keydown', this.skip, { capture: true });
    addEventListener('pointerdown', this.skip, { capture: true });
  }
  finish() {
    if (!this.active) return;
    this.active = false;
    removeEventListener('keydown', this.skip, true); removeEventListener('pointerdown', this.skip, true);
    this.g.hud.root.style.opacity = '1';
    this.g.camera.position.copy(this.end); this.g.camera.lookAt(this.g.founder.cur.x, this.g.founder.cur.y + 1.2, this.g.founder.cur.z);
  }
  update(dt) {
    if (!this.active) return false;
    this.t += dt;
    const cam = this.g.camera, f = this.g.founder.cur;
    if (this.t < 3.2) {
      const u = smooth(this.t / 3.2);
      cam.position.lerpVectors(this.overview, this.from.set(this.g.spawn.x - this.g.spawn.fx * 28, 38, this.g.spawn.z - this.g.spawn.fz * 28), u);
      this.look.lerpVectors(this.from.set(this.g.spawn.x, 0, this.g.spawn.z), this.gpu, u);
    } else if (this.t < 6.8) {
      const u = smooth((this.t - 3.2) / 3.6);
      cam.position.lerpVectors(this.from.set(this.g.spawn.x - this.g.spawn.fx * 28, 38, this.g.spawn.z - this.g.spawn.fz * 28), this.gpuCam, u);
      this.look.copy(this.gpu);
    } else if (this.t < 7.6) {
      cam.position.copy(this.gpuCam); this.look.copy(this.gpu);
    } else if (this.t < 10.4) {
      const u = smooth((this.t - 7.6) / 2.8);
      cam.position.lerpVectors(this.gpuCam, this.end, u);
      this.look.lerpVectors(this.gpu, this.to.set(f.x, f.y + 1.2, f.z), u);
    } else { this.finish(); return false; }
    cam.lookAt(this.look); cam.updateMatrixWorld();
    return true;
  }
}
