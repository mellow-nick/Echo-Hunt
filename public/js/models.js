import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import * as C from '/shared/config.js';
import { MAPS } from '/shared/content.js';
import { generateMaze, isWall } from '/shared/maze.js';
import { playerShader } from './shaders.js';

// ---------- characters, built from simple shapes. They all face +z. ----------

// tone: 1 = the player's colour, 2 = bright (eyes), below 1 = darker
function part(geometry, tone, { at = [0, 0, 0], turn = [0, 0, 0], size = [1, 1, 1] } = {}) {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  g.applyMatrix4(new THREE.Matrix4().compose(
    new THREE.Vector3(...at), new THREE.Quaternion().setFromEuler(new THREE.Euler(...turn)), new THREE.Vector3(...size)));
  g.deleteAttribute('uv');
  g.setAttribute('aTone', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count).fill(tone), 1));
  return g;
}
const ball = (r, tone, o) => part(new THREE.SphereGeometry(r, 18, 12), tone, o);
const spike = (r, h, sides, tone, o) => part(new THREE.ConeGeometry(r, h, sides), tone, o);
const block = (w, h, d, tone, o) => part(new THREE.BoxGeometry(w, h, d), tone, o);
const eyes = (x, y, z, r = 0.1) => [-1, 1].map((s) => ball(r, 2, { at: [x * s, y, z] }));
const both = (make) => [-1, 1].map(make);

const SHAPES = [
  // Wisp: a drop of light with a ring around it
  () => [ball(0.42, 1), spike(0.3, 0.75, 14, 0.8, { at: [0, 0.05, -0.48], turn: [-Math.PI / 2, 0, 0] }),
    part(new THREE.TorusGeometry(0.62, 0.045, 8, 36), 1.3, { turn: [Math.PI / 2, 0, 0] }), ...eyes(0.16, 0.24, 0.3)],
  // Bolt: a sharp arrow with fins
  () => [spike(0.36, 1.25, 4, 1, { at: [0, 0, 0.12], turn: [Math.PI / 2, Math.PI / 4, 0], size: [1.15, 1, 0.8] }),
    ...both((s) => spike(0.22, 0.8, 3, 0.7, { at: [0.42 * s, 0, -0.32], turn: [Math.PI / 2, 0, 0.5 * s], size: [1, 1, 0.4] })),
    ...eyes(0.13, 0.24, 0.16, 0.085)],
  // Bat: a small body with wide, pointed wings
  () => [ball(0.32, 1, { size: [1, 1, 1.15] }),
    ...both((s) => spike(0.42, 0.85, 3, 0.75, { at: [0.52 * s, 0.05, -0.05], turn: [0, 0, -1.45 * s], size: [0.3, 1, 1.15] })),
    ...both((s) => spike(0.11, 0.36, 5, 1.1, { at: [0.17 * s, 0.34, 0.1], turn: [0.25, 0, -0.25 * s] })), ...eyes(0.13, 0.2, 0.27, 0.085)],
  // Moth: four round wings and feelers
  () => [ball(0.2, 1.1, { size: [1, 1, 2.3] }),
    ...both((s) => ball(0.4, 0.95, { at: [0.42 * s, 0.06, 0.12], turn: [0, 0.35 * s, 0.15 * s], size: [1, 0.16, 0.82] })),
    ...both((s) => ball(0.29, 0.65, { at: [0.34 * s, 0, -0.36], turn: [0, -0.5 * s, 0], size: [1, 0.16, 1] })),
    ...both((s) => ball(0.1, 2, { at: [0.44 * s, 0.13, 0.13], size: [1, 0.3, 1] })),
    ...both((s) => spike(0.035, 0.45, 5, 1.4, { at: [0.13 * s, 0.12, 0.58], turn: [1.2, 0, -0.45 * s] }))],
  // Owl: a big round head with huge eyes
  () => [ball(0.5, 1, { size: [1.05, 0.95, 0.95] }), ...eyes(0.21, 0.28, 0.32, 0.17),
    ...both((s) => ball(0.08, 0.15, { at: [0.22 * s, 0.39, 0.42] })),
    spike(0.09, 0.22, 4, 1.7, { at: [0, 0.2, 0.52], turn: [2, 0, 0] }),
    ...both((s) => spike(0.13, 0.36, 4, 0.8, { at: [0.33 * s, 0.42, -0.04], turn: [0, 0, -0.6 * s] })),
    ...both((s) => ball(0.3, 0.7, { at: [0.45 * s, -0.08, -0.1], size: [0.5, 0.8, 1.2] }))],
  // Golem: stacked stone blocks
  () => [block(0.72, 0.6, 0.6, 1), block(0.42, 0.34, 0.4, 1.15, { at: [0, 0.44, 0.1] }),
    ...both((s) => block(0.26, 0.42, 0.48, 0.75, { at: [0.54 * s, 0, 0.12], turn: [0, 0.12 * s, 0] })),
    ...both((s) => block(0.1, 0.09, 0.06, 2, { at: [0.11 * s, 0.5, 0.31] }))],
];
export const characterShapes = SHAPES.map((make) => mergeGeometries(make()));

