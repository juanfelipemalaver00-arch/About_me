/**
 * vgpu-glass.js — Escultura de vidrio raymarchada para el intro stage.
 * Adaptado de https://vgpu.sh/examples/glass-sculpture
 * Reemplaza (o complementa) la escultura Three.js actual con vidrio,
 * refracción, dispersión cromática, absorción y bloom.
 *
 * Uso: importar e invocar initGlass(canvas) desde script.js
 */

import { createVGpuCanvas, createEffect, startFrameLoop } from './vgpu-core.js';
import { sampler, target } from 'https://esm.sh/vgpu';

// ---------------------------------------------------------------------------
// WGSL Shaders (embebidos como strings para no depender de bundler de .wgsl)
// ---------------------------------------------------------------------------

const SCULPTURE_WGSL = `
struct Params {
  resolution: vec2f,
  shape: f32,
  tint: f32,
  time: f32,
  quality: f32,
  yaw: f32,
  pitch: f32,
  radius: f32,
  dispersion: f32,
  strip_angle: f32,
  floor_luminance: f32,
  padding: f32,
  key: vec4f,
  key_color: vec4f,
  rim: vec4f,
  rim_color: vec4f,
  background_top: vec4f,
  background_bottom: vec4f,
};
@group(0) @binding(0) var<uniform> params: Params;

const FLOOR_HEIGHT: f32 = -1.05;
const GLASS_IOR: f32 = 1.5;
const HIT_EPSILON: f32 = 0.0008;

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
  let rotated = rotate2(params.time * 0.25) * world_point.xz;
  let point = vec3f(rotated.x, world_point.y, rotated.y);
  let mode = i32(params.shape + 0.5);

  if (mode == 1) {
    let frequency = 5.0;
    let gyroid = (
      sin(point.x * frequency) * cos(point.y * frequency) +
      sin(point.y * frequency) * cos(point.z * frequency) +
      sin(point.z * frequency) * cos(point.x * frequency)
    ) / frequency;
    return max(length(point) - 1.0, abs(gyroid) - 0.07);
  }

  if (mode == 2) {
    var distance = 100000.0;
    for (var i = 0; i < 6; i += 1) {
      let index = f32(i);
      let center = vec3f(
        sin(params.time * 0.7 + index * 2.1),
        cos(params.time * 0.5 + index * 1.3) * 0.6,
        sin(params.time * 0.6 + index * 0.7 + 1.0)
      ) * 0.55;
      let radius = 0.42 + sin(index * 3.0 + params.time) * 0.1;
      distance = smooth_union(distance, length(point - center) - radius, 0.35);
    }
    return distance;
  }

  let angle = atan2(point.z, point.x);
  let cross_section = rotate2(angle * 1.5 + params.time * 0.5) * vec2f(length(point.xz) - 0.75, point.y);
  let ribbon = rounded_box_distance(vec3f(cross_section, 0.0), vec3f(0.34, 0.12, 0.0), 0.08);
  let ring = torus_distance(point, vec2f(1.05, 0.06));
  return smooth_union(ribbon, ring, 0.15);
}

fn sculpture_normal(point: vec3f) -> vec3f {
  let epsilon = 0.0015;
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
  for (var step_index = 0; step_index < 160; step_index += 1) {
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

fn softbox(direction: vec3f, light_direction: vec3f, hardness: f32, power: f32) -> f32 {
  return pow(clamp(dot(direction, light_direction), 0.0, 1.0), hardness) * power;
}

fn studio_radiance(direction: vec3f) -> vec3f {
  let sky_mix = pow(clamp(direction.y * 0.5 + 0.5, 0.0, 1.0), 1.5);
  var color = mix(params.background_bottom.rgb, params.background_top.rgb, sky_mix);
  color += params.key_color.rgb * softbox(direction, normalize(params.key.xyz), 24.0, params.key.w);
  color += params.rim_color.rgb * softbox(direction, normalize(params.rim.xyz), 40.0, params.rim.w);
  color += params.background_top.rgb * softbox(direction, vec3f(0.0, 1.0, 0.0), 6.0, 0.6);
  let strip_axis = vec2f(cos(params.strip_angle), sin(params.strip_angle));
  let strip_horizontal = abs(dot(direction.xz, strip_axis));
  let strip = smoothstep(0.985, 1.0, strip_horizontal) * smoothstep(0.35, 0.0, abs(direction.y - 0.1));
  color += mix(vec3f(1.0), params.key_color.rgb, 0.3) * strip * 3.0 * clamp(params.key.w / 6.0, 0.3, 1.5);
  return color;
}

fn absorption_color() -> vec3f {
  let mode = i32(params.tint + 0.5);
  if (mode == 1) { return vec3f(0.95, 0.45, 0.60); }   // rose
  if (mode == 2) { return vec3f(0.35, 0.55, 0.95); }   // cobalt
  if (mode == 3) { return vec3f(0.50, 0.90, 0.65); }   // emerald
  return vec3f(0.0);                                      // clear
}

fn shade_floor(point: vec3f, incoming: vec3f) -> vec3f {
  let radius = length(point.xz);
  var color = params.background_bottom.rgb * params.floor_luminance * (1.0 + 0.25 * smoothstep(3.5, 0.0, radius));
  color += studio_radiance(reflect(incoming, vec3f(0.0, 1.0, 0.0))) * fresnel_schlick(-incoming.y) * 0.5;
  color *= 1.0 - 0.45 * smoothstep(1.5, 0.3, radius);
  let key_direction = normalize(params.key.xyz);
  let caustic_position = point.xz + key_direction.xz * 0.55;
  let caustic = pow(smoothstep(0.9, 0.0, length(caustic_position)), 3.0);
  let pulse = 0.6 + 0.4 * sin(params.time * 1.3);
  color += params.key_color.rgb * caustic * pulse * 0.35 * clamp(params.key.w / 6.0, 0.2, 1.5);
  return color;
}

fn trace_glass(origin: vec3f, direction: vec3f, hit_distance: f32, ior: f32) -> vec3f {
  var position = origin + direction * hit_distance;
  var ray = refract(direction, sculpture_normal(position), 1.0 / ior);
  var radiance = vec3f(0.0);
  var throughput = 1.0;
  var internal_distance = 0.0;

  for (var bounce = 0; bounce < 3; bounce += 1) {
    let start = position + ray * 0.004;
    let exit_distance = march_surface(start, ray, -1.0, 6.0, 90);
    if (exit_distance < 0.0) {
      radiance += studio_radiance(ray) * throughput;
      throughput = 0.0;
      break;
    }
    internal_distance += exit_distance;
    position = start + ray * exit_distance;
    let inward_normal = -sculpture_normal(position);
    let exit_ray = refract(ray, inward_normal, ior);
    if (dot(exit_ray, exit_ray) < 0.5) {
      ray = reflect(ray, inward_normal);
      continue;
    }
    let reflection = fresnel_schlick(dot(-ray, inward_normal));
    var outside = studio_radiance(exit_ray);
    if (exit_ray.y < 0.0) {
      let floor_distance = (FLOOR_HEIGHT - position.y) / exit_ray.y;
      let floor_point = position + exit_ray * floor_distance;
      outside = mix(shade_floor(floor_point, exit_ray), outside, smoothstep(2.5, 6.0, length(floor_point.xz)));
    }
    radiance += outside * (1.0 - reflection) * throughput;
    throughput *= reflection;
    ray = reflect(ray, inward_normal);
    if (throughput < 0.05) { break; }
  }
  radiance += studio_radiance(ray) * throughput;
  let tint = absorption_color();
  let absorption = exp(-(vec3f(1.0) - tint) * internal_distance * 1.1 * step(0.01, length(tint)));
  return radiance * absorption;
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

  let surface_steps = i32(mix(80.0, 160.0, params.quality));
  let sculpture_hit = march_surface(camera_position, ray, 1.0, 12.0, surface_steps);
  let floor_hit = select(-1.0, (FLOOR_HEIGHT - camera_position.y) / ray.y, ray.y < 0.0);
  var color: vec3f;

  if (sculpture_hit > 0.0 && (floor_hit < 0.0 || sculpture_hit < floor_hit)) {
    let point = camera_position + ray * sculpture_hit;
    let normal = sculpture_normal(point);
    let reflection_weight = fresnel_schlick(-dot(ray, normal));
    let reflected = studio_radiance(reflect(ray, normal));
    let spread = 0.008 * params.dispersion;
    var refracted: vec3f;
    if (spread > 0.001) {
      refracted = vec3f(
        trace_glass(camera_position, ray, sculpture_hit, GLASS_IOR - spread).r,
        trace_glass(camera_position, ray, sculpture_hit, GLASS_IOR).g,
        trace_glass(camera_position, ray, sculpture_hit, GLASS_IOR + spread).b
      );
    } else {
      refracted = trace_glass(camera_position, ray, sculpture_hit, GLASS_IOR);
    }
    color = mix(refracted, reflected, reflection_weight);
    let key_half = normalize(normalize(params.key.xyz) - ray);
    let rim_half = normalize(normalize(params.rim.xyz) - ray);
    color += params.key_color.rgb * pow(clamp(dot(normal, key_half), 0.0, 1.0), 400.0) * params.key.w * 0.4;
    color += params.rim_color.rgb * pow(clamp(dot(normal, rim_half), 0.0, 1.0), 300.0) * params.rim.w * 0.25;
  } else if (floor_hit > 0.0) {
    let floor_point = camera_position + ray * floor_hit;
    let reflected_ray = reflect(ray, vec3f(0.0, 1.0, 0.0));
    let reflection_hit = march_surface(floor_point + vec3f(0.0, 0.002, 0.0), reflected_ray, 1.0, 8.0, 70);
    var floor_color = shade_floor(floor_point, ray);
    if (reflection_hit > 0.0) {
      let reflection_point = floor_point + reflected_ray * reflection_hit;
      let reflection_normal = sculpture_normal(reflection_point);
      let reflection_weight = fresnel_schlick(-dot(reflected_ray, reflection_normal));
      let ghost = mix(
        studio_radiance(refract(reflected_ray, reflection_normal, 1.0 / GLASS_IOR)) * 0.6,
        studio_radiance(reflect(reflected_ray, reflection_normal)),
        reflection_weight
      );
      floor_color = mix(floor_color, ghost, clamp(fresnel_schlick(-ray.y) * 1.5, 0.0, 0.85));
    }
    color = mix(floor_color, studio_radiance(ray), smoothstep(3.0, 8.0, length(floor_point.xz)));
  } else {
    color = studio_radiance(ray);
  }
  return vec4f(color, 1.0);
}
`;

