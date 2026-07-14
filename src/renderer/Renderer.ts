// A frame source can be a <video>, <canvas>, image, or VideoFrame.
export type FrameSource =
  | HTMLVideoElement
  | HTMLImageElement
  | HTMLCanvasElement
  | ImageBitmap;

export interface Renderer {
  readonly backend: 'webgpu' | 'webgl2';
  init(canvas: HTMLCanvasElement): Promise<void>;
  // Draw a letterboxed frame filling the canvas, preserving source aspect.
  drawFrame(source: FrameSource | null, srcW: number, srcH: number): void;
  resize(width: number, height: number): void;
  dispose(): void;
}

// Compute a letterbox destination rect (contain) for a source into a target.
export function letterbox(
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): { x: number; y: number; w: number; h: number } {
  if (srcW <= 0 || srcH <= 0) return { x: 0, y: 0, w: dstW, h: dstH };
  const srcAspect = srcW / srcH;
  const dstAspect = dstW / dstH;
  let w = dstW;
  let h = dstH;
  if (srcAspect > dstAspect) {
    w = dstW;
    h = dstW / srcAspect;
  } else {
    h = dstH;
    w = dstH * srcAspect;
  }
  return { x: (dstW - w) / 2, y: (dstH - h) / 2, w, h };
}
