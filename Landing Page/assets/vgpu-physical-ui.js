/**
 * vgpu-physical-ui.js — Tabla periódica de habilidades con UI moldeada por WebGPU.
 * Adaptado de https://vgpu.sh/examples/physical-ui
 *
 * Cada .pt-cell del DOM se proyecta como una "superficie" en el canvas vgpu:
 * elevación, borde redondeado, brillo en bordes, sombra suave y oclusión ambiental.
 * El canvas vgpu se coloca detrás de la rejilla y pinta la iluminación física.
 *
 * Integración:
 *   <canvas id="periodic-physical" class="absolute inset-0 pointer-events-none" />
 *   initPhysicalUI('#periodic-table', '#periodic-physical')
 */

import { createVGpuCanvas, createEffect, startFrameLoop } from './vgpu-core.js';
import { sampler, target } from 'https://esm.sh/vgpu';

const FIELD_WGSL = `
// Altura + material por texel (canvas CSS px). Lee surfaces de un storage buffer.
struct Surface {
  rect: vec4f,   // center.xy, half.xy
  shape: vec4f,  // kind, radius, elevation, bevel
  state: vec4f,  // hover, press, value, active
  extra: vec4f,  // thumbRadius, leds, grooveH, pad
};
struct Params { size: vec2f, count: f32, depth: f32, origin: vec2f, };
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var surfaces: storage_buffer_readonly;
@group(0) @binding(2) var outTex: texture_2d<f32>;

fn smoothMin(a: f32, b: f32, k: f32) -> f32 {
  let h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let d = vec2i(textureDimensions(outTex));
  let p = vec2i(uv * vec2f(d));
  let px = vec2f(p) + 0.5;
  let world = px - params.origin;

  var height = 0.0;
  var gloss = 0.2;
  var accent = 0.0;
  var emission = 0.0;

  for (var i = 0; i < 64; i++) {
    if (i >= i32(params.count)) break;
    let base = i * 16;
    let rect = vec4f(
      surfaces[base], surfaces[base+1], surfaces[base+2], surfaces[base+3]
    );
    let shape = vec4f(
      surfaces[base+4], surfaces[base+5], surfaces[base+6], surfaces[base+7]
    );
    let state = vec4f(
      surfaces[base+8], surfaces[base+9], surfaces[base+10], surfaces[base+11]
    );
    let extra = vec4f(
      surfaces[base+12], surfaces[base+13], surfaces[base+14], surfaces[base+15]
    );

    let kind = shape.x;
    let radius = shape.y;
    let elevation = shape.z;
    let bevel = shape.w;
    let hover = state.x;
    let press = state.y;
    let value = state.z;
    let active = state.w;

    // Centro y semitamaño en mundo
    let cx = rect.x; let cy = rect.y;
    let hw = rect.z; let hh = rect.w;
    let r = radius > 0.0 ? min(radius, hw, hh) : min(hw, hh);

    // Distancia al borde redondeado (SDF de rounded box)
    let dBox = length(max(abs(world - vec2f(cx, cy)) - vec2f(hw, hh) + vec2f(r, r), vec2f(0.0)))
               - r;
    // Elevación moldeada
    let h = elevation * params.depth * (1.0 - smoothstep(-0.5, 0.5, dBox / max(bevel, 0.001)));
    height = max(height, h);

    // Gloss por tipo
    if (kind == 0.0) gloss = max(gloss, 0.2);          // panel
    if (kind == 1.0) gloss = max(gloss, 0.6);          // key
    if (kind == 2.0) gloss = max(gloss, 0.3);          // slider groove
    if (kind == 3.0) gloss = max(gloss, 0.4);          // switch track
    if (kind == 4.0) gloss = max(gloss, 0.9);          // knob

    // Acento / emisión por estado activo o hover
    if (kind == 1.0 || kind == 4.0) {
      emission = max(emission, active * 0.6 + hover * 0.2);
      accent = max(accent, value * 0.8);
    }
    if (kind == 3.0) {
      emission = max(emission, active * 0.5);
    }
  }

  // Altura del "tablero" base
  height += 1.0;
  return vec4f(height, accent, emission, gloss);
}
`;

