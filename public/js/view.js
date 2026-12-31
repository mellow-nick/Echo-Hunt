import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import * as C from '/shared/config.js';
import { kitFor } from '/shared/content.js';
import { cellToWorld, isWall } from '/shared/maze.js';
import { THEMES, characterShapes, hunterCrown, playerMaterial } from './models.js';
import { FX } from './effects.js';
import {
  MAX_ECHOES, MAX_LAMPS, crystalShader, dustShader, finalShader, floorShader, heightShader, mistShader,
  normalShader, skyShader, wallShader,
} from './shaders.js';

const WALL_HEIGHT = 1.2;
const TILT = THREE.MathUtils.degToRad(66);
const HALF_W = (C.COLS * C.CELL) / 2;
const HALF_D = (C.ROWS * C.CELL) / 2;
const FIELD_DETAIL = 8;   // pixels per maze cell in the distance map

// ratio = sharpness, mirror / mist = size compared to the screen
const LEVELS = {
  high: { ratio: 1.5, samples: 4, mirror: 0.5, mist: 0.34, steps: 7 },
  medium: { ratio: 1, samples: 2, mirror: 0.34, mist: 0.25, steps: 5 },
  low: { ratio: 0.8, samples: 0, mirror: 0.2, mist: 0.2, steps: 4 },
};

