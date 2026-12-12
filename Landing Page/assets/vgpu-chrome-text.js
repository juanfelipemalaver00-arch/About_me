/**
 * vgpu-chrome-text.js — Título en cromo líquido ultra-simple.
 * Shader mínimo que dibuja la máscara de texto con brillo cromado.
 * Diseñado para compilar sin errores en cualquier navegador con WebGPU.
 */

import { createVGpuCanvas, createEffect, startFrameLoop } from './vgpu-core.js';
import { sampler, target } from 'https://esm.sh/vgpu';

// ---------------------------------------------------------------------------
// Utilidad: generar máscara de texto en canvas 2D
// ---------------------------------------------------------------------------

function renderTextMask(text, fontSizePx = 120, fontFamily = "'Inter', sans-serif") {
  const off = document.createElement('canvas');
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
// WGSL Shaders — Ultra simple
// ---------------------------------------------------------------------------

const MASK_WGSL = `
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
  time: f32,
  reveal: f32,
  size: vec2f,
  padding: vec2f,
};
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var field: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let p = uv * 2.0 - 1.0;
  let aspect = params.size.x / params.size.y;
  let q = vec2f(p.x * aspect, p.y);

  // Leer la máscara de texto
  let mask = textureSampleLevel(field, samp, uv, 0.0).r;

  // Efecto cromado: brillo en los bordes del texto
  let dx = dFdx(mask);
  let dy = dFdy(mask);
  let edge = length(vec2f(dx, dy));
  let shine = smoothstep(0.0, 0.1, edge);

  // Color cromado: blanco brillante en bordes, azul cielo en interior
  let chrome = mix(vec3f(0.9, 0.95, 1.0), vec3f(0.2, 0.6, 1.0), mask);
  chrome += vec3f(1.0) * shine * 0.5;

  // Reveal animado diagonal
  let revealFront = params.reveal * 1.6 - 0.3;
  let diagonal = (uv.x + uv.y) * 0.5;
  let show = smoothstep(diagonal - 0.2, diagonal + 0.2, revealFront);

  // Fondo transparente
  let alpha = mask * show;

  return vec4f(chrome, alpha);
}
`;

const PRESENT_WGSL = `
struct Params { time: f32, padding: vec2f, };
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var scene_texture: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let scene = textureSampleLevel(scene_texture, samp, uv, 0.0).rgb;
  return vec4f(scene, 1.0);
}
`;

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

  // 1. Máscara de texto
  const maskCanvas = renderTextMask(text);
  const maskTex = gpu.gpu.createTexture({
    label: 'chrome-mask',
    size: [maskCanvas.width, maskCanvas.height],
    format: 'rgba8unorm',
    usage: 0x02 | 0x04 | 0x10,
  });
  gpu.gpu.queue.copyExternalImageToTexture(
    { source: maskCanvas, origin: { x: 0, y: 0 }, flipY: false },
    { texture: maskTex, origin: { x: 0, y: 0 } },
    [maskCanvas.width, maskCanvas.height]
  );

  // 2. Campo (usamos la máscara directamente como field)
  const FIELD_SIZE = [maskCanvas.width, maskCanvas.height];
  const field = target(gpu, { size: FIELD_SIZE, format: 'rgba16float', label: 'chrome-field' });

  const maskEffect = await createEffect(gpu, MASK_WGSL, field);
  maskEffect.set({ params: { invSize: [1/FIELD_SIZE[0], 1/FIELD_SIZE[1]] }, maskTex: maskTex, samp: linear });

  // 3. Target intermedio para la escena
  let sceneSize = [output.size[0], output.size[1]];
  const sceneTarget = target(gpu, { size: sceneSize, format: 'rgba16float', label: 'chrome-scene' });

  const march = await createEffect(gpu, MARCH_WGSL, sceneTarget);
  const present = await createEffect(gpu, PRESENT_WGSL, output.format);

  // Estado
  const timeStart = performance.now();
  let reveal = 0;

  const { start, stop } = startFrameLoop(gpu, (frame) => {
    const now = (performance.now() - timeStart) / 1000;
    reveal = Math.min(1, now / 1.4);

    const size = output.size;

    maskEffect.set({ params: { invSize: [1/FIELD_SIZE[0], 1/FIELD_SIZE[1]] }, maskTex: maskTex, samp: linear });

    march.set({
      params: {
        time: now,
        reveal: reveal,
        size: size,
        padding: [0, 0],
      },
      field: field,
      samp: linear,
    });

    present.set({ params: { time: now, padding: [0, 0] }, scene_texture: sceneTarget, samp: linear });

    frame.pass(field, maskEffect);
    frame.pass(sceneTarget, march);
    frame.pass(output, present);
  });

  const resize = () => {
    const w = canvas.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || window.innerHeight;
    if (w === 0 || h === 0) return;
    sceneSize = [w, h];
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
      try { sceneTarget.destroy(); } catch (_) {}
    },
    resize,
  };
}
