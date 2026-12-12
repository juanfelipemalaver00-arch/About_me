/**
 * vgpu-glass.js — Escultura de vidrio ligera para el intro stage.
 * Adaptado de https://vgpu.sh/examples/glass-sculpture
 * Versión simplificada: fondo blanco plano, menos pasos de raymarch,
 * sin bloqueo de scroll de página.
 *
 * Uso: importar e invocar initGlass(container) desde script.js
 */

import { createVGpuCanvas, createEffect, startFrameLoop } from './vgpu-core.js';
import { sampler, target } from 'https://esm.sh/vgpu';

// ---------------------------------------------------------------------------
// WGSL Shaders — Versión simplificada para bajo lag
// ---------------------------------------------------------------------------

const SCULPTURE_WGSL = `
struct Params {
  resolution: vec2f,
  time: f32,
  yaw: f32,
  pitch: f32,
  radius: f32,
  padding: f32,
  key_color: vec4f,
  background_color: vec4f,
};
@group(0) @binding(0) var<uniform> params: Params;

const FLOOR_HEIGHT: f32 = -1.2;
const GLASS_IOR: f32 = 1.45;
const HIT_EPSILON: f32 = 0.001;

fn rotate2(angle: f32) -> mat2x2f {
  let c = cos(angle);
  let s = sin(angle);
  return mat2x2f(c, s, -s, c);
}

fn smooth_union(a: f32, b: f32, radius: f32) -> f32 {
  let blend = clamp(0.5 + 0.5 * (b - a) / radius, 0.0, 1.0);
  return mix(b, a, blend) - radius * blend * (1.0 - blend);
}

fn torus_distance(point: vec3f, radii: vec2f) -> f32 {
  return length(vec2f(length(point.xz) - radii.x, point.y)) - radii.y;
}

fn rounded_box_distance(point: vec3f, bounds: vec3f, radius: f32) -> f32 {
  let delta = abs(point) - bounds;
  return length(max(delta, vec3f(0.0))) + min(max(delta.x, max(delta.y, delta.z)), 0.0) - radius;
}

fn sculpture_distance(world_point: vec3f) -> f32 {
  let rotated = rotate2(params.time * 0.15) * world_point.xz;
  let point = vec3f(rotated.x, world_point.y, rotated.y);

  // Anillo simple + cinta (forma estable, baja complejidad)
  let angle = atan2(point.z, point.x);
  let cross_section = rotate2(angle * 1.0 + params.time * 0.2) * vec2f(length(point.xz) - 0.8, point.y);
  let ribbon = rounded_box_distance(vec3f(cross_section, 0.0), vec3f(0.3, 0.1, 0.0), 0.06);
  let ring = torus_distance(point, vec2f(1.0, 0.05));
  return smooth_union(ribbon, ring, 0.12);
}

fn sculpture_normal(point: vec3f) -> vec3f {
  let epsilon = 0.001;
  let axis = vec2f(1.0, -1.0);
  return normalize(
    axis.xyy * sculpture_distance(point + axis.xyy * epsilon) +
    axis.yyx * sculpture_distance(point + axis.yyx * epsilon) +
    axis.yxy * sculpture_distance(point + axis.yxy * epsilon) +
    axis.xxx * sculpture_distance(point + axis.xxx * epsilon)
  );
}

fn march_surface(origin: vec3f, direction: vec3f, distance_sign: f32, limit: f32, step_limit: i32) -> f32 {
  var travel = 0.0;
  for (var step_index = 0; step_index < 64; step_index += 1) {
    if (step_index >= step_limit) { break; }
    let distance = sculpture_distance(origin + direction * travel) * distance_sign;
    if (distance < HIT_EPSILON) { return travel; }
    travel += distance * 0.9;
    if (travel > limit) { break; }
  }
  return -1.0;
}

fn fresnel_schlick(cosine: f32) -> f32 {
  return 0.04 + 0.96 * pow(clamp(1.0 - cosine, 0.0, 1.0), 5.0);
}

fn trace_glass(origin: vec3f, direction: vec3f, hit_distance: f32, ior: f32) -> vec3f {
  var position = origin + direction * hit_distance;
  var ray = refract(direction, sculpture_normal(position), 1.0 / ior);
  var radiance = vec3f(0.0);
  var throughput = 1.0;

  // Solo 1 bounce para bajo lag
  for (var bounce = 0; bounce < 1; bounce += 1) {
    let start = position + ray * 0.004;
    let exit_distance = march_surface(start, ray, -1.0, 4.0, 40);
    if (exit_distance < 0.0) {
      radiance += params.background_color.rgb * throughput;
      throughput = 0.0;
      break;
    }
    position = start + ray * exit_distance;
    let inward_normal = -sculpture_normal(position);
    let exit_ray = refract(ray, inward_normal, ior);
    if (dot(exit_ray, exit_ray) < 0.5) {
      ray = reflect(ray, inward_normal);
      continue;
    }
    let reflection = fresnel_schlick(dot(-ray, inward_normal));
    let outside = params.background_color.rgb;
    if (exit_ray.y < 0.0) {
      let floor_distance = (FLOOR_HEIGHT - position.y) / exit_ray.y;
      let floor_point = position + exit_ray * floor_distance;
      let floor_shade = mix(vec3f(0.95), vec3f(0.85), smoothstep(1.0, 4.0, length(floor_point.xz)));
      outside = mix(floor_shade, outside, smoothstep(2.0, 5.0, length(floor_point.xz)));
    }
    radiance += outside * (1.0 - reflection) * throughput;
    throughput *= reflection;
    ray = reflect(ray, inward_normal);
    if (throughput < 0.05) { break; }
  }
  radiance += params.background_color.rgb * throughput;
  return radiance;
}

@fragment
fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let aspect = params.resolution.x / max(params.resolution.y, 1.0);
  var screen = (uv - 0.5) * 2.0;
  screen = vec2f(screen.x * aspect, -screen.y);

  let camera_position = vec3f(
    params.radius * sin(params.yaw) * cos(params.pitch),
    params.radius * sin(params.pitch) + 0.1,
    params.radius * cos(params.yaw) * cos(params.pitch)
  );
  let forward = normalize(vec3f(0.0, -0.05, 0.0) - camera_position);
  let right = normalize(cross(forward, vec3f(0.0, 1.0, 0.0)));
  let up = cross(right, forward);
  let ray = normalize(screen.x * right + screen.y * up + 2.2 * forward);

  let surface_steps = i32(mix(40.0, 80.0, 1.0));
  let sculpture_hit = march_surface(camera_position, ray, 1.0, 10.0, surface_steps);
  let floor_hit = select(-1.0, (FLOOR_HEIGHT - camera_position.y) / ray.y, ray.y < 0.0);
  var color: vec3f;

  if (sculpture_hit > 0.0 && (floor_hit < 0.0 || sculpture_hit < floor_hit)) {
    let point = camera_position + ray * sculpture_hit;
    let normal = sculpture_normal(point);
    let reflection_weight = fresnel_schlick(-dot(ray, normal));
    let refracted = trace_glass(camera_position, ray, sculpture_hit, GLASS_IOR);
    color = mix(refracted, params.key_color.rgb, reflection_weight * 0.3);
  } else if (floor_hit > 0.0) {
    let floor_point = camera_position + ray * floor_hit;
    let floor_shade = mix(vec3f(0.97), vec3f(0.90), smoothstep(1.0, 3.0, length(floor_point.xz)));
    color = floor_shade;
  } else {
    color = params.background_color.rgb;
  }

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
// Renderer de glass sculpture (ligero, sin bloqueo de scroll)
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
  // Nunca capturar eventos de scroll
  canvas.style.userSelect = 'none';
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

  // Efectos (shaders preparados con prepareShader)
  const sculpture = await createEffect(gpu, SCULPTURE_WGSL, hdr);
  const present = await createEffect(gpu, PRESENT_WGSL, output.format);

  // Camera state (órbital suave, automático)
  let yaw = 0.9;
  let pitch = 0.28;
  let radius = 3.6;

  // pointermove solo rota suavemente, no bloquea scroll
  container.addEventListener('pointermove', (e) => {
    const rect = canvas.getBoundingClientRect();
    const x = (e.clientX - rect.left) / Math.max(1, rect.width);
    const y = (e.clientY - rect.top) / Math.max(1, rect.height);
    yaw = (x - 0.5) * 2.0;
    pitch = 0.2 + (1 - y) * 0.8;
  }, { passive: true });

  // NO hay event listener de wheel — el scroll de página nunca se bloquea

  const timeStart = performance.now();

  const { start, stop } = startFrameLoop(gpu, (frame) => {
    const now = (performance.now() - timeStart) / 1000;

    // Rotación automática suave
    yaw += 0.002;
    pitch = 0.28 + Math.sin(now * 0.5) * 0.05;
    radius = 3.6;

    // Fondo blanco plano
    const keyColor = [1, 0.95, 0.9, 0];
    const bgColor = [1, 1, 1, 0];

    sculpture.set({
      params: {
        resolution: size,
        time: now,
        yaw: yaw,
        pitch: pitch,
        radius: radius,
        padding: 0,
        key_color: [...keyColor],
        background_color: [...bgColor],
      },
    });

    present.set({ params: { time: now, padding: [0, 0] }, scene_texture: hdr, linear_sampler: linearSampler });

    // Render passes mínimos (sin bloom para bajo lag)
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
