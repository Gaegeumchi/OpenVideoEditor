import type { Clip } from '../types';

// Copied clip payloads. We store the relative offset from the earliest clip so
// paste can re-anchor the whole group at the playhead.
export interface ClipboardPayload {
  clips: Array<Omit<Clip, 'id' | 'trackId' | 'linkedClipId'> & { trackId: string }>;
  earliestStart: number;
}

let payload: ClipboardPayload | null = null;

export function setClipboard(p: ClipboardPayload | null) {
  payload = p;
}

export function getClipboard(): ClipboardPayload | null {
  return payload;
}