// The Hunter wears a ring of spikes, whatever character they picked.
export const hunterCrown = mergeGeometries(Array.from({ length: 9 }, (_, i) => {
  const a = (i / 9) * Math.PI * 2;
  return spike(0.09, 0.36, 4, 1.25, { at: [Math.sin(a) * 0.86, 0, Math.cos(a) * 0.86], turn: [Math.PI / 2, 0, -a] });
}));

export function playerMaterial(color, time) {
  return new THREE.ShaderMaterial({
    ...playerShader,
    transparent: true,
    uniforms: { uColor: { value: new THREE.Color(color) }, uAlpha: { value: 1 }, uSss: { value: 1 }, uTime: time ?? { value: 1 } },
  });
}

// Small pictures of every character for the lobby.
export function characterPortraits(color) {
  const canvas = document.createElement('canvas');
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, preserveDrawingBuffer: true });
  renderer.setSize(128, 128, false);
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(28, 1, 0.1, 20);
  camera.position.set(0.9, 2.5, 3.1);
  camera.lookAt(0, 0, 0);
  const mesh = new THREE.Mesh(characterShapes[0].clone(), playerMaterial(color));
  mesh.rotation.y = 0.15;
  scene.add(mesh);
  const pictures = characterShapes.map((shape) => {
    mesh.geometry.dispose();
    mesh.geometry = shape.clone();
    renderer.render(scene, camera);
    return canvas.toDataURL();
  });
  mesh.geometry.dispose();
  mesh.material.dispose();
  renderer.dispose();
  renderer.forceContextLoss();
  return pictures;
}

// ---------- how each map looks ----------

// style: which pattern the stone shader paints (see heightShader)
// low / high: colours for the dark and light parts of the stone
export const THEMES = [
  { style: 0, floorScale: 9, wallScale: 6, low: '#c9d2e6', high: '#fff4e4', sky: '#ffffff', card: '#7f8b9c' },
  { style: 1, floorScale: 9, wallScale: 6, low: '#a9cfff', high: '#f2fbff', sky: '#a8d4ff', card: '#8cc4ec' },
  { style: 2, floorScale: 9, wallScale: 6, low: '#9ee089', high: '#fff0c9', sky: '#b9ffcf', card: '#7bab69' },
  { style: 3, floorScale: 8, wallScale: 8, low: '#c3b6ff', high: '#e6f1ff', sky: '#d9b3ff', card: '#9a86d8' },
];

// A little drawing of each map's layout for the vote cards.
export function mapPictures() {
  return MAPS.map((map, i) => {
    let seed = 11 + i * 7;
    const maze = generateMaze(() => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646, map.layout);
    const c = document.createElement('canvas');
    c.width = C.COLS * 6; c.height = C.ROWS * 6;
    const g = c.getContext('2d');
    g.fillStyle = '#0a1319';
    g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = THEMES[i].card;
    for (let r = 0; r < C.ROWS; r++) for (let col = 0; col < C.COLS; col++) if (isWall(maze, col, r)) g.fillRect(col * 6, r * 6, 6, 6);
    return c.toDataURL();
  });
}
