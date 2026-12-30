import { CELL, COLS, ECHO_SPEED, ROWS } from '/shared/config.js';

export const MAX_ECHOES = 24;
export const MAX_LAMPS = 8;

const SIZE = `vec2(${(COLS * CELL).toFixed(1)}, ${(ROWS * CELL).toFixed(1)})`;

// ============================================================================
// Lighting shared by the floor, walls, crystals, dust and mist.
// Nothing uses normal scene lights: every pixel works out its own light from the
// echoes, the players' glows and the moon.
//
// An echo arrives as (x, z, age, radius) plus a colour. The edge of its ring is
// at age * speed. Pixels on the edge are brightest, and pixels the ring has
// already passed fade out slowly behind it.
// ============================================================================
const common = /* glsl */ `
  uniform float uFx[12];             // 1 = technique on, 0 = off (see effects.js)
  uniform vec4 uEcho[${MAX_ECHOES}];
  uniform vec3 uEchoColor[${MAX_ECHOES}];
  uniform int uEchoCount;
  uniform vec4 uLamp[${MAX_LAMPS}];  // glow around each visible player: x, z, size, strength
  uniform vec3 uLampColor[${MAX_LAMPS}];
  uniform int uLampCount;
  uniform sampler2D uField;          // r = distance to the nearest wall, g = how enclosed a spot is
  uniform sampler2D uSky;
  uniform float uMoon;
  uniform vec3 uSkyTint;
  uniform float uTime;
  const vec3 MOON_DIR = vec3(0.42, 0.80, -0.43);

  vec2 field(vec2 p) { return textureLod(uField, p / ${SIZE} + 0.5, 0.0).rg; }

  // [6] SOFT SHADOWS. Walk from the pixel towards the light. The closest the walk
  // gets to a wall decides how soft the edge of the shadow is.
  float softShadow(vec2 p, vec2 lightAt) {
    if (uFx[5] < 0.5) return 1.0;
    vec2 d = lightAt - p;
    float len = length(d), t = 0.1, open = 1.0;
    d /= max(len, 0.001);
    for (int i = 0; i < 16; i++) {
      if (t >= len) break;
      float h = field(p + d * t).r;
      if (h < 0.01) return 0.0;
      open = min(open, 6.0 * h / t);
      t += clamp(h, 0.12, 0.7);
    }
    return smoothstep(0.0, 1.0, open);
  }

  float moonShadow(vec2 p) {
    if (uFx[5] < 0.5) return 1.0;
    vec2 d = normalize(MOON_DIR.xz);
    float t = 0.05, open = 1.0;
    for (int i = 0; i < 10; i++) {
      float h = field(p + d * t).r;
      if (h < 0.01) return 0.0;
      open = min(open, 5.0 * h / t);
      t += clamp(h, 0.08, 0.4);
      if (t > 0.95) break;
    }
    return smoothstep(0.0, 1.0, open);
  }

  // [5] HDR SKY, looked up by direction. Rough surfaces read a blurrier copy.
  vec3 sky(vec3 d, float rough) {
    vec2 uv = vec2(atan(d.z, d.x) * 0.1591549 + 0.5, asin(clamp(d.y, -1.0, 1.0)) * 0.3183099 + 0.5);
    return textureLod(uSky, uv, rough * 6.0).rgb * uSkyTint;
  }

  float shine(vec3 n, vec3 l, vec3 v, float rough) {
    float power = mix(260.0, 5.0, sqrt(rough));
    return pow(max(dot(n, normalize(l + v)), 0.0), power) * (power + 8.0) * 0.03 * (1.0 - rough * 0.7);
  }

  struct Lit { vec3 wash; vec3 gloss; vec3 ring; vec3 raw; };

  // from: where shadows are measured (just outside the wall for wall sides)
  Lit gatherLight(vec3 pos, vec3 n, vec3 v, float rough, vec2 from) {
    Lit o = Lit(vec3(0.0), vec3(0.0), vec3(0.0), vec3(0.0));
    for (int i = 0; i < ${MAX_ECHOES}; i++) {
      if (i >= uEchoCount) break;
      vec4 e = uEcho[i];
      vec2 to = e.xy - pos.xz;
      float d = length(to);
      if (d > e.w) continue;
      float behind = e.z * ${ECHO_SPEED.toFixed(1)} - d;
      if (behind < -0.5) continue;
      float reach = smoothstep(e.w, e.w * 0.45, d);
      float after = behind < 0.0 ? 0.0 : exp(-behind * 0.13);
      float edge = exp(-behind * behind * 14.0);
      float ripple = behind > 0.0 ? 0.35 * exp(-behind * 1.1) * pow(0.5 + 0.5 * cos(behind * 6.5), 4.0) : 0.0;
      vec3 l = normalize(vec3(to.x, 1.6 - pos.y, to.y));
      vec3 c = uEchoColor[i] * reach;
      o.wash += c * after * (0.4 + 0.75 * max(dot(n, l), 0.0));
      o.gloss += c * (after * 0.6 + edge) * shine(n, l, v, rough);
      o.ring += c * (edge + ripple);
      o.raw += c * after;
    }
    for (int i = 0; i < ${MAX_LAMPS}; i++) {
      if (i >= uLampCount) break;
      vec4 g = uLamp[i];
      vec2 to = g.xy - pos.xz;
      float d = length(to);
      if (d > g.z) continue;
      float fall = smoothstep(g.z, 0.0, d);
      fall *= fall * g.w;
      vec3 l = normalize(vec3(to.x, 0.95 - pos.y, to.y));
      vec3 c = uLampColor[i] * fall;
      float s = softShadow(from, g.xy);
      o.wash += c * s * (0.35 + 0.9 * max(dot(n, l), 0.0));
      o.gloss += c * s * shine(n, l, v, rough);
      o.raw += c;
    }
    return o;
  }
`;

