/**
 * vgpu-integration.js — Punto de entrada de las capas WebGPU/vgpu.
 *
 * Fondo blanco limpio en el intro stage (sin escultura de vidrio).
 * Solo se intenta cargar el título Hero en cromo si WebGPU está disponible.
 * Fallback silencioso: si algo falla, CSS y Three.js originales siguen funcionando.
 */

import { initChrome } from './vgpu-chrome-text.js';
import { prefersReducedMotion } from './vgpu-core.js';

let instances = [];

export async function initVGpuLayers() {
  if (prefersReducedMotion()) {
    console.log('[vgpu] prefers-reduced-motion: capas vgpu desactivadas.');
    return;
  }

  if (!navigator.gpu || !navigator.gpu.requestAdapter) {
    console.log('[vgpu] WebGPU no disponible: usando CSS + Three.js originales.');
    return;
  }

  // -----------------------------------------------------------------------
  // Hero: título en cromo líquido (sobre fondo blanco)
  // -----------------------------------------------------------------------
  const heroName = document.getElementById('hero-name-id');
  if (heroName) {
    const chromeCanvas = document.createElement('canvas');
    chromeCanvas.id = 'hero-chrome-canvas';
    chromeCanvas.style.position = 'absolute';
    chromeCanvas.style.inset = '0';
    chromeCanvas.style.width = '100%';
    chromeCanvas.style.height = '100%';
    chromeCanvas.style.display = 'block';
    chromeCanvas.style.zIndex = '0';
    chromeCanvas.style.pointerEvents = 'none';
    chromeCanvas.style.touchAction = 'none';

    heroName.style.position = 'relative';
    heroName.style.zIndex = '2';
    heroName.parentElement?.appendChild(chromeCanvas);

    heroName.style.webkitTextFillColor = 'transparent';
    heroName.style.backgroundClip = 'text';
    heroName.style.color = '#0F172A';

    try {
      const chrome = await initChrome(chromeCanvas, heroName.textContent || 'Juan Felipe Malaver O.');
      if (chrome.supported) instances.push(chrome);
      console.log('[vgpu] chrome-text:', chrome.supported ? 'activo' : 'fallback CSS');
    } catch (err) {
      console.error('[vgpu] chrome-text error:', err);
    }
  }

  // -----------------------------------------------------------------------
  // Resize global
  // -----------------------------------------------------------------------
  window.addEventListener('resize', () => {
    instances.forEach(inst => inst.resize?.());
  });

  console.log('[vgpu] Capas inicializadas:', instances.length, 'activas');
  return instances;
}

void initVGpuLayers();

export function disposeVGpuLayers() {
  instances.forEach(inst => inst.dispose?.());
  instances = [];
}
