/**
 * vgpu-integration.js — Punto de entrada de las capas WebGPU/vgpu.
 * Tres capas:
 * 1. glass-sculpture  →  intro stage (escultura de vidrio, fondo blanco)
 * 2. chrome-text      →  título Hero "Juan Felipe Malaver O."
 * 3. physical-ui      →  tabla periódica con UI moldeada
 *
 * Todas se desactivan con prefers-reduced-motion o si WebGPU no está disponible.
 * Fallback silencioso: si vgpu falla, Three.js y CSS originales siguen funcionando.
 */

import { initGlass } from './vgpu-glass.js';
import { initChrome } from './vgpu-chrome-text.js';
import { initPhysicalUI } from './vgpu-physical-ui.js';
import { prefersReducedMotion } from './vgpu-core.js';

let instances = [];

export async function initVGpuLayers() {
  if (prefersReducedMotion()) {
    console.log('[vgpu] prefers-reduced-motion: capas vgpu desactivadas.');
    return;
  }

  // Verificar que WebGPU esté disponible antes de desactivar Three.js
  if (!navigator.gpu || !navigator.gpu.requestAdapter) {
    console.log('[vgpu] WebGPU no disponible: usando Three.js + CSS originales.');
    return;
  }

  // -----------------------------------------------------------------------
  // 1. Intro stage: escultura de vidrio (glass-sculpture)
  // -----------------------------------------------------------------------
  const introContainer = document.getElementById('intro-three-container');
  if (introContainer) {
    const threeCanvas = introContainer.querySelector('canvas');
    if (threeCanvas) threeCanvas.style.display = 'none';

    try {
      const glass = await initGlass(introContainer);
      if (glass.supported) {
        instances.push(glass);
        window.__vgpuGlassActive = true;
        console.log('[vgpu] glass-sculpture: activo (fondo blanco, bajo lag)');
      } else {
        window.__vgpuGlassActive = false;
        console.log('[vgpu] glass-sculpture: no soportado, usando Three.js');
        if (threeCanvas) threeCanvas.style.display = '';
      }
    } catch (err) {
      window.__vgpuGlassActive = false;
      console.error('[vgpu] glass-sculpture error:', err);
      if (threeCanvas) threeCanvas.style.display = '';
    }
  }

  // -----------------------------------------------------------------------
  // 2. Hero: título en cromo líquido (chrome-logo)
  //    Solo sobre el nombre inicial, sobre la figura de cristal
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

    // Título transparente para que se vea el chrome detrás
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
  // 3. Tabla periódica: UI física (physical-ui)
  //    Versión sin storage_buffer_readonly, compatible con vgpu runtime
  // -----------------------------------------------------------------------
  const periodicTable = document.getElementById('periodic-table');
  if (periodicTable) {
    const physicalCanvas = document.createElement('canvas');
    physicalCanvas.id = 'periodic-physical-canvas';
    physicalCanvas.style.position = 'absolute';
    physicalCanvas.style.inset = '0';
    physicalCanvas.style.width = '100%';
    physicalCanvas.style.height = '100%';
    physicalCanvas.style.display = 'block';
    physicalCanvas.style.zIndex = '0';
    physicalCanvas.style.pointerEvents = 'none';
    physicalCanvas.style.touchAction = 'none';

    periodicTable.style.position = 'relative';
    periodicTable.prepend(physicalCanvas);

    // Hacer las celdas ligeramente transparentes para que se vea la luz debajo
    const cells = periodicTable.querySelectorAll('.pt-cell');
    cells.forEach(c => {
      c.style.background = 'linear-gradient(155deg, rgba(255,255,255,0.9) 0%, rgba(248,250,252,0.9) 100%)';
    });

    try {
      const physical = await initPhysicalUI('#periodic-table', '#periodic-physical-canvas');
      if (physical.supported) instances.push(physical);
      console.log('[vgpu] physical-ui:', physical.supported ? 'activo' : 'fallback CSS');
    } catch (err) {
      console.error('[vgpu] physical-ui error:', err);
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

// Ejecutar automáticamente al importar el módulo
void initVGpuLayers();

/**
 * Limpieza completa.
 */
export function disposeVGpuLayers() {
  instances.forEach(inst => inst.dispose?.());
  instances = [];
}
