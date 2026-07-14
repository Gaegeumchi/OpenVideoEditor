export interface Viewport {
  pixelsPerSecond: number; // base scale before zoom is applied by caller
  scrollX: number; // pixels scrolled from t=0
}

export function timeToPixel(time: number, pps: number, scrollX: number): number {
  return time * pps - scrollX;
}

export function pixelToTime(px: number, pps: number, scrollX: number): number {
  return (px + scrollX) / pps;
}

export function formatTime(seconds: number, fps = 30): string {
  if (!isFinite(seconds) || seconds < 0) seconds = 0;
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const f = Math.floor((seconds - total) * fps);
  const pad = (n: number, l = 2) => n.toString().padStart(l, '0');
  if (h > 0) return `${pad(h)}:${pad(m)}:${pad(s)}:${pad(f)}`;
  return `${pad(m)}:${pad(s)}:${pad(f)}`;
}

export function formatDuration(seconds: number): string {
  if (!isFinite(seconds) || seconds < 0) seconds = 0;
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

export function uid(prefix = 'id'): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
}
