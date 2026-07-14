import type { Clip } from '../types';
import { clipEnd } from '../types';

export interface SnapResult {
  time: number;
  snapped: boolean;
  guideTime: number | null;
}

// Snap a candidate time to nearby clip edges and the playhead.
export function snapTime(
  candidate: number,
  clips: Clip[],
  playhead: number,
  excludeIds: Set<string>,
  pixelsPerSecond: number,
  thresholdPx = 8,
): SnapResult {
  const threshold = thresholdPx / pixelsPerSecond;
  let best = candidate;
  let bestDist = threshold;
  let guide: number | null = null;

  const candidates: number[] = [0, playhead];
  for (const c of clips) {
    if (excludeIds.has(c.id)) continue;
    candidates.push(c.start, clipEnd(c));
  }

  for (const t of candidates) {
    const d = Math.abs(candidate - t);
    if (d < bestDist) {
      bestDist = d;
      best = t;
      guide = t;
    }
  }

  return { time: best, snapped: guide !== null, guideTime: guide };
}
