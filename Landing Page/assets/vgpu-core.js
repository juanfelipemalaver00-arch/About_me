/**
 * vgpu-core.js — Núcleo compartido WebGPU/vgpu para la landing page.
 * Detecta soporte de WebGPU, inicializa vgpu y expone un loop de render
 * con fallback silencioso si el navegador no lo soporta.
 * Stack: HTML/CSS/JS puro (sin React, sin bundler, sin TypeScript).
 */

import { init, surface, frameLoop, clock, effect, sampler, storage, target } from 'https://esm.sh/vgpu';
import { prepareShader } from 'https://esm.sh/@vgpu/wgsl/prepare';

/**
 * Intenta inicializar WebGPU + vgpu en un canvas.
 * Devuelve { ready: Promise, gpu, output, dispose, supported: boolean }
 */
export async function createVGpuCanvas(canvas, { dpr = [1, 2], onReady } = {}) {
  const result = {
    supported: false,
    gpu: null,
    output: null,
    dispose: () => {},
    ready: Promise.resolve(),
  };

  // Detectar WebGPU
  if (!navigator.gpu || !navigator.gpu.requestAdapter) {
    console.warn('[vgpu-core] WebGPU no soportado en este navegador.');
    return result;
  }

  try {
    const gpu = await init();
    result.supported = true;
    result.gpu = gpu;
    result.output = surface(gpu, canvas, { dpr });

    if (onReady) onReady(gpu, result.output);

    result.ready = Promise.resolve({ gpu, output: result.output });

    result.dispose = () => {
      try { gpu.dispose(); } catch (_) {}
    };

    return result;
  } catch (err) {
    console.warn('[vgpu-core] No se pudo inicializar WebGPU:', err);
    return result;
  }
}

/**
 * Crea un "efecto" (pipeline de render) reutilizable a partir de WGSL.
 * Prepara el shader con prepareShader() (requerido por vgpu 0.6.0+).
 * Captura y loguea errores de compilación específicos.
 */
export async function createEffect(gpu, wgslCode, targetOrFormat, bindings = {}) {
  const shaderSource = prepareShader(wgslCode, 'runtime.wgsl');
  const fx = effect(gpu, shaderSource, { label: 'vgpu-effect' });

  // Normalizar target para compile(): acepta Target, string (formato), o TargetSignature
  let targetSig;
  if (targetOrFormat) {
    if (typeof targetOrFormat === 'string') {
      targetSig = { colors: [targetOrFormat] };
    } else if (typeof targetOrFormat === 'object' && 'format' in targetOrFormat) {
      // Es un objeto Target de vgpu
      targetSig = { colors: [targetOrFormat.format] };
    } else {
      targetSig = targetOrFormat;
    }
    try {
      await fx.compile(targetSig);
    } catch (compileErr) {
      console.error('[vgpu-core] Shader compilation failed:', compileErr);
      console.error('[vgpu-core] WGSL source preview:', wgslCode.substring(0, 200) + '...');
      throw compileErr;
    }
  }

  if (bindings) {
    fx.set(bindings);
  }
  return fx;
}

/**
 * Loop de animación simple: llama a `render(frame)` cada frame.
 */
export function startFrameLoop(gpu, renderCb) {
  let handle = null;
  const start = () => {
    handle = frameLoop(gpu, renderCb);
  };
  const stop = () => {
    if (handle) { handle.stop(); handle = null; }
  };
  start();
  return { start, stop };
}

/**
 * Utilidad: crear texture uniforme para parámetros (params block).
 */
export function createUniforms(gpu, initialValues) {
  // vgpu maneja uniforms vía .set({ params: {...} }) en cada efecto.
  // Esta función es un placeholder para coherencia.
  return initialValues;
}

/**
 * Detecta si prefers-reduced-motion está activo.
 */
export function prefersReducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Polyfill de requestAnimationFrame con throttling opcional para batería.
 */
export function throttleFrame(cb, maxFps = 60) {
  let last = 0;
  const interval = 1000 / maxFps;
  return (time) => {
    if (time - last >= interval) {
      last = time;
      cb(time);
    }
    requestAnimationFrame(throttleFrame(cb, maxFps));
  };
}
