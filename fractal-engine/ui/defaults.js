// The engine's opening document and look, shared by app.js and the boot path (boot.js, ui/grow.js), which
// draws the opening view on the CPU before app.js has loaded (DESIGN.md "Progressive load").

// a room inside the scale-2.5 Mandelbox (found by sphere-tracing 14 directions from random points and
// keeping the enclosed ones), turned toward a terraced amphitheatre
export const DEFAULT = {
  formula: 'fold.box 1 · fold.sphere .5 1 · scale 2.5 · +c ×12 bail=100',
  cam: { pos: [-1.979, -1.43, -2.071], yaw: -1.156, pitch: -0.2 },
};

export const LOOK = {
  fovDeg: 70,
  aperture: 0.006,      // thin-lens radius as a fraction of the focus distance
  hue: 0.0,
  fog: 0.15,            // absorption per clearance-length: depth goes dark at the scale you are at
  exposure: 1.2,
  terrace: 0,           // terrace bands off unless asked for
  stepScale: 0.9,
  maxDist: 12,
  epsScale: 0.6,
  key: [1.0, 0.22, 0.55],
  ambient: 0.012,
  glow: 0.05,
  glowWidth: 0.004,
  iridescence: 0.35,
  spread: 1.6,
  shadowK: 10,
  maxSteps: 220,
  lamp: [1.6, 1.1, -0.4],  // key lamp offset from the camera, in clearances along right, up, forward
  lampRange: 3,            // falloff distance, in clearances
  lampPower: 3,
  // push
  pushGain: 1,
  pushExposure: 0.9,
  pushSteps: 24,
  pushSlab: 0.1,        // push draws the 4-D attractor within this distance of the slice (0: its whole shadow)
  splatMax: 4,          // px; the kernel is shrunk (energy kept) beyond this
  lyapMix: 0,           // the Lyapunov channel, 0 off, 1 on (L)
  // loop: the monitor's knobs, per pass
  loopHue: 0.045,       // hue rotation, radians
  loopSaturation: 1.03,
  loopGain: 0.99,       // with decay: below 1 nested escape-time halos, at or above 1 the set saturates
  loopContrast: 1.0,
  loopPivot: 0.15,      // contrast pivots here, in the dark
  loopDecay: 0.97,
  loopBlur: 0.6,        // texels
  loopNoise: 0.6,       // seed: sparks of the key colour
  loopField: 0.08,      // the field fed in every pass, the loop's secondary input (0 none)
};