// Turns a stored normal back into a direction. [2] NORMAL MAP
const unpack = /* glsl */ `
  uniform sampler2D uStone;    // rg = normal, b = roughness, a = colour
  uniform vec3 uTintLow, uTintHigh;   // each map has its own stone colours
  uniform float uScale;
  vec3 tint(float color) { return mix(uTintLow, uTintHigh, smoothstep(0.15, 0.6, color)); }
  vec3 stoneNormal(vec4 s) {
    vec2 xz = uFx[1] > 0.5 ? s.rg : vec2(0.0);
    return normalize(vec3(xz.x, sqrt(max(1.0 - dot(xz, xz), 0.05)), xz.y));
  }
`;

export const floorShader = {
  vertexShader: /* glsl */ `
    varying vec3 vWorld;
    void main() {
      vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
      gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    ${common}
    ${unpack}
    uniform sampler2D uMirror;
    uniform vec2 uScreen;
    varying vec3 vWorld;
    void main() {
      vec2 p = vWorld.xz;
      vec4 stone = texture2D(uStone, p / uScale);
      vec3 n = stoneNormal(stone);
      vec3 v = normalize(cameraPosition - vWorld);
      vec3 color = uFx[0] > 0.5 ? stone.a * tint(stone.a) : vec3(0.42);
      float rough = uFx[2] > 0.5 ? stone.b : 0.75;             // [3] ROUGHNESS MAP
      float wet = 1.0 - rough;
      float ao = uFx[3] > 0.5 ? mix(1.0, 0.12, smoothstep(0.1, 0.62, field(p).g)) : 1.0;  // [4] AMBIENT OCCLUSION

      Lit lit = gatherLight(vWorld, n, v, rough, p);
      vec3 c = lit.wash * color * ao * 0.62 + lit.gloss * 0.5 + lit.ring * (0.55 + color * 0.8);

      if (uFx[5] > 0.5) {      // the soft shadow each hovering player drops on the floor
        for (int i = 0; i < ${MAX_LAMPS}; i++) {
          if (i >= uLampCount) break;
          c *= mix(1.0, smoothstep(0.1, 1.05, distance(uLamp[i].xy, p)) * 0.75 + 0.25, min(uLamp[i].w, 1.0));
        }
      }

      vec3 bounce = reflect(-v, n);
      vec3 overhead = vec3(0.0);
      if (uFx[4] > 0.5) {
        float moonlit = moonShadow(p) * max(dot(n, MOON_DIR), 0.0);
        c += color * ao * uMoon * (sky(vec3(0.0, 1.0, 0.0), 1.0) * 0.5 + vec3(0.42, 0.55, 0.72) * 0.34 * moonlit);
        overhead = sky(bounce, rough) * (0.015 + uMoon * 0.42);
      }
      vec4 mirror = vec4(0.0);
      if (uFx[6] > 0.5) {                                      // [7] PLANAR REFLECTION
        vec2 uv = gl_FragCoord.xy / uScreen + n.xz * vec2(0.012, 0.018);
        mirror = texture2D(uMirror, uv);
      }
      vec3 reflected = mirror.rgb * 1.5 + overhead * (1.0 - clamp(mirror.a, 0.0, 1.0));
      c += reflected * mix(0.07, 0.8, wet * wet) * mix(ao, 1.0, 0.6);
      gl_FragColor = vec4(c, 1.0);
      #include <colorspace_fragment>
    }`,
};

