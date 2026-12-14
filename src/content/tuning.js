// Gameplay tuning constants. Content only: no imports, no side effects.
// Units are metres, seconds, radians and newtons unless a comment says otherwise.
export const TUNE = {
  // on foot
  walkSpeed: 1.4,
  runSpeed: 3.6,
  sprintSpeed: 7.0,
  accelTime: 0.15,
  stopTime: 0.1,
  turnRate: (630 * Math.PI) / 180,
  mouseSens: 0.0025,
  // camera
  camDist: 4.4,
  camHeight: 2.05,
  camMinDist: 2.0,
  camProbe: 0.3,
  // vehicle
  engineForce: 8600,
  brakeForce: 140,
  maxSteer: 0.55,
  maxSteerHighSpeed: 0.22,
  boostForce: 1.45,
  boostTop: 1.3, // Shift boost (player-driven only): engine force x / top speed x
  suspStiffness: 30,
  suspCompression: 2.6,
  suspRelax: 3.2,
  suspRest: 0.32,
  suspTravel: 0.25,
  frictionSlip: 2.0,
  sideStiff: 1.0,
  driftRearSide: 0.33,
  gripRestore: 0.3,
  carMass: 1250,
  // streaming radii
  pedRing: 90,
  trafficRing: 175,
};