const OCCLUSION_WGSL = `
struct Params { lightPos: vec3f, radius: f32, size: vec2f, origin: vec2f, shadows: f32, occlusion: f32, };
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var field: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
@group(0) @binding(3) var outTex: texture_2d<f32>;

fn ambientOcclusion(center: vec3f, normal: vec3f, samples: f32) -> f32 {
  var ao = 0.0;
  for (var i = 0; i < 8; i++) {
    let angle = f32(i) * 6.2831853 / 8.0;
    let offset = vec3f(cos(angle), 0.0, sin(angle)) * 2.0;
    let p = center + offset;
    let uv = clamp((p.xy + params.origin) / params.size, vec2f(0.0), vec2f(1.0));
    let h = textureSampleLevel(field, samp, uv, 0.0).r;
    ao += step(h, p.z + 1.0) * 0.125;
  }
  return clamp(ao, 0.0, 1.0);
}

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let d = vec2i(textureDimensions(outTex));
  let p = vec2i(uv * vec2f(d));
  let px = vec2f(p) + 0.5;
  let world = px - params.origin;

  let h = textureSampleLevel(field, samp, uv, 0.0).r;
  let hRight = textureSampleLevel(field, samp, uv + vec2f(1.0 / params.size.x, 0.0), 0.0).r;
  let hDown = textureSampleLevel(field, samp, uv + vec2f(0.0, 1.0 / params.size.y), 0.0).r;
  let normal = normalize(vec3f(h - hRight, h - hDown, 1.0));

  var shadow = 1.0;
  if (params.shadows > 0.5) {
    let lightDir = normalize(params.lightPos.xy - world.xy);
    let steps = 6.0;
    var occ = 0.0;
    for (var i = 0.0; i < steps; i++) {
      let t = (i + 0.5) / steps;
      let rayP = world + lightDir * (t * params.radius * 2.0);
      let rayUv = clamp((rayP + params.origin) / params.size, vec2f(0.0), vec2f(1.0));
      let rayH = textureSampleLevel(field, samp, rayUv, 0.0).r;
      let rayZ = params.lightPos.z * (1.0 - t);
      if (rayH > rayZ - 1.0) occ += 1.0 / steps;
    }
    shadow = 1.0 - occ * 0.7;
  }

  let ao = params.occlusion > 0.5 ? ambientOcclusion(vec3f(world, h - 1.0), normal, 8.0) : 0.0;
  let lighting = shadow * (1.0 - ao * 0.5);
  return vec4f(lighting, lighting, 1.0 - ao, 1.0);
}
`;

const SHADE_WGSL = `
struct Params {
  lamp: vec3f, power: f32, color: vec3f, gloss: f32,
  size: vec2f, origin: vec2f, dpr: f32, exposure: f32,
};
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var field: texture_2d<f32>;
@group(0) @binding(2) var lighting: texture_2d<f32>;
@group(0) @binding(3) var samp: sampler;
@group(0) @binding(4) var outTex: texture_2d<f32>;

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let d = vec2i(textureDimensions(outTex));
  let p = vec2i(uv * vec2f(d));
  let px = vec2f(p) + 0.5;
  let world = px - params.origin;

  let h = textureSampleLevel(field, samp, uv, 0.0).r;
  let accent = textureSampleLevel(field, samp, uv, 0.0).g;
  let emission = textureSampleLevel(field, samp, uv, 0.0).b;
  let gloss = textureSampleLevel(field, samp, uv, 0.0).a;

  let hRight = textureSampleLevel(field, samp, uv + vec2f(1.0 / params.size.x, 0.0), 0.0).r;
  let hDown = textureSampleLevel(field, samp, uv + vec2f(0.0, 1.0 / params.size.y), 0.0).r;
  let normal = normalize(vec3f(h - hRight, h - hDown, 1.0 * params.dpr));

  let light = textureSampleLevel(lighting, samp, uv, 0.0).rgb;
  let toLamp = normalize(params.lamp.xy - world.xy);
  let diffuse = pow(max(dot(normal.xy, toLamp), 0.0), 2.0) * params.power * params.color;
  let specular = pow(max(dot(normal, vec3f(0.0, 0.0, 1.0)), 0.0), 32.0 * max(gloss, 0.1)) * 0.6;

  var col = vec3f(0.95, 0.97, 1.0) * (0.4 + diffuse) * light.r;
  col += vec3f(1.0, 1.0, 1.0) * specular * light.g;
  col += vec3f(1.0, 0.6, 0.2) * accent * 0.5;
  col += vec3f(1.0, 0.8, 0.4) * emission;

  // Vignette sutil
  let centered = uv - 0.5;
  col *= 1.0 - dot(centered, centered) * 0.15;

  return vec4f(pow(col * params.exposure, vec3f(1.0 / 1.2)), 1.0);
}
`;

// ---------------------------------------------------------------------------
// Registro de surfaces desde el DOM
// ---------------------------------------------------------------------------

const KIND_ID = { panel: 0, key: 1, slider: 2, switch: 3, knob: 4 };

function captureCells(selector) {
  const cells = document.querySelectorAll(selector);
  const surfaces = new Float32Array(64 * 16);
  let count = 0;
  cells.forEach((el) => {
    if (count >= 64) return;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const kind = el.dataset?.cat ? mapKind(el.dataset.cat) : 1;
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const hw = rect.width / 2;
    const hh = rect.height / 2;
    const radius = Math.min(14, hw, hh);
    const elevation = 8;
    const bevel = 10;
    const hover = el.matches(':hover, .is-active, .is-pressed') ? 1 : 0;
    const press = el.matches('.is-pressed') ? 1 : 0;
    const value = 0;
    const active = el.matches('.is-active') ? 1 : 0;
    const base = count * 16;
    surfaces[base + 0] = cx;
    surfaces[base + 1] = cy;
    surfaces[base + 2] = hw;
    surfaces[base + 3] = hh;
    surfaces[base + 4] = kind;
    surfaces[base + 5] = radius;
    surfaces[base + 6] = elevation;
    surfaces[base + 7] = bevel;
    surfaces[base + 8] = hover;
    surfaces[base + 9] = press;
    surfaces[base + 10] = value;
    surfaces[base + 11] = active;
    surfaces[base + 12] = 0;
    surfaces[base + 13] = 0;
    surfaces[base + 14] = 0;
    surfaces[base + 15] = 0;
    count++;
  });
  return { surfaces, count };
}

