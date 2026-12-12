/**
 * vgpu-glass.js — Escultura de vidrio ultra-simple para bajo lag.
 * Shader mínimo que dibuja una forma de vidrio translúcido sobre fondo blanco.
 * Diseñado para compilar sin errores en cualquier navegador con WebGPU.
 */

import { createVGpuCanvas, createEffect, startFrameLoop } from './vgpu-core.js';
import { sampler, target } from 'https://esm.sh/vgpu';

// ---------------------------------------------------------------------------
// WGSL Shader — Ultra simple, garantizado para compilar
// ---------------------------------------------------------------------------

const SCULPTURE_WGSL = `
struct Params {
  resolution: vec2f,
  time: f32,
  center: vec2f,
  radius: f32,
  color: vec4f,
  bg_color: vec4f,
};
@group(0) @binding(0) var<uniform> params: Params;

@fragment
fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let aspect = params.resolution.x / max(params.resolution.y, 1.0);
  var screen = (uv - 0.5) * 2.0;
  screen = vec2f(screen.x * aspect, -screen.y);

  // Fondo blanco plano
  var color = params.bg_color.rgb;

  // Círculo translúcido (escultura de vidrio simplificada)
  let d = length(screen - params.center);
  let glow = exp(-d * d * 1.5) * 0.3;
  let rim = smoothstep(params.radius - 0.05, params.radius, d);
  let inner = smoothstep(params.radius, params.radius - 0.3, d);

  // Efecto de vidrio: borde brillante + centro translúcido
  color += params.color.rgb * glow * (1.0 - rim) * inner;
  color += params.color.rgb * rim * 0.6;

  return vec4f(color, 1.0);
}
`;

const PRESENT_WGSL = `
struct Params { time: f32, padding: vec2f, };
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var scene_texture: texture_2d<f32>;
@group(0) @binding(2) var linear_sampler: sampler;
@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let scene = textureSampleLevel(scene_texture, linear_sampler, uv, 0.0).rgb;
  return vec4f(scene, 1.0);
}
`;

// ---------------------------------------------------------------------------
// Renderer
// ---------------------------------------------------------------------------

export async function initGlass(container) {
  const canvas = document.createElement('canvas');
  canvas.style.position = 'absolute';
  canvas.style.inset = '0';
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.style.display = 'block';
  canvas.style.zIndex = '1';
  canvas.style.pointerEvents = 'none';
  canvas.style.touchAction = 'none';
  container.appendChild(canvas);

  const { supported, gpu, output, dispose, ready } = await createVGpuCanvas(canvas, { dpr: [1, 2] });
  if (!supported || !gpu || !output) {
    return { supported: false, dispose: () => {} };
  }

  const linearSampler = sampler(gpu, {
    minFilter: 'linear',
    magFilter: 'linear',
    addressModeU: 'clamp-to-edge',
    addressModeV: 'clamp-to-edge',
  });

  const HDR_FORMAT = 'rgba16float';

  // Targets
  let size = [output.size[0], output.size[1]];
  const hdr = target(gpu, { size, format: HDR_FORMAT, label: 'glass-hdr' });

  // Efectos
  const sculpture = await createEffect(gpu, SCULPTURE_WGSL, hdr);
  const present = await createEffect(gpu, PRESENT_WGSL, output.format);

  // Rotación automática suave
  let angle = 0;

  const timeStart = performance.now();

  const { start, stop } = startFrameLoop(gpu, (frame) => {
    const now = (performance.now() - timeStart) / 1000;
    angle += 0.002;

    // Fondo blanco plano
    const bgColor = [1, 1, 1, 0];
    // Color azul cielo translúcido
    const glassColor = [0.3, 0.7, 1.0, 0];

    // Centro que se mueve suavemente
    const cx = Math.sin(angle * 0.5) * 0.3;
    const cy = Math.cos(angle * 0.3) * 0.2;

    sculpture.set({
      params: {
        resolution: size,
        time: now,
        center: [cx, cy],
        radius: 0.8,
        color: [...glassColor],
        bg_color: [...bgColor],
      },
    });

    present.set({ params: { time: now, padding: [0, 0] }, scene_texture: hdr, linear_sampler: linearSampler });

    frame.pass(hdr, sculpture);
    frame.pass(output, present);
  });

  const resize = () => {
    const w = container.clientWidth || window.innerWidth;
    const h = container.clientHeight || window.innerHeight;
    if (w === 0 || h === 0) return;
    if (Math.abs(w - size[0]) > 5 || Math.abs(h - size[1]) > 5) {
      output.resize([w, h]);
      size = [w, h];
      hdr.resize([w, h]);
    }
  };
  window.addEventListener('resize', resize);

  return {
    supported: true,
    dispose: () => {
      stop();
      dispose();
      try { hdr.destroy(); } catch (_) {}
      canvas.remove();
    },
    resize,
  };
}