const BLOOM_EXTRACT_WGSL = `
struct Params { texel: vec2f, threshold: f32, padding: f32, };
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var source: texture_2d<f32>;
@group(0) @binding(2) var linear_sampler: sampler;
@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let t = params.texel;
  let a = textureSampleLevel(source, linear_sampler, uv + vec2f(-t.x, -t.y), 0.0).rgb;
  let b = textureSampleLevel(source, linear_sampler, uv + vec2f(t.x, -t.y), 0.0).rgb;
  let c = textureSampleLevel(source, linear_sampler, uv + vec2f(-t.x, t.y), 0.0).rgb;
  let d = textureSampleLevel(source, linear_sampler, uv + vec2f(t.x, t.y), 0.0).rgb;
  let color = (a + b + c + d) * 0.25;
  let luminance = dot(color, vec3f(0.299, 0.587, 0.114));
  let contribution = max(luminance - params.threshold, 0.0) / max(luminance, 0.0001);
  return vec4f(color * contribution, 1.0);
}
`;

const BLOOM_BLUR_WGSL = `
struct Params { direction: vec2f, padding: vec2f, };
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var source: texture_2d<f32>;
@group(0) @binding(2) var linear_sampler: sampler;
@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let weights = array<f32, 5>(0.227027, 0.1945946, 0.1216216, 0.054054, 0.016216);
  var color = textureSampleLevel(source, linear_sampler, uv, 0.0).rgb * weights[0];
  for (var i = 1; i < 5; i += 1) {
    let offset = params.direction * f32(i) * 1.5;
    color += textureSampleLevel(source, linear_sampler, uv + offset, 0.0).rgb * weights[i];
    color += textureSampleLevel(source, linear_sampler, uv - offset, 0.0).rgb * weights[i];
  }
  return vec4f(color, 1.0);
}
`;

