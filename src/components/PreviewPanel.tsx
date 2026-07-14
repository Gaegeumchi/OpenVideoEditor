import { useEffect, useRef } from 'react';
import { useEditorStore } from '../store/editorStore';
import { createRenderer } from '../renderer/createRenderer';
import { playbackEngine } from '../playback/PlaybackEngine';
import type { Renderer } from '../renderer/Renderer';

export function PreviewPanel() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<Renderer | null>(null);
  const setRendererBackend = useEditorStore((s) => s.setRendererBackend);
  const backend = useEditorStore((s) => s.rendererBackend);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    let disposed = false;

    const sizeToWrap = () => {
      const r = rendererRef.current;
      if (!r || !wrap) return;
      const rect = wrap.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      r.resize(rect.width * dpr, rect.height * dpr);
      canvas.style.width = rect.width + 'px';
      canvas.style.height = rect.height + 'px';
      playbackEngine.refresh();
    };

    (async () => {
      try {
        const { renderer, backend } = await createRenderer(canvas);
        if (disposed) {
          renderer.dispose();
          return;
        }
        rendererRef.current = renderer;
        playbackEngine.setRenderer(renderer);
        setRendererBackend(backend === 'webgpu' ? 'WebGPU' : 'WebGL2');
        sizeToWrap();
        playbackEngine.refresh();
      } catch (e) {
        setRendererBackend('unsupported');
        console.error('Renderer init failed', e);
      }
    })();

    const ro = new ResizeObserver(sizeToWrap);
    ro.observe(wrap);

    return () => {
      disposed = true;
      ro.disconnect();
      playbackEngine.setRenderer(null);
      rendererRef.current?.dispose();
      rendererRef.current = null;
    };
  }, [setRendererBackend]);

  return (
    <div className="preview-panel">
      <div className="preview-canvas-wrap" ref={wrapRef}>
        <canvas ref={canvasRef} />
      </div>
      <div className="preview-status">
        Renderer: <span className="badge-backend">{backend}</span>
      </div>
    </div>
  );
}
