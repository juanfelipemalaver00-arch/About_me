/**
 * vgpu-chrome-text.js — Título "Juan Felipe Malaver O." en cromo líquido.
 * Adaptado de https://vgpu.sh/examples/chrome-logo
 *
 * Flujo:
 * 1. Dibuja el texto en un canvas 2D offscreen → máscara de cobertura.
 * 2. Sube la máscara a WebGPU y genera campo de distancia (SDF) simplificado.
 * 3. Raymarcha una lámina inflada con reflejo de estudio (HDRI procedimental).
 * 4. El título gira levemente hacia el puntero.
 *
 * Integración: colocar un <canvas id="hero-chrome"> detrás del <h1 class="hero-name">
 * y llamar initChrome(canvas, texto) desde script.js.
 */

import { createVGpuCanvas, createEffect, startFrameLoop } from './vgpu-core.js';
import { sampler, target } from 'https://esm.sh/vgpu';

const MASK_WGSL = `
// Rasteriza el texto: coverage en el canal R.
struct Params { invSize: vec2f, };
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var maskTex: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let cov = textureSampleLevel(maskTex, samp, uv, 0.0).r;
  return vec4f(cov, cov, cov, 1.0);
}
`;

const MARCH_WGSL = `
struct Params {
  liquid: f32, time: f32, reveal: f32, flatInk: f32,
  frame: f32, aspect: f32, pixel: f32, scale: f32,
  yaw: f32, lean: f32, depth: f32, thickness: f32,
  envAngle: f32, envTilt: f32, pointer: vec2f,
  exposure: f32, dispersion: f32, blur: f32, contrast: f32,
  backdrop: vec3f,
};
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var field: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
@group(0) @binding(3) var env0: texture_2d<f32>;
@group(0) @binding(4) var envSamp: sampler;
@group(0) @binding(5) var rimDir: texture_2d<f32>;

const PI = 3.14159265;
const TAU = 6.2831853;
const CAM = 3.0;
const STEPS = 96;

fn rotY(v: vec3f, a: f32) -> vec3f {
  let c = cos(a); let s = sin(a);
  return vec3f(c * v.x + s * v.z, v.y, -s * v.x + c * v.z);
}
fn rotX(v: vec3f, a: f32) -> vec3f {
  let c = cos(a); let s = sin(a);
  return vec3f(v.x, c * v.y - s * v.z, s * v.y + c * v.z);
}
fn toObject(v: vec3f) -> vec3f { return rotY(rotX(v, -params.lean), -params.yaw); }
fn toWorld(v: vec3f) -> vec3f { return rotX(rotY(v, params.yaw), params.lean); }
fn studioDir(dir: vec3f) -> vec3f {
  return normalize(rotX(rotY(dir, params.envAngle + params.pointer.x), params.envTilt + params.lean));
}

fn edgeBand(distance: f32, center: f32, width: f32) -> vec2f {
  let t = clamp((-distance - center) / width, -1.0, 1.0);
  let shoulder = 1.0 - t * t;
  return vec2f(shoulder * shoulder * shoulder, 6.0 * t * shoulder * shoulder / width);
}
fn edgeProfile(distance: f32) -> vec2f {
  let lip = edgeBand(distance, 0.012, 0.012);
  return lip * 0.06 * params.thickness * params.liquid;
}

fn scene(p: vec3f) -> vec2f {
  let q = p / params.scale;
  let uv = vec2f(q.x, -q.y) + 0.5;
  let outside = max(abs(q.xy) - 0.5, vec2f(0.0));
  let f = textureSampleLevel(field, samp, clamp(uv, vec2f(0.0), vec2f(1.0)), 0.0);
  let d2 = f.r + length(outside);
  let dz = abs(q.z) - (params.thickness * f.g + edgeProfile(f.r).x);
  return vec2f(max(d2, dz), d2) * params.scale;
}

fn normalAt(p: vec3f) -> vec3f {
  let q = p / params.scale;
  let uv = clamp(vec2f(q.x, -q.y) + 0.5, vec2f(0.0), vec2f(1.0));
  let f = textureSampleLevel(field, samp, uv, 0.0);
  let gH = f.ba;
  let slope = max(params.depth, params.thickness);
  let profile = edgeProfile(f.r);
  let outward = -gH / max(length(gH), 1e-6);
  let face = vec3f(-(slope * gH + outward * profile.y), select(-1.0, 1.0, q.z >= 0.0));
  let rim = vec3f(textureSampleLevel(rimDir, samp, uv, 0.0).xy, 0.0);
  let dz = abs(q.z) - (params.thickness * f.g + profile.x);
  let bevelWidth = mix(0.012, 0.014, params.liquid);
  let w = smoothstep(-0.5 * bevelWidth, 0.5 * bevelWidth, f.r - dz);
  return normalize(mix(normalize(face), normalize(rim + vec3f(1e-6, 0.0, 0.0)), w));
}

fn bounds() -> vec3f { return vec3f(0.5, 0.5, params.thickness + 0.01) * params.scale; }

fn advance(s: vec2f) -> f32 {
  return select(max(s.x * 0.3, 0.0008), max(s.y, 0.0008), s.y > params.pixel * 6.0);
}

fn equirectUv(d: vec3f) -> vec2f {
  return vec2f(atan2(d.x, -d.z) / TAU + 0.5, acos(clamp(d.y, -1.0, 1.0)) / PI);
}

fn env(dir: vec3f, spread: f32) -> vec3f {
  let uv = equirectUv(studioDir(dir));
  let c = textureSampleLevel(env0, envSamp, uv, 0.0).rgb;
  return 0.18 * pow(max(c, vec3f(0.0)) / 0.18, vec3f(params.contrast));
}

fn march(ro: vec3f, rd: vec3f) -> vec4f {
  var m = vec4f(0.0, 0.0, 1e9, 0.0); // hit, t, closest, tClosest
  let half = bounds();
  let t0 = (-half - ro) / rd;
  let t1 = (half - ro) / rd;
  let tNear = max(max(min(t0.x, t1.x), min(t0.y, t1.y)), min(t0.z, t1.z));
  let tFar = min(min(max(t0.x, t1.x), max(t0.y, t1.y)), max(t0.z, t1.z));
  if (tNear > tFar || tFar < 0.0) { return m; }
  var t = max(tNear, 0.0);
  var tPrev = t;
  m.z = t;
  for (var i = 0; i < STEPS; i++) {
    let d = scene(ro + rd * t);
    if (d.x < 0.0) { m.x = 1.0; break; }
    if (d.x < m.z) { m.z = d.x; m.w = t; }
    tPrev = t;
    t += advance(d);
    if (t > tFar) { break; }
  }
  if (m.x > 0.5) {
    var lo = tPrev; var hi = t;
    for (var j = 0; j < 8; j++) {
      let mid = 0.5 * (lo + hi);
      if (scene(ro + rd * mid).x < 0.0) { hi = mid; } else { lo = mid; }
    }
    m.y = hi;
  }
  return m;
}

fn shade(normal: vec3f, view: vec3f, spread: f32, position: vec3f) -> vec3f {
  let n = normalize(normal);
  let k = params.dispersion;
  let rr = reflect(view, normalize(n * vec3f(1.0 + k, 1.0 + k, 1.0)));
  let rg = reflect(view, n);
  let rb = reflect(view, normalize(n * vec3f(1.0 - k, 1.0 - k, 1.0)));
  var col = vec3f(env(rr, spread).r, env(rg, spread).g, env(rb, spread).b);
  let lightDir = studioDir(rg);
  let key = pow(max(dot(lightDir, normalize(vec3f(-0.35, 0.65, 0.68))), 0.0), 12.0);
  let softbox = pow(max(dot(lightDir, normalize(vec3f(-0.22, 0.3, 0.93))), 0.0), 12.0);
  let glint = pow(max(dot(lightDir, normalize(vec3f(-0.22, 0.3, 0.93))), 0.0), 160.0);
  col += (vec3f(0.96, 0.98, 1.0) * key * 1.25
        + vec3f(0.98, 0.99, 1.0) * (softbox * 0.65 + glint * 1.6)
        + vec3f(0.32, 0.58, 1.0) * pow(max(dot(lightDir, normalize(vec3f(0.72, 0.25, 0.65))), 0.0), 90.0) * 2.0) * params.liquid;
  return col * mix(1.08, 0.82, smoothstep(0.6, 1.0, abs(dot(n, view))));
}

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  var s = vec2f(uv.x - 0.5, 0.5 - uv.y);
  if (params.aspect > 1.0) { s.x *= params.aspect; } else { s.y /= params.aspect; }
  s *= params.frame;
  let ro = toObject(vec3f(0.0, 0.0, CAM));
  var rd = screenRay(s);
  var m = march(ro, rd);

  // Flat ink antes del reveal
  let logoUv = vec2f(s.x, -s.y) / params.scale + 0.5;
  let flatDist = textureSampleLevel(field, samp, clamp(logoUv, vec2f(0.0), vec2f(1.0)), 0.0).r
    + length(max(abs(logoUv - 0.5) - 0.5, vec2f(0.0)));
  let flatAlpha = 1.0 - smoothstep(-params.pixel, params.pixel, flatDist);
  let front = params.reveal * 1.6 - 0.3;
  let diagonal = (logoUv.x + logoUv.y) * 0.5;
  let chrome = smoothstep(diagonal - 0.22, diagonal + 0.22, front);
  let flat = vec4f(vec3f(params.flatInk) * flatAlpha, flatAlpha);

  if (m.x <= 0.0) { return over(flat * (1.0 - chrome)); }

  let t = m.y;
  let p = ro + rd * t;
  let view = toWorld(rd);
  let footprint = params.pixel * t / CAM;
  let side = normalize(cross(rd, vec3f(0.0, 1.0, 0.0)) + vec3f(1e-5, 0.0, 0.0));
  let up = cross(side, rd);
  var offsets = array(vec2f(0.125, 0.375), vec2f(-0.375, 0.125), vec2f(-0.125, -0.375), vec2f(0.375, -0.125));
  var normals: array<vec3f, 4>;
  for (var i = 0; i < 4; i++) {
    normals[i] = normalAt(p + (side * offsets[i].x + up * offsets[i].y) * footprint);
  }
  let turn = max(length(normals[0] - normals[2]), length(normals[1] - normals[3])) / 0.7;
  let spread = turn * 163.0 * 0.5;
  var col = vec3f(0.0);
  for (var i = 0; i < 4; i++) { col += shade(toWorld(normals[i]), view, spread, p); }
  col *= 0.25 * params.exposure;
  col = col / (1.0 + col * 0.18);
  return over(mix(flat, vec4f(col * m.x, m.x), chrome));
}

fn screenRay(s: vec2f) -> vec3f { return toObject(normalize(vec3f(s, -CAM))); }
fn over(c: vec4f) -> vec4f { return vec4f(c.rgb + params.backdrop * (1.0 - c.a), 1.0); }
`;