export const wallShader = {
  vertexShader: /* glsl */ `
    attribute vec4 aOpen;    // 1 where the neighbour is a corridor: +x, -x, +z, -z
    varying vec3 vWorld, vLocal, vN;
    varying vec4 vOpen;
    void main() {
      vLocal = position;
      vN = normal;
      vOpen = aOpen;
      vWorld = (modelMatrix * instanceMatrix * vec4(position, 1.0)).xyz;
      gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    ${common}
    ${unpack}
    varying vec3 vWorld, vLocal, vN;
    varying vec4 vOpen;
    void main() {
      vec3 pos = vec3(vWorld.x, abs(vWorld.y), vWorld.z);      // abs: also used for the mirrored copy
      vec3 v = normalize(cameraPosition - pos);
      bool top = vN.y > 0.5;
      bool alongX = abs(vN.z) > 0.5;
      vec2 uv = top ? pos.xz : (alongX ? vec2(pos.x, pos.y + pos.z) : vec2(pos.z, pos.y + pos.x));
      vec4 stone = texture2D(uStone, uv / uScale);
      vec3 t = stoneNormal(stone);
      vec3 n = top ? t : normalize(vN * t.y + (alongX ? vec3(t.x, t.z, 0.0) : vec3(0.0, t.z, t.x)));
      vec3 color = uFx[0] > 0.5 ? stone.a * tint(stone.a) : vec3(0.45);
      float rough = uFx[2] > 0.5 ? mix(stone.b, 1.0, 0.25) : 0.75;

      Lit lit = gatherLight(pos, n, v, rough, pos.xz + vN.xz * 0.16);
      vec4 gap = vec4(1.0 - vLocal.x, 1.0 + vLocal.x, 1.0 - vLocal.z, 1.0 + vLocal.z) + (1.0 - vOpen) * 9.0;
      float edge = min(min(gap.x, gap.y), min(gap.z, gap.w));  // distance to the nearest open side
      float outline = smoothstep(0.1, 0.03, edge);

      vec3 c;
      if (top) {
        c = lit.raw * color * 0.05 + lit.ring * (0.12 + color * 0.25);
        c += (lit.raw + lit.ring * 0.5) * outline * 0.95;
        if (uFx[7] > 0.5) c += lit.raw * vec3(1.0, 0.86, 0.8) * exp(-edge * 4.5) * 0.42 * color * 2.0;  // [8] SSS
        c += lit.gloss * 0.12;
      } else {
        float ao = uFx[3] > 0.5 ? mix(0.25, 1.0, smoothstep(0.0, 0.8, pos.y)) : 1.0;
        c = lit.wash * color * ao * 1.25 + lit.gloss * 0.4 + lit.ring * (0.35 + color * 0.6);
        if (uFx[7] > 0.5) c += lit.raw * vec3(1.0, 0.86, 0.8) * smoothstep(0.65, 1.2, pos.y) * 0.3;
      }
      if (uFx[4] > 0.5) {
        c += color * uMoon * (sky(vec3(n.x, abs(n.y) + 0.3, n.z), 1.0) * 0.4
          + vec3(0.42, 0.55, 0.72) * max(dot(n, MOON_DIR), 0.0) * (top ? 0.13 : 0.3));
        c += vec3(0.42, 0.55, 0.72) * uMoon * (top ? outline * 0.22 : 0.0);
      } else if (top) c += uMoon * outline * vec3(0.12, 0.16, 0.2);
      gl_FragColor = vec4(c, 1.0);
      #include <colorspace_fragment>
    }`,
};

