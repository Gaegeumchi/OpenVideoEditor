import type { Renderer } from './Renderer';
import { WebGPURenderer } from './WebGPURenderer';
import { WebGL2Renderer } from './WebGL2Renderer';

export interface RendererResult {
  renderer: Renderer;
  backend: 'webgpu' | 'webgl2';
}

// Allow forcing a backend via ?renderer=webgl2 for testing the fallback path.
function forcedBackend(): 'webgpu' | 'webgl2' | null {
  try {
    const p = new URLSearchParams(window.location.search).get('renderer');
    if (p === 'webgl2' || p === 'webgpu') return p;
  } catch {
    /* ignore */
  }
  return null;
}

export async function createRenderer(canvas: HTMLCanvasElement): Promise<RendererResult> {
  const forced = forcedBackend();

  if (forced !== 'webgl2' && navigator.gpu) {
    try {
      const r = new WebGPURenderer();
      await r.init(canvas);
      return { renderer: r, backend: 'webgpu' };
    } catch (e) {
      console.warn('WebGPU init failed, falling back to WebGL2', e);
    }
  }

  const gl = new WebGL2Renderer();
  await gl.init(canvas);
  return { renderer: gl, backend: 'webgl2' };
}
