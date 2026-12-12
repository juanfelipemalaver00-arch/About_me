/**
 * vgpu-integration.js — Punto de entrada de las capas WebGPU/vgpu.
 * Importar desde script.js (o incluir como <script type="module"> en index.html).
 *
 * Tres capas:
 * 1. glass-sculpture  →  intro stage (reemplaza/complementa Three.js)
 * 2. chrome-text      →  título Hero "Juan Felipe Malaver O."
 * 3. physical-ui      →  tabla periódica de habilidades
 *
 * Todas se desactivan con prefers-reduced-motion y si WebGPU no está disponible.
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

  // Bandera inmediata para evitar que Three.js duplique la escultura
  window.__vgpuGlassActive = true;

  // -----------------------------------------------------------------------
  // 1. Intro stage: escultura de vidrio (glass-sculpture)
  // -----------------------------------------------------------------------
  const introContainer = document.getElementById('intro-three-container');
  if (introContainer) {
    // Ocultar suavemente el canvas Three.js original si existe; vgpu lo reemplaza.
    const threeCanvas = introContainer.querySelector('canvas');
    if (threeCanvas) threeCanvas.style.display = 'none';

    const glass = await initGlass(introContainer);
    if (glass.supported) {
      instances.push(glass);
      window.__vgpuGlassActive = true;
      console.log('[vgpu] glass-sculpture: activo');
    } else {
      window.__vgpuGlassActive = false;
      console.log('[vgpu] glass-sculpture: fallback Three.js');
    }
  }

  // -----------------------------------------------------------------------
  // 2. Hero: título en cromo líquido (chrome-logo)
  // -----------------------------------------------------------------------
  const heroName = document.getElementById('hero-name-id');
  if (heroName) {
    // Crear canvas detrás del título
    const chromeCanvas = document.createElement('canvas');
    chromeCanvas.id = 'hero-chrome-canvas';
    chromeCanvas.style.position = 'absolute';
    chromeCanvas.style.inset = '0';
    chromeCanvas.style.width = '100%';
    chromeCanvas.style.height = '100%';
    chromeCanvas.style.display = 'block';
    chromeCanvas.style.zIndex = '-1';
    chromeCanvas.style.pointerEvents = 'none';
    chromeCanvas.style.touchAction = 'none';

    heroName.style.position = 'relative';
    heroName.style.zIndex = '1';
    heroName.parentElement?.appendChild(chromeCanvas);

    // Hacer el título transparente para que se vea el chrome detrás
    heroName.style.webkitTextFillColor = 'transparent';
    heroName.style.backgroundClip = 'text';
    // Fallback: color de texto plano si vgpu falla
    heroName.style.color = '#0F172A';

    const chrome = await initChrome(chromeCanvas, heroName.textContent || 'Juan Felipe Malaver O.');
    if (chrome.supported) instances.push(chrome);
    console.log('[vgpu] chrome-text:', chrome.supported ? 'activo' : 'fallback CSS');
  }

  // -----------------------------------------------------------------------
  // 3. Tabla periódica: UI física (physical-ui) — DESACTIVADO temporalmente
  //    (shader storage_buffer_readonly no soportado en runtime vgpu)
  // -----------------------------------------------------------------------
  /*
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
      c.style.background = 'linear-gradient(155deg, rgba(255,255,255,0.85) 0%, rgba(248,250,252,0.85) 100%)';
    });

    const physical = await initPhysicalUI('#periodic-table', '#periodic-physical-canvas');
    if (physical.supported) instances.push(physical);
    console.log('[vgpu] physical-ui:', physical.supported ? 'activo' : 'fallback CSS');
  }
  */

  // -----------------------------------------------------------------------
  // Resize global
  // -----------------------------------------------------------------------
  window.addEventListener('resize', () => {
    instances.forEach(inst => inst.resize?.());
  });

  return instances;
}

// Ejecutar automáticamente al importar el módulo
void initVGpuLayers();

/**
 * Limpieza completa (por si se navega fuera de la página).
 */
export function disposeVGpuLayers() {
  instances.forEach(inst => inst.dispose?.());
  instances = [];
}