export const crystalShader = {
  vertexShader: /* glsl */ `
    varying vec3 vWorld, vN, vLocal;
    void main() {
      mat4 m = modelMatrix * instanceMatrix;
      vLocal = position;
      vWorld = (m * vec4(position, 1.0)).xyz;
      vN = normalize(mat3(m) * normal);
      gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    ${common}
    uniform vec3 uColor;
    uniform float uBase;     // Runners can faintly see crystals, the Hunter can't
    varying vec3 vWorld, vN, vLocal;
    void main() {
      vec3 pos = vec3(vWorld.x, abs(vWorld.y), vWorld.z);
      vec3 n = normalize(vN), v = normalize(cameraPosition - pos);
      Lit lit = gatherLight(pos, n, v, 0.15, pos.xz);
      float light = clamp(dot(lit.wash + lit.ring, vec3(0.5)), 0.0, 1.6) + uBase;
      float facet = 0.4 + 0.6 * abs(dot(n, normalize(vec3(0.4, 0.8, 0.45))));
      vec3 c = uColor * facet * light;
      if (uFx[7] > 0.5) {    // [8] SUBSURFACE SCATTERING: light leaks out where the crystal is thin
        float thin = 1.0 - abs(dot(n, v));
        c += vec3(1.0, 0.45, 0.12) * light * (0.35 + 0.9 * thin * thin) + uColor * light * exp(-length(vLocal) * 3.5) * 1.6;
      }
      c += lit.gloss * 1.4;
      if (uFx[4] > 0.5) c += sky(reflect(-v, n), 0.1) * light * 0.4;
      gl_FragColor = vec4(c, 1.0);
      #include <colorspace_fragment>
    }`,
};

