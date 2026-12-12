/**
 * vgpu-physical-ui.js — Fondo visual para la tabla periódica.
 * Canvas transparente que NO daña el fondo de la tabla.
 * Solo dibuja efectos de luz sutil sobre las celdas.
 */

import { createVGpuCanvas, createEffect, startFrameLoop } from './vgpu-core.js';
import { sampler, target } from 'https://esm.sh/vgpu';

const FIELD_WGSL = `
struct Params {
  time: f32,
  size: vec2f,
  mouse: vec2f,
  padding: f32,
};
@group(0) @binding(0) var<uniform> params: Params;

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let p = uv * 2.0 - 1.0;
  let aspect = params.size.x / params.size.y;
  let q = vec2f(p.x * aspect, p.y);

  let d1 = length(q - vec2f(sin(params.time * 0.5) * 0.4, cos(params.time * 0.3) * 0.3));
  let d2 = length(q - vec2f(-sin(params.time * 0.4) * 0.3, -cos(params.time * 0.5) * 0.4));
  let d3 = length(q - params.mouse * 2.0 - 1.0);

  let h = exp(-d1 * d1 * 2.0) * 0.4
        + exp(-d2 * d2 * 2.0) * 0.3
        + exp(-d3 * d3 * 3.0) * 0.5;

  let base = 0.15 + sin(q.x * 3.0 + params.time) * 0.05 * cos(q.y * 3.0 + params.time) * 0.05;
  let gloss = 0.2 + h * 0.5;
  let emission = h * 0.3;

  return vec4f(base + h * 0.1, 0.0, emission, gloss);
}
`;

const SHADE_WGSL = `
struct Params {
  lamp: vec3f,
  power: f32,
  color: vec3f,
  size: vec2f,
  padding: vec2f,
};
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var field: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let h = textureSampleLevel(field, samp, uv, 0.0).r;
  let emission = textureSampleLevel(field, samp, uv, 0.0).b;
  let gloss = textureSampleLevel(field, samp, uv, 0.0).a;

  let hRight = textureSampleLevel(field, samp, uv + vec2f(1.0 / params.size.x, 0.0), 0.0).r;
  let hDown = textureSampleLevel(field, samp, uv + vec2f(0.0, 1.0 / params.size.y), 0.0).r;
  let normal = normalize(vec3f(h - hRight, h - hDown, 1.0));

  let toLamp = normalize(params.lamp.xy - vec2f(uv.x * 2.0 - 1.0, uv.y * 2.0 - 1.0) * params.size.x * 0.5);
  let diffuse = pow(max(dot(normal.xy, toLamp), 0.0), 2.0) * params.power * params.color;
  let specular = pow(max(dot(normal, vec3f(0.0, 0.0, 1.0)), 0.0), 32.0 * max(gloss, 0.1)) * 0.4;

  var col = vec3f(0.98, 0.99, 1.0) * (0.5 + diffuse);
  col += vec3f(1.0, 1.0, 1.0) * specular * 0.4;
  col += vec3f(1.0, 0.8, 0.6) * emission * 0.6;

  let centered = uv - 0.5;
  col *= 1.0 - dot(centered, centered) * 0.1;

  // Alpha bajo para que sea transparente y no dañe el fondo de la tabla
  return vec4f(col, 0.4);
}
`;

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
  canvas.style.touchAction = 'none';

  const { supported, gpu, output, dispose, ready } = await createVGpuCanvas(canvas, { dpr: [1, 2] });
  if (!supported || !gpu || !output) return { supported: false, dispose: () => {} };

  const linear = sampler(gpu, {
    minFilter: 'linear', magFilter: 'linear',
    addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge',
  });

  let size = [output.size[0], output.size[1]];
  const field = target(gpu, { size, format: 'rgba16float', label: 'physical-field' });

  const fieldEffect = await createEffect(gpu, FIELD_WGSL, field);
  const shadeEffect = await createEffect(gpu, SHADE_WGSL, output.format);

  let mouseX = 0, mouseY = 0;
  window.addEventListener('mousemove', (e) => {
    const rect = table.getBoundingClientRect();
    mouseX = (e.clientX - rect.left) / Math.max(1, rect.width);
    mouseY = (e.clientY - rect.top) / Math.max(1, rect.height);
  }, { passive: true });

  const timeStart = performance.now();

  const { start, stop } = startFrameLoop(gpu, (frame) => {
    const now = (performance.now() - timeStart) / 1000;

    const tableRect = table.getBoundingClientRect();
    const lampX = tableRect.left + tableRect.width / 2 + Math.sin(now * 0.3) * 60;
    const lampY = tableRect.top - 40;

    fieldEffect.set({
      params: {
        time: now,
        size: size,
        mouse: [mouseX, mouseY],
        padding: 0,
      },
    });

    shadeEffect.set({
      params: {
        lamp: [lampX, lampY, 200],
        power: 1.5,
        color: [1, 0.92, 0.82],
        size: size,
        padding: [0, 0],
      },
      field: field,
      samp: linear,
    });

    frame.pass({ target: field, clear: [0, 0, 0, 0] }, fieldEffect);
    frame.pass({ target: output, clear: [0, 0, 0, 0] }, shadeEffect);
  });

  const resize = () => {
    const w = table.clientWidth || window.innerWidth;
    const h = table.clientHeight || window.innerHeight;
    if (w === 0 || h === 0) return;
    if (Math.abs(w - size[0]) > 5 || Math.abs(h - size[1]) > 5) {
      output.resize([w, h]);
      size = [w, h];
      field.resize([w, h]);
    }
  };
  window.addEventListener('resize', resize);

  return {
    supported: true,
    dispose: () => {
      stop(); dispose();
      try { field.destroy(); } catch (_) {}
    },
    resize,
  };
}
