// The 12 graphics techniques. The order matters: shaders look them up by number.
export const EFFECTS = [
  ['Procedural noise', 'plain floor becomes stone'],
  ['Normal map', 'cracks look carved in'],
  ['Roughness map', 'puddles shine, stone stays dull'],
  ['Ambient occlusion', 'corners get darker'],
  ['HDR sky', 'moonlight and aurora in the puddles'],
  ['Soft shadows', 'walls block your glow softly'],
  ['Planar reflection', 'wet floor mirrors players and walls'],
  ['Subsurface scattering', 'light glows through crystals and edges'],
  ['Particles', 'dust floats in the air'],
  ['Volumetric light', 'light shows up in the mist'],
  ['Motion blur', 'running feels fast'],
  ['Colour grade', 'film-like contrast and colour'],
];
export const FX = { noise: 0, normal: 1, rough: 2, ao: 3, sky: 4, shadow: 5, mirror: 6, sss: 7, dust: 8, mist: 9, blur: 10, grade: 11 };