const PRESENT_WGSL = `
struct Params { bloom_strength: f32, time: f32, padding: vec2f, };
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var scene_texture: texture_2d<f32>;
@group(0) @binding(2) var bloom_texture: texture_2d<f32>;
@group(0) @binding(3) var linear_sampler: sampler;
fn aces(color: vec3f) -> vec3f { return (color * (2.51 * color + 0.03)) / (color * (2.43 * color + 0.59) + 0.14); }
@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let scene = textureSampleLevel(scene_texture, linear_sampler, uv, 0.0).rgb;
  let bloom = textureSampleLevel(bloom_texture, linear_sampler, uv, 0.0).rgb;
  var color = aces((scene + bloom * params.bloom_strength) * 1.05);
  return vec4f(pow(clamp(color, vec3f(0.0), vec3f(1.0)), vec3f(1.0 / 1.05)), 1.0);
}
`;

// ---------------------------------------------------------------------------
// Renderer de glass sculpture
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
    // Fallback silencioso: Three.js original sigue corriendo
    return { supported: false, dispose: () => {} };
  }

  const linearSampler = sampler(gpu, {
    minFilter: 'linear',
    magFilter: 'linear',
    addressModeU: 'clamp-to-edge',
    addressModeV: 'clamp-to-edge',
  });

  const HDR_FORMAT = 'rgba16float';
  const BLOOM_STRENGTH = 0.45;

  // Targets
  let size = [output.size[0], output.size[1]];
  const bloomSize = [Math.max(1, Math.floor(size[0] / 4)), Math.max(1, Math.floor(size[1] / 4))];

  const hdr = target(gpu, { size, format: HDR_FORMAT, label: 'glass-hdr' });
  const bloomA = target(gpu, { size: bloomSize, format: HDR_FORMAT, label: 'glass-bloom-a' });
  const bloomB = target(gpu, { size: bloomSize, format: HDR_FORMAT, label: 'glass-bloom-b' });

  // Efectos (shaders preparados con prepareShader)
  const sculpture = await createEffect(gpu, SCULPTURE_WGSL, hdr);
  const extract = await createEffect(gpu, BLOOM_EXTRACT_WGSL, bloomA);
  const blurH = await createEffect(gpu, BLOOM_BLUR_WGSL, bloomB);
  const blurV = await createEffect(gpu, BLOOM_BLUR_WGSL, bloomA);
  const present = await createEffect(gpu, PRESENT_WGSL, output.format);

  // Camera state (órbital simple)
  let yaw = 0.9;
  let pitch = 0.28;
  let radius = 3.6;
  let targetYaw = yaw, targetPitch = pitch, targetRadius = radius;

  container.addEventListener('pointermove', (e) => {
    const rect = canvas.getBoundingClientRect();
    const x = (e.clientX - rect.left) / Math.max(1, rect.width);
    const y = (e.clientY - rect.top) / Math.max(1, rect.height);
    targetYaw = (x - 0.5) * 2.0;
    targetPitch = 0.2 + (1 - y) * 0.8;
  }, { passive: true });
  container.addEventListener('wheel', (e) => {
    if (!container.matches(':hover')) return;
    e.preventDefault();
    targetRadius *= Math.exp(e.deltaY * 0.001);
    targetRadius = Math.min(Math.max(targetRadius, 1.6), 6.5);
  }, { passive: false });

  // Controles de material (tint: 0=clear, 1=rose, 2=cobalt, 3=emerald)
  let tint = 0;
  let dispersion = 1;
  let spin = 0.002;

  const timeStart = performance.now();

  const { start, stop } = startFrameLoop(gpu, (frame) => {
    const now = (performance.now() - timeStart) / 1000;

    // Ease cámara
    yaw += (targetYaw - yaw) * 0.1;
    pitch += (targetPitch - pitch) * 0.1;
    radius += (targetRadius - radius) * 0.1;
    if (spin) yaw += spin;

    // Light rig (studio) - fondo blanco para la landing
    const keyDir = [Math.sin(yaw + 0.9) * Math.cos(0.5), Math.sin(0.5), Math.cos(yaw + 0.9) * Math.cos(0.5)];
    const rimDir = [Math.sin(yaw + 0.9 + Math.PI * 0.85) * Math.cos(0.35), Math.sin(0.35), Math.cos(yaw + 0.9 + Math.PI * 0.85) * Math.cos(0.35)];
    const keyColor = [1, 0.92, 0.82];
    const rimColor = [0.65, 0.8, 1];
    const bgTop = [1, 1, 1];      // blanco puro
    const bgBottom = [1, 1, 1];  // blanco puro

    // Params escultura
    sculpture.set({
      params: {
        resolution: size,
        shape: 0,          // 0=ribbon+ring, 1=gyroid, 2=droplets
        tint: tint,
        time: now,
        quality: 1.0,
        yaw: yaw,
        pitch: pitch,
        radius: radius,
        dispersion: dispersion,
        strip_angle: now * 0.1,
        floor_luminance: 1.4,
        padding: 0,
        key: [...keyDir, 6],
        key_color: [...keyColor, 0],
        rim: [...rimDir, 5],
        rim_color: [...rimColor, 0],
        background_top: [...bgTop, 0],
        background_bottom: [...bgBottom, 0],
      },
    });

    present.set({ params: { bloom_strength: BLOOM_STRENGTH, time: now, padding: [0, 0] } });

    // Bloom bindings (re-bindear cada frame para targets dinámicos)
    extract.set({
      params: { texel: [1/size[0], 1/size[1]], threshold: 1.0, padding: 0 },
      source: hdr,
      linear_sampler: linearSampler,
    });
    blurH.set({
      params: { direction: [1/bloomSize[0], 0], padding: [0, 0] },
      source: bloomA,
      linear_sampler: linearSampler,
    });
    blurV.set({
      params: { direction: [0, 1/bloomSize[1]], padding: [0, 0] },
      source: bloomB,
      linear_sampler: linearSampler,
    });
    present.set({
      params: { bloom_strength: BLOOM_STRENGTH, time: now, padding: [0, 0] },
      scene_texture: hdr,
      bloom_texture: bloomA,
      linear_sampler: linearSampler,
    });

    // Render passes
    frame.pass(hdr, sculpture);
    frame.pass(bloomA, extract);
    frame.pass(bloomB, blurH);
    frame.pass(bloomA, blurV);
    frame.pass(output, present);
  });

  const resize = () => {
    const w = container.clientWidth || window.innerWidth;
    const h = container.clientHeight || window.innerHeight;
    if (w === 0 || h === 0) return;
    // Solo redimensionar si el tamaño cambió significativamente (evitar flicker en scroll)
    if (Math.abs(w - size[0]) > 5 || Math.abs(h - size[1]) > 5) {
      output.resize([w, h]);
      size = [w, h];
      const b = [Math.max(1, Math.floor(w / 4)), Math.max(1, Math.floor(h / 4))];
      bloomSize[0] = b[0]; bloomSize[1] = b[1];
      hdr.resize([w, h]);
      bloomA.resize(b);
      bloomB.resize(b);
    }
  };
  window.addEventListener('resize', resize);

  return {
    supported: true,
    dispose: () => {
      stop();
      dispose();
      try { hdr.destroy(); } catch (_) {}
      try { bloomA.destroy(); } catch (_) {}
      try { bloomB.destroy(); } catch (_) {}
      canvas.remove();
    },
    resize,
    setTint: (v) => { tint = v; },
    setSpin: (v) => { spin = v ? 0.002 : 0; },
    setDispersion: (v) => { dispersion = v ? 1 : 0; },
  };
}
