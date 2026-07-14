export const RULER_HEIGHT = 28;
export const TRACK_HEIGHT = 64;
export const TRACK_GAP = 2;
export const HEADER_WIDTH = 168;
export const TRIM_HANDLE_PX = 8;

export function laneTop(index: number): number {
  return RULER_HEIGHT + index * (TRACK_HEIGHT + TRACK_GAP);
}

export function totalLanesHeight(count: number): number {
  return RULER_HEIGHT + count * (TRACK_HEIGHT + TRACK_GAP);
}