export const playerShader = {
  vertexShader: /* glsl */ `
    attribute float aTone;
    varying vec3 vN, vView, vLocal;
    varying float vTone;
    void main() {
      vTone = aTone;
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      vLocal = position;
      vN = normalize(normalMatrix * normal);
      vView = normalize(-mv.xyz);
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: /* glsl */ `
    uniform vec3 uColor;
    uniform float uAlpha, uSss, uTime;
    varying vec3 vN, vView, vLocal;
    varying float vTone;
    void main() {
      float face = max(dot(normalize(vN), normalize(vView)), 0.0);
      float rim = pow(1.0 - face, 2.0);
      vec3 c = uColor * (0.75 + rim * 0.9);
      if (uSss > 0.5) {      // [8] a bright core glowing through a cloudy skin
        float cloud = 0.5 + 0.5 * sin(vLocal.x * 9.0 + sin(vLocal.y * 8.0 + uTime * 1.7) * 1.6 + vLocal.z * 7.0 - uTime);
        c = uColor * (0.34 + 0.3 * cloud + rim * 0.75) + mix(uColor, vec3(1.0), 0.3) * pow(face, 3.0) * 0.8;
      }
      vec3 up = normalize(vec3(0.3, 0.8, 0.5));
      c *= 0.62 + 0.5 * max(dot(normalize(vN), up), 0.0);     // a little shading so shapes read clearly
      c *= min(vTone, 1.5);
      if (vTone > 1.9) c = vec3(1.25);                         // eyes
      gl_FragColor = vec4(c, uAlpha);
      #include <colorspace_fragment>
    }`,
};

// [9] PARTICLES: dust that only shows up when light touches it.
export const dustShader = {
  vertexShader: /* glsl */ `
    ${common}
    attribute float aSeed;
    uniform float uPixels;
    varying vec3 vColor;
    void main() {
      vec3 p = position;
      p.x += sin(uTime * 0.23 + aSeed * 40.0) * 0.9;
      p.z += cos(uTime * 0.19 + aSeed * 71.0) * 0.9;
      p.y += sin(uTime * 0.31 + aSeed * 23.0) * 0.35;
      Lit lit = gatherLight(p, vec3(0.0, 1.0, 0.0), vec3(0.0, 1.0, 0.0), 1.0, p.xz);
      float inWall = step(field(p.xz).r, 0.0) * step(p.y, 1.2);
      vColor = (lit.raw * 0.55 + lit.ring * 1.6 + vec3(0.4, 0.55, 0.7) * uMoon * 0.22) * (0.4 + aSeed) * (1.0 - inWall);
      vec4 mv = modelViewMatrix * vec4(p, 1.0);
      gl_PointSize = uPixels * (0.045 + 0.075 * aSeed) / -mv.z;
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: /* glsl */ `
    varying vec3 vColor;
    void main() {
      float d = length(gl_PointCoord - 0.5) * 2.0;
      gl_FragColor = vec4(vColor * smoothstep(1.0, 0.0, d), 1.0);
      #include <colorspace_fragment>
    }`,
};

const fullScreen = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

// [10] VOLUMETRIC LIGHT: step through the mist along each line of sight and add up
// the light found at every step. Walls cut shafts into it.
export const mistShader = {
  vertexShader: fullScreen,
  fragmentShader: /* glsl */ `
    ${common}
    uniform mat4 uUnproject;
    uniform vec3 uEye;
    uniform int uSteps;
    uniform sampler2D uStone;
    varying vec2 vUv;
    void main() {
      vec4 far = uUnproject * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
      vec3 ray = normalize(far.xyz / far.w - uEye);
      const float TOP = 2.3;
      float a = (TOP - uEye.y) / ray.y, b = -uEye.y / ray.y;
      float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
      vec3 sum = vec3(0.0);
      for (int s = 0; s < 10; s++) {
        if (s >= uSteps) break;
        vec3 p = uEye + ray * mix(a, b, (float(s) + jitter) / float(uSteps));
        if (field(p.xz).r < 0.0 && p.y < 1.2) continue;
        float cloud = textureLod(uStone, p.xz / 23.0 + uTime * vec2(0.006, 0.004), 3.0).a
                    + textureLod(uStone, p.xz / 13.0 - uTime * vec2(0.007, 0.003), 3.0).a;
        float density = smoothstep(0.35, 1.25, cloud) * (1.0 - p.y / TOP * 0.75);
        vec2 rim = ${SIZE} * 0.5 - abs(p.xz);
        density *= smoothstep(0.0, 1.5, min(rim.x, rim.y));     // no mist outside the arena
        for (int i = 0; i < ${MAX_ECHOES}; i++) {
          if (i >= uEchoCount) break;
          vec4 e = uEcho[i];
          float d = distance(e.xy, p.xz);
          float behind = e.z * ${ECHO_SPEED.toFixed(1)} - d;
          if (d > e.w || behind < -1.5) continue;
          float glow = exp(-behind * behind * 1.6) * 0.9 + (behind > 0.0 ? exp(-behind * 0.28) * 0.2 : 0.0);
          sum += uEchoColor[i] * smoothstep(e.w, e.w * 0.4, d) * glow * density;
        }
        for (int i = 0; i < ${MAX_LAMPS}; i++) {
          if (i >= uLampCount) break;
          vec4 g = uLamp[i];
          float d = distance(g.xy, p.xz), size = g.z * 1.15;
          if (d > size) continue;
          float fall = smoothstep(size, 0.0, d);
          sum += uLampColor[i] * fall * fall * g.w * density * softShadow(p.xz, g.xy) * 1.1;
        }
        sum += vec3(0.25, 0.42, 0.55) * uMoon * density * 0.07;
      }
      gl_FragColor = vec4(sum / float(uSteps), 1.0);
    }`,
};

// The last step: add the mist, blur fast players, then grade the colours.
export const finalShader = {
  uniforms: {
    tDiffuse: { value: null }, uMist: { value: null }, uFx: { value: [] }, uTime: { value: 0 }, uAspect: { value: 1 },
    uMove: { value: [] }, uMoveCount: { value: 0 }, uMoveSize: { value: 0.03 },
  },
  vertexShader: fullScreen,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse, uMist;
    uniform float uFx[12];
    uniform float uTime, uAspect, uMoveSize;
    uniform vec4 uMove[${MAX_LAMPS}];   // each player's place on screen and how far they just moved
    uniform int uMoveCount;
    varying vec2 vUv;

    vec3 film(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }

    void main() {
      vec2 stretch = vec2(1.0, 1.0 / uAspect);
      vec2 move = vec2(0.0);
      float mixIn = 0.0;
      if (uFx[10] > 0.5) {                                // [11] MOTION BLUR along each player's path
        for (int i = 0; i < ${MAX_LAMPS}; i++) {
          if (i >= uMoveCount) break;
          vec2 a = (vUv - uMove[i].xy) * stretch, back = -uMove[i].zw * stretch;
          float along = clamp(dot(a, back) / max(dot(back, back), 1e-7), 0.0, 1.0);
          float w = smoothstep(uMoveSize * 1.5, uMoveSize * 0.7, length(a - back * along));
          if (w > mixIn) { mixIn = w; move = uMove[i].zw; }
        }
      }
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      if (mixIn > 0.0) {
        vec3 sum = vec3(0.0);
        for (int i = 0; i < 12; i++) sum += texture2D(tDiffuse, vUv + move * (float(i) / 11.0)).rgb;
        c = mix(c, max(sum / 12.0, c * 0.55), mixIn);
      }
      if (uFx[9] > 0.5) c += texture2D(uMist, vUv).rgb;
      if (uFx[11] > 0.5) {                                // [12] COLOUR GRADE
        c = film(c * 0.92);
        float bright = dot(c, vec3(0.2126, 0.7152, 0.0722));
        c = mix(vec3(bright), c, 1.18);                   // richer colour
        c += vec3(-0.0008, 0.0008, 0.0022) * (1.0 - smoothstep(0.0, 0.35, bright));  // cool shadows
        c *= mix(vec3(1.0), vec3(1.05, 1.0, 0.94), smoothstep(0.25, 0.9, bright)); // warm highlights
        c *= 1.0 - 0.32 * smoothstep(0.45, 1.05, length((vUv - 0.5) * vec2(1.25, 1.1)) * 1.3);
        c += (fract(sin(dot(gl_FragCoord.xy + fract(uTime) * 91.0, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) * 0.0035;
      }
      gl_FragColor = vec4(max(c, 0.0), 1.0);
      #include <colorspace_fragment>
    }`,
};

// ============================================================================
// Textures painted by the graphics card when the page loads. No image files.
// ============================================================================
const noise = /* glsl */ `
  uint mixBits(uint x) { x ^= x >> 16; x *= 0x45d9f3bu; x ^= x >> 16; x *= 0x45d9f3bu; x ^= x >> 16; return x; }
  float rand(vec2 c) { return float(mixBits(uint(int(c.x) + 1024) * 73856093u ^ uint(int(c.y) + 1024) * 19349663u) & 0xffffffu) / 16777215.0; }
  // [1] PROCEDURAL NOISE. "period" makes the pattern repeat without a seam.
  float smoothNoise(vec2 p, float period) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    vec2 a = mod(i, period), b = mod(i + 1.0, period);
    return mix(mix(rand(a), rand(vec2(b.x, a.y)), f.x), mix(rand(vec2(a.x, b.y)), rand(b), f.x), f.y);
  }
  float layers(vec2 p, float period) {
    float sum = 0.0, size = 0.5;
    for (int i = 0; i < 5; i++) { sum += size * smoothNoise(p, period); p = p * 2.0 + 0.0; period *= 2.0; size *= 0.5; }
    return sum;
  }
`;

// Pass 1: r = height, g = roughness, b = colour
export const heightShader = {
  vertexShader: fullScreen,
  fragmentShader: /* glsl */ `
    ${noise}
    uniform float uWall, uStyle;   // style: 0 stone, 1 ice, 2 moss, 3 metal
    varying vec2 vUv;
    // Paving stones: x = distance to the crack between stones, y = a random number per stone
    vec2 stones(vec2 p, float period) {
      vec2 cell = floor(p), f = fract(p), nearest = vec2(0.0), toNear = vec2(0.0);
      float best = 9.0, id = 0.0;
      for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
        vec2 o = vec2(float(x), float(y)), c = mod(cell + o, period);
        vec2 d = o + 0.2 + 0.6 * vec2(rand(c), rand(c + 57.0)) - f;
        if (dot(d, d) < best) { best = dot(d, d); toNear = d; nearest = o; id = rand(c + 131.0); }
      }
      float crack = 9.0;
      for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
        vec2 o = nearest + vec2(float(x), float(y)), c = mod(cell + o, period);
        vec2 d = o + 0.2 + 0.6 * vec2(rand(c), rand(c + 57.0)) - f;
        if (dot(d - toNear, d - toNear) > 0.0001) crack = min(crack, dot(0.5 * (toNear + d), normalize(d - toNear)));
      }
      return vec2(crack, id);
    }
    void main() {
      float fine = layers(vUv * 12.0, 12.0), big = layers(vUv * 3.0, 3.0);
      if (uWall > 0.5) {
        float ridge = 1.0 - abs(layers(vUv * 6.0, 6.0) * 2.0 - 1.0);
        float h = ridge * 0.55 + fine * 0.5, rough = 0.55 + 0.4 * fine;
        float color = 0.22 + 0.55 * h * fine + 0.12 * big;
        if (uStyle > 2.5) {          // metal: long panels with lines between them
          vec2 f = fract(vUv * vec2(2.0, 8.0));
          float line = smoothstep(0.0, 0.05, min(f.y, 1.0 - f.y)) * smoothstep(0.0, 0.015, min(f.x, 1.0 - f.x));
          h = line * 0.8 + fine * 0.06; rough = 0.3 + 0.25 * fine; color = (0.34 + 0.18 * big) * mix(0.4, 1.0, line);
        } else if (uStyle > 1.5) {   // moss growing on rock
          float moss = smoothstep(0.42, 0.6, layers(vUv * 5.0 + 0.0, 5.0));
          h += moss * 0.25 * fine; color = mix(color + 0.16, 0.17 + 0.14 * fine, moss);
        } else if (uStyle > 0.5) {   // ice: smooth and bright
          h = ridge * 0.3 + fine * 0.12; rough = 0.12 + 0.3 * fine; color = 0.42 + 0.3 * ridge * big + 0.12 * fine;
        }
        gl_FragColor = vec4(h, rough, color, 1.0);
        return;
      }
      if (uStyle > 2.5) {            // metal floor tiles with bolts
        vec2 f = fract(vUv * 8.0), corner = min(f, 1.0 - f), id = floor(vUv * 8.0);
        float tile = smoothstep(0.0, 0.035, min(corner.x, corner.y));
        float bolt = smoothstep(0.035, 0.02, length(corner - 0.12));
        float worn = smoothstep(0.45, 0.6, big);
        gl_FragColor = vec4(tile * 0.6 + bolt * 0.25 + fine * 0.05, mix(0.42, 0.1, worn) + 0.15 * fine,
          (0.3 + 0.12 * rand(id + 7.0) + 0.1 * fine) * mix(0.35, 1.0, tile) + bolt * 0.15, 1.0);
        return;
      }
      vec2 st = stones(vUv * (uStyle > 1.5 ? 11.0 : uStyle > 0.5 ? 4.0 : 7.0), uStyle > 1.5 ? 11.0 : uStyle > 0.5 ? 4.0 : 7.0);
      if (uStyle > 0.5 && uStyle < 1.5) {   // ice floor: glassy, with thin white cracks and frost
        float crack = smoothstep(0.03, 0.0, st.x), frost = smoothstep(0.45, 0.65, big);
        gl_FragColor = vec4(0.5 - crack * 0.35 + frost * fine * 0.25, 0.04 + 0.5 * frost * fine + crack * 0.3,
          0.2 + 0.14 * big + crack * 0.4 + frost * 0.22 * fine, 1.0);
        return;
      }
      float slab = smoothstep(0.015, 0.09, st.x);
      float h = slab * (0.62 + 0.25 * st.y) + (fine - 0.5) * 0.35;
      float level = uStyle > 1.5 ? 0.53 : 0.43;
      float puddle = smoothstep(level, level + 0.09, layers(vUv * 4.0, 4.0) - slab * 0.03);
      float rough = 0.62 + 0.3 * fine, color = (0.24 + 0.2 * st.y + 0.36 * fine) * mix(0.45, 1.0, slab);
      if (uStyle > 1.5) {                   // moss fills the gaps between small stones
        float moss = clamp(smoothstep(0.5, 0.36, layers(vUv * 5.0 + 3.0, 5.0)) + (1.0 - slab) * 0.8, 0.0, 1.0);
        h = mix(h, 0.6 + fine * 0.45, moss * 0.7); color = mix(color + 0.1, 0.14 + 0.16 * fine, moss);
      }
      h = mix(h, 0.45 + h * 0.06, puddle);
      gl_FragColor = vec4(h, mix(rough, 0.05, puddle), mix(color, color * 0.55, puddle), 1.0);
    }`,
};

// Pass 2: compare neighbouring heights to find which way each pixel faces.
export const normalShader = {
  vertexShader: fullScreen,
  fragmentShader: /* glsl */ `
    uniform sampler2D uHeight;
    uniform float uStrength;
    varying vec2 vUv;
    void main() {
      vec2 px = 1.0 / vec2(textureSize(uHeight, 0));
      vec4 here = texture2D(uHeight, vUv);
      float dx = texture2D(uHeight, vUv + vec2(px.x, 0.0)).r - texture2D(uHeight, vUv - vec2(px.x, 0.0)).r;
      float dz = texture2D(uHeight, vUv + vec2(0.0, px.y)).r - texture2D(uHeight, vUv - vec2(0.0, px.y)).r;
      vec3 n = normalize(vec3(-dx * uStrength, 1.0, -dz * uStrength));
      gl_FragColor = vec4(n.xz, here.g, here.b);
    }`,
};

// [5] The night sky, stored with brightness values far above 1 (that's what HDR means).
export const skyShader = {
  vertexShader: fullScreen,
  fragmentShader: /* glsl */ `
    ${noise}
    varying vec2 vUv;
    void main() {
      float az = (vUv.x - 0.5) * 6.2831853, el = (vUv.y - 0.5) * 3.14159265;
      vec3 d = vec3(cos(el) * cos(az), sin(el), cos(el) * sin(az));
      float up = max(d.y, 0.0);
      vec3 c = mix(vec3(0.05, 0.09, 0.13), vec3(0.012, 0.022, 0.05), sqrt(up));
      vec2 flat2 = d.xz / (0.25 + up);
      float fold = layers(flat2 * 1.6 + 9.0, 512.0);
      float band = exp(-pow((flat2.y + 0.34 + (fold - 0.5) * 0.9) * 3.4, 2.0));
      float rays = 0.45 + 0.55 * smoothNoise(vec2(flat2.x * 11.0 + fold * 5.0 + 60.0, 1.0), 512.0);
      c += mix(vec3(0.05, 0.75, 0.5), vec3(0.4, 0.2, 0.85), smoothstep(-0.5, 0.35, flat2.x)) * band * rays * 0.85;
      c *= 0.65 + 0.7 * layers(flat2 * 2.3 + 40.0, 512.0);
      vec2 g = flat2 * 46.0;
      c += vec3(0.9, 0.95, 1.0) * step(0.985, rand(floor(g) + 300.0)) * smoothstep(0.35, 0.0, length(fract(g) - 0.5)) * 6.0;
      float m = max(dot(d, normalize(vec3(0.2, 0.84, -0.5))), 0.0);
      c += vec3(1.0, 0.95, 0.85) * (smoothstep(0.9988, 0.9992, m) * 7.0 + pow(m, 600.0) * 0.5 + pow(m, 30.0) * 0.05);
      gl_FragColor = vec4(c * smoothstep(-0.25, 0.05, d.y), 1.0);
    }`,
};