function mapKind(cat) {
  switch (cat) {
    case 'prog': return 1; // key
    case 'lang': return 1;
    case 'gda': return 1;
    case 'mlds': return 1;
    case 'tool': return 2; // slider-ish
    case 'biz': return 4; // knob-ish
    default: return 1;
  }
}

// ---------------------------------------------------------------------------
// Renderer principal
// ---------------------------------------------------------------------------

export async function initPhysicalUI(tableSelector, canvasSelector) {
  const table = document.querySelector(tableSelector);
  const canvas = document.querySelector(canvasSelector);
  if (!table || !canvas) return { supported: false, dispose: () => {} };

  canvas.style.position = 'absolute';
  canvas.style.inset = '0';
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.style.display = 'block';
  canvas.style.zIndex = '0';
  canvas.style.pointerEvents = 'none';

  const { supported, gpu, output, dispose, ready } = await createVGpuCanvas(canvas, { dpr: [1, 2] });
  if (!supported || !gpu || !output) return { supported: false, dispose: () => {} };

  const linear = sampler(gpu, {
    minFilter: 'linear', magFilter: 'linear',
    addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge',
  });

  const FIELD_SIZE = [output.size[0], output.size[1]];
  const field = target(gpu, { size: FIELD_SIZE, format: 'rgba16float', label: 'physical-field' });
  const lighting = target(gpu, { size: FIELD_SIZE, format: 'rg16float', label: 'physical-lighting' });

  const fieldEffect = await createEffect(gpu, FIELD_WGSL, field);
  const occEffect = await createEffect(gpu, OCCLUSION_WGSL, lighting);
  const shadeEffect = await createEffect(gpu, SHADE_WGSL, output.format);

  // Surface storage buffer (estático en tamaño, se reescribe cada frame con datos nuevos)
  const surfacesBuf = gpu.gpu.createBuffer({
    size: 64 * 16 * 4,
    usage: 0x04 | 0x10, // STORAGE | COPY_DST
    label: 'physical-surfaces',
  });

  let lampX = table.clientWidth / 2;
  let lampY = 0;
  let lampZ = 300;

  const timeStart = performance.now();

  const { start, stop } = startFrameLoop(gpu, (frame) => {
    const now = (performance.now() - timeStart) / 1000;

    // Capturar surfaces actuales del DOM (hover/press cambian con el mouse)
    const { surfaces, count } = captureCells(tableSelector);
    gpu.gpu.queue.writeBuffer(surfacesBuf, 0, surfaces);

    // Lamp se mueve suavemente sobre la tabla
    const tableRect = table.getBoundingClientRect();
    lampX = tableRect.left + tableRect.width / 2 + Math.sin(now * 0.5) * 80;
    lampY = tableRect.top - 60 + Math.cos(now * 0.3) * 20;

    const origin = [canvas.getBoundingClientRect().left, canvas.getBoundingClientRect().top];

    fieldEffect.set({
      params: {
        size: FIELD_SIZE,
        count: count,
        depth: 0.5,
        origin: origin,
      },
      surfaces: surfacesBuf,
      outTex: field,
    });

    occEffect.set({
      params: {
        lightPos: [lampX, lampY, lampZ],
        radius: 120,
        size: FIELD_SIZE,
        origin: origin,
        shadows: 1,
        occlusion: 1,
      },
      field: field,
      samp: linear,
      outTex: lighting,
    });

    shadeEffect.set({
      params: {
        lamp: [lampX, lampY, lampZ],
        power: 1.5,
        color: [1, 0.92, 0.82],
        gloss: 1,
        size: FIELD_SIZE,
        origin: origin,
        dpr: Math.min(window.devicePixelRatio, 2),
        exposure: 1.2,
      },
      field: field,
      lighting: lighting,
      samp: linear,
      outTex: output,
    });

    frame.pass({ target: field, clear: [0, 0, 0, 0] }, fieldEffect);
    frame.pass({ target: lighting, clear: [0, 0, 0, 0] }, occEffect);
    frame.pass({ target: output, clear: [0, 0, 0, 1] }, shadeEffect);
  });

  const resize = () => {
    const w = table.clientWidth || window.innerWidth;
    const h = table.clientHeight || window.innerHeight;
    output.resize([w, h]);
  };
  window.addEventListener('resize', resize);

  // Re-capturar surfaces cuando el mouse se mueve sobre celdas (hover state)
  table.addEventListener('pointermove', () => {
    // El loop ya lee :hover cada frame, no se necesita hacer nada extra
  }, { passive: true });

  return {
    supported: true,
    dispose: () => {
      stop(); dispose();
      try { field.destroy(); } catch (_) {}
      try { lighting.destroy(); } catch (_) {}
      try { surfacesBuf.destroy(); } catch (_) {}
    },
    resize,
  };
}
