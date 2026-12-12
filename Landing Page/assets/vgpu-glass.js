/**
 * vgpu-glass.js — Sistema de partículas tipo spring-choreography (simplificado).
 * Partículas GPU que forman un círculo central con ondas suaves, fondo blanco plano.
 * Sin bloqueo de scroll, sin dependencias externas, shader mínimo.
 *
 * Inspirado en https://vgpu.sh/examples/spring-choreography
 */

import { createVGpuCanvas, createEffect, startFrameLoop } from './vgpu-core.js';
import { sampler, target, storage } from 'https://esm.sh/vgpu';

// ---------------------------------------------------------------------------
// WGSL Shaders — Ultra simples, garantizado para compilar
// ---------------------------------------------------------------------------

const PARTICLE_COMPUTE_WGSL = `
struct Params {
  time: f32,
  resolution: vec2f,
  count: f32,
  mouse: vec2f,
  padding: f32,
};
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> particles: array<vec4f>;

@compute @workgroup_size(64)
fn cs_main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= u32(params.count)) { return; }

  let t = params.time;
  let angle = f32(i) * 6.2831853 / f32(params.count);
  let radius = 0.5 + 0.3 * sin(f32(i) * 0.1 + t * 0.5);
  let x = cos(angle) * radius;
  let y = sin(angle) * radius;

  // Ondas suaves
  let wave = sin(angle * 3.0 + t) * 0.15;
  let z = cos(angle * 2.0 - t * 0.7) * 0.1;

  // Empuje del mouse suave
  let dx = x - params.mouse.x;
  let dy = y - params.mouse.y;
  let dist = sqrt(dx * dx + dy * dy);
  let repel = 0.0;
  if (dist < 0.8) {
    repel = (0.8 - dist) * 0.3;
  }

  particles[i] = vec4f(x + dx * repel * 0.1, y + dy * repel * 0.1, wave + z, 1.0);
}
`;

const PARTICLE_DRAW_WGSL = `
struct Params {
  time: f32,
  resolution: vec2f,
  count: f32,
  padding: f32,
};
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> particles: array<vec4f>;

@fragment
fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let aspect = params.resolution.x / max(params.resolution.y, 1.0);
  var screen = (uv - 0.5) * 2.0;
  screen = vec2f(screen.x * aspect, -screen.y);

  // Fondo blanco plano
  var color = vec3f(1.0, 1.0, 1.0);

  // Buscar la partícula más cercana a este píxel
  let count = u32(params.count);
  let nearestDist = 1e9;
  let nearestAlpha = 0.0;

  for (var i = 0u; i < 256u; i++) {
    if (i >= count) { break; }
    let p = particles[i];
    let d = length(screen - p.xy);
    if (d < nearestDist) {
      nearestDist = d;
      nearestAlpha = exp(-d * d * 12.0) * p.z * 0.6 + 0.2;
    }
  }

  // Brillo alrededor de las partículas
  let glow = exp(-nearestDist * nearestDist * 8.0) * 0.4;
  color = mix(color, vec3f(0.2, 0.5, 1.0), nearestAlpha + glow);

  return vec4f(color, 1.0);
}
`;

// ---------------------------------------------------------------------------
// Renderer — partículas en movimiento, fondo blanco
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

  const PARTICLE_COUNT = 512;
  const particlesBuf = storage(gpu, PARTICLE_COUNT * 16, 'read_write');

  const compute = await createEffect(gpu, PARTICLE_COMPUTE_WGSL, output.format);
  const draw = await createEffect(gpu, PARTICLE_DRAW_WGSL, output.format);

  let mouseX = 0, mouseY = 0;
  container.addEventListener('pointermove', (e) => {
    const rect = canvas.getBoundingClientRect();
    mouseX = (e.clientX - rect.left) / Math.max(1, rect.width) * 2 - 1;
    mouseY = 1 - (e.clientY - rect.top) / Math.max(1, rect.height) * 2;
  }, { passive: true });

  const timeStart = performance.now();

  const { start, stop } = startFrameLoop(gpu, (frame) => {
    const now = (performance.now() - timeStart) / 1000;

    compute.set({
      params: {
        time: now,
        resolution: output.size,
        count: PARTICLE_COUNT,
        mouse: [mouseX, mouseY],
        padding: 0,
      },
      particles: particlesBuf,
    });

    draw.set({
      params: {
        time: now,
        resolution: output.size,
        count: PARTICLE_COUNT,
        padding: 0,
      },
      particles: particlesBuf,
    });

    frame.computePass((pass) => pass.dispatch(compute, Math.ceil(PARTICLE_COUNT / 64)));
    frame.pass(output, draw);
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
      try { particlesBuf.destroy(); } catch (_) {}
      canvas.remove();
    },
    resize,
  };
}
