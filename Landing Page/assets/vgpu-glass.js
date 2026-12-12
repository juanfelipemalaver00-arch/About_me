/**
 * vgpu-glass.js — Escultura de vidrio ultra-simple.
 * Dibuja directo al output sin targets intermedios.
 * Fondo blanco plano, círculo translúcido azul cielo.
 */

import { createVGpuCanvas, createEffect, startFrameLoop } from './vgpu-core.js';
import { sampler, target } from 'https://esm.sh/vgpu';

// ---------------------------------------------------------------------------
// WGSL Shader — Mínimo, garantizado para compilar
// ---------------------------------------------------------------------------

const SCULPTURE_WGSL = `
struct Params {
  resolution: vec2f,
  time: f32,
  center: vec2f,
  color: vec4f,
};
@group(0) @binding(0) var<uniform> params: Params;

@fragment
fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let aspect = params.resolution.x / max(params.resolution.y, 1.0);
  var screen = (uv - 0.5) * 2.0;
  screen = vec2f(screen.x * aspect, -screen.y);

  // Fondo blanco plano
  var color = vec3f(1.0, 1.0, 1.0);

  // Círculo translúcido (escultura de vidrio simplificada)
  let d = length(screen - params.center);
  let glow = exp(-d * d * 1.5) * 0.4;
  let rim = smoothstep(0.85, 1.0, d);
  let inner = smoothstep(1.0, 0.5, d);

  // Efecto de vidrio: centro brillante + borde definido + sombra
  color = mix(color, params.color.rgb, glow * inner * 1.5);
  color = mix(color, params.color.rgb, rim * 1.2);
  // Borde oscuro para definir la forma sobre fondo blanco
  let border = smoothstep(0.95, 1.0, d);
  color = mix(color, vec3f(0.2, 0.4, 0.8), border * 0.6);

  return vec4f(color, 1.0);
}
`;

// ---------------------------------------------------------------------------
// Renderer — dibujo directo al output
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

  // Efecto único que dibuja directo al output
  const sculpture = await createEffect(gpu, SCULPTURE_WGSL, output.format);

  let angle = 0;
  const timeStart = performance.now();

  const { start, stop } = startFrameLoop(gpu, (frame) => {
    const now = (performance.now() - timeStart) / 1000;
    angle += 0.002;

    const cx = Math.sin(angle * 0.5) * 0.3;
    const cy = Math.cos(angle * 0.3) * 0.2;

    sculpture.set({
      params: {
        resolution: output.size,
        time: now,
        center: [cx, cy],
        color: [0.1, 0.4, 0.9, 0],   // azul más fuerte para que se vea sobre blanco
      },
    });

    frame.pass(output, sculpture);
  });

  const resize = () => {
    const w = container.clientWidth || window.innerWidth;
    const h = container.clientHeight || window.innerHeight;
    if (w === 0 || h === 0) return;
    output.resize([w, h]);
  };
  window.addEventListener('resize', resize);

  return {
    supported: true,
    dispose: () => {
      stop();
      dispose();
      canvas.remove();
    },
    resize,
  };
}