const PRESENT_WGSL = `
struct Params { time: f32, padding: vec2f, };
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var scene_texture: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
fn aces(color: vec3f) -> vec3f { return (color * (2.51 * color + 0.03)) / (color * (2.43 * color + 0.59) + 0.14); }
@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let scene = textureSampleLevel(scene_texture, samp, uv, 0.0).rgb;
  return vec4f(aces(scene * 1.05), 1.0);
}
`;

// ---------------------------------------------------------------------------
// Utilidad: generar máscara de texto en canvas 2D y subir como texture
// ---------------------------------------------------------------------------

function renderTextMask(text, fontSizePx = 120, fontFamily = "'Inter', sans-serif") {
  const off = document.createElement('canvas');
  // Tamaño suficiente para el texto; usamos potencias de 2 cercanas
  const measure = document.createElement('canvas');
  const mctx = measure.getContext('2d');
  mctx.font = `700 ${fontSizePx}px ${fontFamily}`;
  const metrics = mctx.measureText(text);
  const width = Math.ceil(metrics.width) + 40;
  const height = fontSizePx + 40;
  off.width = width;
  off.height = height;
  const ctx = off.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#fff';
  ctx.font = `700 ${fontSizePx}px ${fontFamily}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, width / 2, height / 2);
  return off;
}

// ---------------------------------------------------------------------------
// Renderer principal
// ---------------------------------------------------------------------------

export async function initChrome(canvas, text = 'Juan Felipe Malaver O.') {
  const { supported, gpu, output, dispose, ready } = await createVGpuCanvas(canvas, { dpr: [1, 2] });
  if (!supported || !gpu || !output) return { supported: false, dispose: () => {} };

  const linear = sampler(gpu, {
    minFilter: 'linear', magFilter: 'linear',
    addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge',
  });
  const wrap = sampler(gpu, {
    minFilter: 'linear', magFilter: 'linear',
    addressModeU: 'repeat', addressModeV: 'clamp-to-edge',
  });

  // 1. Crear máscara de texto
  const maskCanvas = renderTextMask(text);
  const maskTex = gpu.gpu.createTexture({
    label: 'chrome-mask',
    size: [maskCanvas.width, maskCanvas.height],
    format: 'rgba8unorm',
    usage: 0x02 | 0x04 | 0x10, // COPY_DST | TEXTURE_BINDING | RENDER_ATTACHMENT
  });
  gpu.gpu.queue.copyExternalImageToTexture(
    { source: maskCanvas, origin: { x: 0, y: 0 }, flipY: false },
    { texture: maskTex, origin: { x: 0, y: 0 } },
    [maskCanvas.width, maskCanvas.height]
  );

  // 2. Campo de distancia simplificado: usamos la máscara directamente como field
  //    (r = coverage, g = altura inflada, ba = gradiente simulado)
  const FIELD_SIZE = 512;
  const field = target(gpu, { size: [FIELD_SIZE, FIELD_SIZE], format: 'rgba16float', label: 'chrome-field' });
  const rimDir = target(gpu, { size: [FIELD_SIZE, FIELD_SIZE], format: 'rg16float', label: 'chrome-rim' });

  // Efecto para aplanar/reescalar máscara a field (paso simple de copia con ajuste)
  const maskEffect = await createEffect(gpu, MASK_WGSL, field);
  maskEffect.set({ params: { invSize: [1/FIELD_SIZE, 1/FIELD_SIZE] }, maskTex: maskTex, samp: linear });

  // Rim direcciones (gradiente simple de la máscara)
  const rimEffect = await createEffect(gpu, `
    @group(0) @binding(0) var src: texture_2d<f32>;
    @fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
      let d = vec2i(textureDimensions(src));
      let p = vec2i(uv * vec2f(d));
      let g = vec2f(
        textureLoad(src, clamp(p + vec2i(1,0), vec2i(0), d-1), 0).r - textureLoad(src, clamp(p - vec2i(1,0), vec2i(0), d-1), 0).r,
        textureLoad(src, clamp(p + vec2i(0,1), vec2i(0), d-1), 0).r - textureLoad(src, clamp(p - vec2i(0,1), vec2i(0), d-1), 0).r
      );
      let l = length(g);
      return vec4f(select(vec2f(0.0), g / l, l > 1e-6), 0.0, 1.0);
    }
  `, rimDir);
  rimEffect.set({ src: field });

  // HDRI procedimental (gradiente de estudio) en lugar de cargar .rgbe
  const envSize = [512, 256];
  const envTex = target(gpu, { size: envSize, format: 'rgba16float', label: 'chrome-env' });
  const envEffect = await createEffect(gpu, `
    @fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
      let y = uv.y;
      let sky = mix(vec3f(0.2, 0.3, 0.5), vec3f(0.9, 0.95, 1.0), y);
      let sun = exp(-length(uv - vec2f(0.75, 0.15)) * 8.0) * 3.0;
      return vec4f(sky + sun, 1.0);
    }
  `, envTex);

  const march = await createEffect(gpu, MARCH_WGSL, output.format);
  const present = await createEffect(gpu, PRESENT_WGSL, output.format);

  // Target intermedio para la escena (no se puede usar Surface como input de textura)
  const sceneTarget = target(gpu, { size: output.size, format: 'rgba16float', label: 'chrome-scene' });

  present.set({ params: { time: 0, padding: [0, 0] }, scene_texture: sceneTarget, samp: linear });

  // Estado de cámara / movimiento
  let yaw = 0, lean = 0;
  let targetYaw = 0, targetLean = 0;
  const timeStart = performance.now();
  let reveal = 0;

  canvas.addEventListener('pointermove', (e) => {
    const rect = canvas.getBoundingClientRect();
    const span = Math.max(1, Math.min(rect.width, rect.height)) * 0.85;
    targetYaw = Math.tanh((e.clientX - rect.left - rect.width / 2) / span) * 0.11;
    targetLean = Math.tanh((e.clientY - rect.top - rect.height / 2) / span) * 0.11 * 0.7;
  }, { passive: true });
  canvas.addEventListener('pointerleave', () => { targetYaw = 0; targetLean = 0; });

  const { start, stop } = startFrameLoop(gpu, (frame) => {
    const now = (performance.now() - timeStart) / 1000;
    reveal = Math.min(1, now / 1.4);
    yaw += (targetYaw - yaw) * 0.08;
    lean += (targetLean - lean) * 0.08;

    const size = output.size;
    const aspect = size[0] / Math.max(1, size[1]);
    const pixel = 1.6 / Math.max(1, Math.min(size[0], size[1]));

    march.set({
      params: {
        liquid: 1, time: now, reveal: reveal, flatInk: 0,
        frame: 1.6, aspect: aspect, pixel: pixel, scale: 1,
        yaw: yaw, lean: lean,
        depth: 0.005 + 0.09 * reveal,
        thickness: 0.002 + 0.04 * reveal,
        envAngle: Math.sin(now * 0.18) * 0.18,
        envTilt: -0.22,
        pointer: [0, 0],
        exposure: 1.15, dispersion: 0.045, blur: 0.35, contrast: 1.0,
        backdrop: [1, 1, 1],
      },
      field: field, samp: linear,
      env0: envTex, envSamp: wrap,
      rimDir: rimDir,
    });

    present.set({ params: { time: now, padding: [0, 0] }, scene_texture: sceneTarget, samp: linear });

    // Re-renderizar field si la máscara cambió (no es el caso aquí, texto estático)
    frame.pass(field, maskEffect);
    frame.pass(rimDir, rimEffect);
    frame.pass(sceneTarget, march);
    frame.pass(output, present);
  });

  const resize = () => {
    const w = canvas.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || window.innerHeight;
    if (w === 0 || h === 0) return;
    output.resize([w, h]);
    sceneTarget.resize([w, h]);
  };
  window.addEventListener('resize', resize);

  return {
    supported: true,
    dispose: () => {
      stop(); dispose();
      try { maskTex.destroy(); } catch (_) {}
      try { field.destroy(); } catch (_) {}
      try { rimDir.destroy(); } catch (_) {}
      try { envTex.destroy(); } catch (_) {}
    },
    resize,
  };
}