// Everything that is drawn with WebGL2 lives in this class.
export class View {
  constructor(canvas, labels) {
    this.labels = labels;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    const gl = this.renderer.getContext();
    this.version = gl instanceof WebGL2RenderingContext ? 'WebGL 2.0' : 'WebGL';

    this.renderer.setClearColor(0x000000, 0);

    // "world" holds everything the wet floor can reflect. The floor stays outside it.
    this.scene = new THREE.Scene();
    this.world = new THREE.Group();
    this.scene.add(this.world);
    this.camera = new THREE.PerspectiveCamera(32, 1, 1, 300);
    this.fx = Array(12).fill(1);
    this.quality = 'high';

    // One set of values shared by every surface.
    const list = (n, make) => ({ value: Array.from({ length: n }, make) });
    this.light = {
      uFx: { value: this.fx },
      uEcho: list(MAX_ECHOES, () => new THREE.Vector4()),
      uEchoColor: list(MAX_ECHOES, () => new THREE.Color()),
      uEchoCount: { value: 0 },
      uLamp: list(MAX_LAMPS, () => new THREE.Vector4()),
      uLampColor: list(MAX_LAMPS, () => new THREE.Color()),
      uLampCount: { value: 0 },
      uField: { value: null },
      uSky: { value: this.paint(skyShader, {}, 1024, 512).texture },
      uMoon: { value: 0 },
      uSkyTint: { value: new THREE.Color() },
      uTime: { value: 0 },
    };
    // Stone colours and textures change with the map, see setTheme.
    this.tints = { uTintLow: { value: new THREE.Color() }, uTintHigh: { value: new THREE.Color() } };
    this.floorStone = { value: null };
    this.wallStone = { value: null };
    this.floorScale = { value: 9 };
    this.wallScale = { value: 6 };
    this.painted = [];
    this.setTheme(0);
    this.mirror = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType });
    this.mist = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false });
    this.echoes = [];
    this.avatars = new Map();

    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(HALF_W * 2, HALF_D * 2).rotateX(-Math.PI / 2),
      new THREE.ShaderMaterial({
        ...floorShader,
        uniforms: { ...this.light, ...this.tints, uStone: this.floorStone, uScale: this.floorScale, uMirror: { value: this.mirror.texture }, uScreen: { value: new THREE.Vector2() } },
      }),
    );
    this.floor = floor;
    this.scene.add(floor);

    this.wallMaterial = new THREE.ShaderMaterial({ ...wallShader, uniforms: { ...this.light, ...this.tints, uStone: this.wallStone, uScale: this.wallScale } });
    this.crystalUniforms = { ...this.light, uColor: { value: new THREE.Color(C.CRYSTAL_COLOR) }, uBase: { value: 0 } };
    this.crystals = new THREE.InstancedMesh(
      crystalShape(),
      new THREE.ShaderMaterial({ ...crystalShader, uniforms: this.crystalUniforms }),
      (C.MAX_PLAYERS - 1) * C.CRYSTALS_PER_RUNNER,
    );
    this.crystals.frustumCulled = false;
    this.crystals.count = 0;
    this.crystalSpots = [];
    this.world.add(this.crystals);

    // Power-ups: a white gem that everyone can always faintly see.
    this.powerUniforms = { ...this.light, uColor: { value: new THREE.Color('#d8ccff') }, uBase: { value: 0.4 } };
    this.powers = new THREE.InstancedMesh(
      powerShape(), new THREE.ShaderMaterial({ ...crystalShader, uniforms: this.powerUniforms }), 8,
    );
    this.powers.frustumCulled = false;
    this.powers.count = 0;
    this.powerSpots = [];
    this.world.add(this.powers);

    this.halo = haloTexture();
    this.selfRing = new THREE.Mesh(
      new THREE.RingGeometry(0.82, 0.92, 40).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.75, depthTest: false }),
    );
    this.selfRing.visible = false;
    this.scene.add(this.selfRing);
    this.makeSparks();
    this.makeDust();

    this.mistPass = new FullScreenQuad(new THREE.ShaderMaterial({
      ...mistShader,
      uniforms: {
        ...this.light, uStone: this.wallStone, uSteps: { value: 7 },
        uUnproject: { value: new THREE.Matrix4() }, uEye: { value: this.camera.position },
      },
      depthTest: false,
    }));
    this.composer = new EffectComposer(this.renderer, new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 }));
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.34, 0.45, 0.8);
    this.composer.addPass(this.bloom);
    this.final = new ShaderPass(finalShader);
    Object.assign(this.final.uniforms, { uFx: { value: this.fx }, uMist: { value: this.mist.texture } });
    this.final.uniforms.uMove.value = Array.from({ length: MAX_LAMPS }, () => new THREE.Vector4());
    this.composer.addPass(this.final);

    addEventListener('resize', () => this.resize());
    this.resize();
  }

  // ---------- quality ----------

  // Slower computers get fewer pixels first, then lose the most expensive effects.
  setQuality(name) {
    this.quality = name;
    const low = name === 'low';
    for (const k of ['mirror', 'mist', 'blur']) this.fx[FX[k]] = low ? 0 : 1;
    this.bloom.enabled = !low;
    for (const target of [this.composer.renderTarget1, this.composer.renderTarget2]) {
      target.samples = LEVELS[name].samples;
      target.dispose();
    }
    this.resize();
  }

  // ---------- textures made at start-up ----------

  paint(shader, uniforms, w, h, mipmaps = true) {
    const target = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType, depthBuffer: false, wrapS: THREE.RepeatWrapping,
      wrapT: h === w ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping,
      generateMipmaps: mipmaps, minFilter: mipmaps ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter,
      anisotropy: mipmaps ? 4 : 1,
    });
    const quad = new FullScreenQuad(new THREE.ShaderMaterial({ ...shader, uniforms, depthTest: false }));
    this.renderer.setRenderTarget(target);
    quad.render(this.renderer);
    this.renderer.setRenderTarget(null);
    quad.material.dispose();
    quad.dispose();
    return target;
  }

  paintStone(wall, style, strength) {
    const height = this.paint(heightShader, { uWall: { value: wall }, uStyle: { value: style } }, 1024, 1024, false);
    const stone = this.paint(normalShader, { uHeight: { value: height.texture }, uStrength: { value: strength } }, 1024, 1024);
    height.dispose();
    this.painted.push(stone);
    return stone.texture;
  }

  // Repaints the stone and changes the colours for a map.
  setTheme(map) {
    if (this.theme === map) return;
    this.theme = map;
    const t = THEMES[map];
    for (const old of this.painted.splice(0)) old.dispose();
    this.floorStone.value = this.paintStone(0, t.style, 9);
    this.wallStone.value = this.paintStone(1, t.style, 7);
    this.floorScale.value = t.floorScale;
    this.wallScale.value = t.wallScale;
    this.tints.uTintLow.value.set(t.low);
    this.tints.uTintHigh.value.set(t.high);
    this.light.uSkyTint.value.set(t.sky);
  }

  // A small map of the maze that stores, for every spot, how far the nearest wall
  // is (for shadows) and how enclosed it is (for ambient occlusion).
  makeField(maze) {
    const w = C.COLS * FIELD_DETAIL, h = C.ROWS * FIELD_DETAIL, unit = C.CELL / FIELD_DETAIL;
    let solid = new Float32Array(w * h);
    const data = new Uint16Array(w * h * 2);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const col = Math.floor(x / FIELD_DETAIL), row = Math.floor(y / FIELD_DETAIL);
        const inside = isWall(maze, col, row);
        const px = (x + 0.5) * unit, pz = (y + 0.5) * unit;
        let best = C.CELL;
        for (let r = row - 1; r <= row + 1; r++) {
          for (let c = col - 1; c <= col + 1; c++) {
            if (isWall(maze, c, r) === inside) continue;
            const dx = Math.max(c * C.CELL - px, 0, px - (c + 1) * C.CELL);
            const dz = Math.max(r * C.CELL - pz, 0, pz - (r + 1) * C.CELL);
            best = Math.min(best, Math.hypot(dx, dz));
          }
        }
        solid[y * w + x] = inside ? 1 : 0;
        data[(y * w + x) * 2] = THREE.DataUtils.toHalfFloat(inside ? -best : best);
      }
    }
    for (const [stepX, stepY] of [[1, 0], [0, 1], [1, 0], [0, 1]]) {
      const next = new Float32Array(w * h);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          let sum = 0;
          for (let k = -3; k <= 3; k++) {
            const sx = Math.min(w - 1, Math.max(0, x + k * stepX)), sy = Math.min(h - 1, Math.max(0, y + k * stepY));
            sum += solid[sy * w + sx];
          }
          next[y * w + x] = sum / 7;
        }
      }
      solid = next;
    }
    solid.forEach((v, i) => { data[i * 2 + 1] = THREE.DataUtils.toHalfFloat(v); });
    const texture = new THREE.DataTexture(data, w, h, THREE.RGFormat, THREE.HalfFloatType);
    texture.minFilter = texture.magFilter = THREE.LinearFilter;
    texture.needsUpdate = true;
    this.light.uField.value?.dispose();
    this.light.uField.value = texture;
  }

  // Pull the camera back until the whole arena fits between the top bar and the skills.
  resize() {
    const w = innerWidth, h = innerHeight;
    const level = LEVELS[this.quality];
    const ratio = Math.min(devicePixelRatio, level.ratio);
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(w, h, false);
    this.composer.setPixelRatio(ratio);
    this.composer.setSize(w, h);
    this.mirror.setSize(Math.ceil(w * ratio * level.mirror), Math.ceil(h * ratio * level.mirror));
    this.mist.setSize(Math.ceil(w * ratio * level.mist), Math.ceil(h * ratio * level.mist));
    this.floor.material.uniforms.uScreen.value.set(Math.floor(w * ratio), Math.floor(h * ratio));
    this.mistPass.material.uniforms.uSteps.value = level.steps;
    this.final.uniforms.uAspect.value = w / h;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();

    const small = h < 520;      // phones held sideways
    const top = 1 - (2 * (small ? 40 : 76)) / h, bottom = -1 + (2 * (small ? 6 : 114)) / h;
    const corners = [-1, 1].flatMap((x) => [-1, 1].map((z) => new THREE.Vector3(x * HALF_W, z < 0 ? WALL_HEIGHT : 0, z * HALF_D)));
    let near = 10, far = 280, aim = 0;
    for (let i = 0; i < 24; i++) {
      const d = (near + far) / 2;
      let box;
      for (let k = 0; k < 6; k++) {
        this.camera.position.set(0, d * Math.sin(TILT), aim + d * Math.cos(TILT));
        this.camera.lookAt(0, 0, aim);
        this.camera.updateMatrixWorld();
        box = new THREE.Box3().setFromPoints(corners.map((c) => c.clone().project(this.camera)));
        const off = (box.max.y + box.min.y) / 2 - (top + bottom) / 2;
        aim -= (off / (box.max.y - box.min.y)) * HALF_D * 2;
      }
      const fits = box.max.x < 0.985 && box.max.y - box.min.y < top - bottom;
      if (fits) far = d; else near = d;
    }
    const cam = this.camera;
    this.mistPass.material.uniforms.uUnproject.value.multiplyMatrices(cam.matrixWorld, cam.projectionMatrixInverse);
    const size = new THREE.Vector3(C.PLAYER_RADIUS, 0, 0).project(cam).x - new THREE.Vector3().project(cam).x;
    this.final.uniforms.uMoveSize.value = size / 2;
    this.dustUniforms.uPixels.value = (h * ratio) / (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov / 2))) * 2;
  }

  setMaze(maze) {
    this.makeField(maze);
    if (this.walls) { this.world.remove(this.walls); this.walls.geometry.dispose(); this.walls.dispose(); }
    const spots = [], open = [];
    for (let row = 0; row < C.ROWS; row++) {
      for (let col = 0; col < C.COLS; col++) {
        if (!isWall(maze, col, row)) continue;
        spots.push(cellToWorld(col, row));
        const free = (dc, dr) => (col + dc < 0 || row + dr < 0 || col + dc >= C.COLS || row + dr >= C.ROWS
          || !isWall(maze, col + dc, row + dr) ? 1 : 0);
        open.push(free(1, 0), free(-1, 0), free(0, 1), free(0, -1));
      }
    }
    const box = new THREE.BoxGeometry(C.CELL, WALL_HEIGHT, C.CELL);
    box.setAttribute('aOpen', new THREE.InstancedBufferAttribute(new Float32Array(open), 4));
    this.walls = new THREE.InstancedMesh(box, this.wallMaterial, spots.length);
    this.walls.frustumCulled = false;
    const m = new THREE.Matrix4();
    spots.forEach((s, i) => this.walls.setMatrixAt(i, m.makeTranslation(s.x, WALL_HEIGHT / 2, s.z)));
    this.world.add(this.walls);
    this.echoes = [];
  }

  setCrystals(list) {
    this.crystalSpots = list;
    this.crystals.count = list.length;
  }

  setPowers(list) {
    this.powerSpots = list;
    this.powers.count = list.length;
  }

  addEcho(x, z, radius, color) {
    this.echoes.push({ x, z, radius, age: 0, color: new THREE.Color(color) });
    if (this.echoes.length > MAX_ECHOES) this.echoes.shift();
  }

  // ---------- players ----------

  avatar(id, look) {
    let a = this.avatars.get(id);
    if (a && ['hunter', 'color', 'name', 'character'].every((k) => a[k] === look[k])) return a;
    if (a) this.removeAvatar(id);
    const material = playerMaterial(look.color, this.light.uTime);
    const body = new THREE.Group();
    const model = new THREE.Mesh(characterShapes[look.character] ?? characterShapes[0], material);
    model.scale.setScalar(1.25);
    body.add(model);
    const crown = look.hunter ? new THREE.Mesh(hunterCrown, material) : null;
    if (crown) body.add(crown);
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({
      map: this.halo, color: look.color, transparent: true, opacity: 0, depthTest: false, blending: THREE.AdditiveBlending,
    }));
    halo.scale.setScalar(3.4);
    const label = document.createElement('span');
    label.textContent = look.name;
    label.style.color = `color-mix(in srgb, ${look.color} 45%, white)`;
    this.labels.append(label);
    this.world.add(body, halo);
    a = { ...look, body, model, crown, halo, label, material, uniforms: material.uniforms, alpha: 0, seen: false, x: 0, z: 0, vx: 0, vz: 0, turn: 0 };
    this.avatars.set(id, a);
    return a;
  }

  // A speech bubble over a player. It only shows while you can see them.
  say(id, text) {
    const a = this.avatars.get(id);
    if (!a) return;
    a.label.dataset.say = text;
    clearTimeout(a.quiet);
    a.quiet = setTimeout(() => { delete a.label.dataset.say; }, 2500);
  }

  removeAvatar(id) {
    const a = this.avatars.get(id);
    if (!a) return;
    this.world.remove(a.body, a.halo);
    a.material.dispose();
    a.halo.material.dispose();
    a.label.remove();
    this.avatars.delete(id);
  }

  clearAvatars() { for (const id of [...this.avatars.keys()]) this.removeAvatar(id); }

  // ---------- sparks for tags and crystals ----------

  makeSparks() {
    const n = 160;
    this.sparks = Array.from({ length: n }, () => ({ life: 0, v: new THREE.Vector3() }));
    this.sparkNext = 0;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3).fill(-999), 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    this.sparkPoints = new THREE.Points(g, new THREE.PointsMaterial({
      size: 0.3, vertexColors: true, map: this.halo, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    this.sparkPoints.frustumCulled = false;
    this.world.add(this.sparkPoints);
  }

  makeDust() {
    const n = 700, spots = new Float32Array(n * 3), seeds = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      spots.set([(Math.random() * 2 - 1) * HALF_W, 0.3 + Math.random() * 2.2, (Math.random() * 2 - 1) * HALF_D], i * 3);
      seeds[i] = Math.random();
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(spots, 3));
    g.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
    this.dustUniforms = { ...this.light, uPixels: { value: 1000 } };
    this.dust = new THREE.Points(g, new THREE.ShaderMaterial({
      ...dustShader, uniforms: this.dustUniforms, transparent: true, depthWrite: false,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    }));
    this.dust.frustumCulled = false;
    this.scene.add(this.dust);
  }

  burst(x, z, color, count = 30) {
    const { position } = this.sparkPoints.geometry.attributes;
    for (let i = 0; i < count; i++) {
      const k = this.sparkNext++ % this.sparks.length;
      const angle = Math.random() * Math.PI * 2, speed = 2 + Math.random() * 6;
      this.sparks[k] = {
        life: 1, color: new THREE.Color(color),
        v: new THREE.Vector3(Math.cos(angle) * speed, 2 + Math.random() * 4, Math.sin(angle) * speed),
      };
      position.setXYZ(k, x, 0.6, z);
    }
  }

  // ---------- draw one frame ----------

  // frame = { self: {id,x,z,glow}|null, others: Map(id -> {x,z}), looks: Map, crystalBits, moon, seeCrystals }
  render(dt, now, frame) {
    this.echoes = this.echoes.filter((e) => (e.age += dt) * C.ECHO_SPEED < e.radius + (e.radius < 8 ? 12 : 30));
    for (let i = 0; i < MAX_ECHOES; i++) {
      const e = this.echoes[i];
      const slot = this.light.uEcho.value[i];
      if (e) { slot.set(e.x, e.z, e.age, e.radius); this.light.uEchoColor.value[i].copy(e.color); } else slot.set(0, 0, 0, 0);
    }
    this.light.uEchoCount.value = Math.min(this.echoes.length, MAX_ECHOES);
    this.light.uTime.value = now;
    this.light.uMoon.value += (frame.moon - this.light.uMoon.value) * (1 - Math.exp(-dt * 2.5));

    this.crystalUniforms.uBase.value = frame.seeCrystals ? 0.16 + 0.07 * Math.sin(now * 3) : 0;
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
    this.crystalSpots.forEach(([x, z], i) => {
      const size = frame.crystalBits & (1 << i) ? 1 : 0;
      q.setFromAxisAngle(up, now * 1.4 + i);
      m.compose(new THREE.Vector3(x, 0.65 + Math.sin(now * 2 + i) * 0.08, z), q, new THREE.Vector3(size, size * 1.35, size));
      this.crystals.setMatrixAt(i, m);
    });
    this.crystals.instanceMatrix.needsUpdate = true;
    this.powerUniforms.uBase.value = 0.38 + 0.14 * Math.sin(now * 4);
    this.powerSpots.forEach(([x, z], i) => {
      q.setFromAxisAngle(up, -now * 2 + i * 2);
      m.compose(new THREE.Vector3(x, 0.8 + Math.sin(now * 2.6 + i) * 0.12, z), q, new THREE.Vector3(1, 1, 1));
      this.powers.setMatrixAt(i, m);
    });
    this.powers.instanceMatrix.needsUpdate = true;

    for (const a of this.avatars.values()) a.seen = false;
    const place = (id, x, z) => {
      const look = frame.looks.get(id);
      if (!look) return;
      const a = this.avatar(id, look);
            // Speed, used for motion blur. A big jump means they just appeared.
      const vx = (x - a.x) / Math.max(dt, 0.001), vz = (z - a.z) / Math.max(dt, 0.001);
      const real = a.alpha > 0.1 && Math.hypot(vx, vz) < 40, k = real ? 1 - Math.exp(-dt * 30) : 1;
      a.vx += ((real ? vx : 0) - a.vx) * k;
      a.vz += ((real ? vz : 0) - a.vz) * k;
      a.seen = true; a.x = x; a.z = z;
    };
    for (const [id, p] of frame.others) place(id, p.x, p.z);
    if (frame.self) place(frame.self.id, frame.self.x, frame.self.z);

    const point = new THREE.Vector3(), back = new THREE.Vector3();
    let lamps = 0, moves = 0;
    for (const [id, a] of this.avatars) {
      a.alpha += ((a.seen ? 1 : 0) - a.alpha) * (1 - Math.exp(-dt * (a.seen ? 18 : 6)));
      if (!a.seen && a.alpha < 0.02) { this.removeAvatar(id); continue; }
      a.body.position.set(a.x, 0.85 + Math.sin(now * 2.2 + id) * 0.06, a.z);   // hovering, so the reflection shows
      // Turn towards the way they are moving, and lean into a run.
      const pace = Math.hypot(a.vx, a.vz);
      if (pace > 1) {
        const want = Math.atan2(a.vx, a.vz);
        a.turn += Math.atan2(Math.sin(want - a.turn), Math.cos(want - a.turn)) * (1 - Math.exp(-dt * 14));
      }
      a.model.rotation.set(Math.min(pace / 9, 1) * 0.35, a.turn, 0, 'YXZ');
      if (a.crown) a.crown.rotation.y = now * 1.6;
      const faint = id === frame.self?.id && frame.self.ghost ? 0.35 : 1;
      a.uniforms.uAlpha.value = a.alpha * faint;
      a.uniforms.uSss.value = this.fx[FX.sss];
      if (lamps < MAX_LAMPS) {
        const own = id === frame.self?.id;
        const size = kitFor(a.hunter ? 'hunter' : 'runner', a.character).glow;
        this.light.uLamp.value[lamps].set(a.x, a.z, size, a.alpha * (own ? 1.05 : 0.8));
        this.light.uLampColor.value[lamps++].copy(a.uniforms.uColor.value);
      }
      if (pace > 7.5 && moves < MAX_LAMPS) {      // only running is this fast
        point.copy(a.body.position).project(this.camera);
        back.copy(a.body.position);
        back.x -= a.vx * 0.085; back.z -= a.vz * 0.085;
        back.project(this.camera);
        this.final.uniforms.uMove.value[moves++].set((point.x + 1) / 2, (point.y + 1) / 2, (point.x - back.x) / 2, (point.y - back.y) / 2);
      }
      a.halo.position.copy(a.body.position);
      a.halo.material.opacity = a.alpha * (a.hunter ? 0.34 : 0.26);
      point.set(a.x, 1.8, a.z - 0.75).project(this.camera);
      a.label.style.transform = `translate(${((point.x + 1) / 2) * innerWidth}px, ${((1 - point.y) / 2) * innerHeight}px) translate(-50%, -100%)`;
      a.label.style.opacity = a.alpha;
    }
    this.light.uLampCount.value = lamps;
    this.final.uniforms.uMoveCount.value = moves;
    this.selfRing.visible = this.hasSelf = !!frame.self;
    if (frame.self) {
      this.selfRing.position.set(frame.self.x, 0.06, frame.self.z);
      this.selfRing.material.color.set(frame.looks.get(frame.self.id)?.color ?? '#fff');
    }

    const { position, color } = this.sparkPoints.geometry.attributes;
    this.sparks.forEach((s, i) => {
      if (s.life <= 0) return;
      s.life -= dt * 1.6;
      s.v.y -= 12 * dt;
      position.setXYZ(i, position.getX(i) + s.v.x * dt, Math.max(0.1, position.getY(i) + s.v.y * dt), position.getZ(i) + s.v.z * dt);
      const k = Math.max(0, s.life);
      color.setXYZ(i, s.color.r * k, s.color.g * k, s.color.b * k);
    });
    position.needsUpdate = color.needsUpdate = true;

    this.dust.visible = this.fx[FX.dust] > 0;
    if (this.fx[FX.mirror]) this.renderMirror();
    if (this.fx[FX.mist]) {
      this.renderer.setRenderTarget(this.mist);
      this.mistPass.render(this.renderer);
      this.renderer.setRenderTarget(null);
    }
    this.final.uniforms.uTime.value = now;
    this.composer.render();
  }

  // Draw the world upside down into a smaller picture. The floor then shows that
  // picture in its wet parts, which looks like a real reflection.
  renderMirror() {
    this.floor.visible = this.selfRing.visible = this.dust.visible = false;
    this.world.scale.y = -1;
    this.renderer.setRenderTarget(this.mirror);
    this.renderer.clear();
    this.renderer.render(this.scene, this.camera);
    this.renderer.setRenderTarget(null);
    this.world.scale.y = 1;
    this.floor.visible = true;
    this.selfRing.visible = this.hasSelf;
    this.dust.visible = this.fx[FX.dust] > 0;
  }
}

// Three pointed crystals growing from one base.
function crystalShape() {
  return mergeGeometries([[0, 0, 1, 0], [0.24, -0.14, 0.62, -0.5], [-0.22, -0.16, 0.55, 0.55]].map(([x, y, size, lean]) =>
    new THREE.OctahedronGeometry(0.4 * size).scale(0.72, 1.35, 0.72).rotateZ(lean).translate(x, y, x * 0.6)));
}

// Power-ups: a round gem inside a ring.
function powerShape() {
  return mergeGeometries([
    new THREE.IcosahedronGeometry(0.27),
    new THREE.TorusGeometry(0.46, 0.05, 6, 22).toNonIndexed(),
  ]);
}

function haloTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const fade = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  fade.addColorStop(0, 'rgba(255,255,255,1)');
  fade.addColorStop(0.35, 'rgba(255,255,255,.3)');
  fade.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = fade;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}
