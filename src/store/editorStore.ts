import { create } from 'zustand';
import type { Clip, MediaItem, Track, TrackKind } from '../types';
import { clipDuration, clipEnd } from '../types';
import { dropDecoded } from '../audio/audioDecode';
import { elementPool } from '../media/elementPool';
import { history, clone, type TimelineSnapshot } from './history';
import { getClipboard, setClipboard } from './clipboard';
import { uid, clamp } from '../utils/time';

export interface EditorState {
  // data
  mediaItems: MediaItem[];
  tracks: Track[];
  clips: Clip[];

  // selection & view
  selectedClipIds: string[];
  playhead: number; // seconds
  zoom: number; // multiplier over base pps
  basePps: number; // base pixels per second at zoom 1
  scrollX: number; // pixels
  fps: number;

  // playback / engine
  playing: boolean;
  rendererBackend: string;

  // toasts
  toasts: Array<{ id: string; message: string; kind: 'info' | 'error' }>;

  // --- media ---
  addMediaItem: (item: MediaItem) => void;
  removeMediaItem: (id: string) => void;

  // --- tracks ---
  addTrack: (kind: TrackKind) => Track;
  removeTrack: (id: string) => void;
  setTrackProp: (id: string, patch: Partial<Track>) => void;

  // --- clips ---
  addClipFromMedia: (mediaId: string, trackId: string, start: number) => void;
  updateClipTransient: (id: string, patch: Partial<Clip>) => void; // no history (during drag)
  commitTransient: (label: string, before: TimelineSnapshot) => void;
  snapshot: () => TimelineSnapshot;
  applySnapshot: (s: TimelineSnapshot) => void;

  // --- selection ---
  setSelection: (ids: string[]) => void;
  toggleSelection: (id: string, additive: boolean) => void;

  // --- editing ops (history-wrapped) ---
  splitAtPlayhead: () => void;
  deleteSelected: () => void;
  copySelected: () => void;
  paste: () => void;
  undo: () => void;
  redo: () => void;

  // --- view ---
  setPlayhead: (t: number) => void;
  setZoom: (z: number) => void;
  setScrollX: (x: number) => void;
  setPlaying: (p: boolean) => void;
  setRendererBackend: (b: string) => void;

  // --- misc ---
  timelineDuration: () => number;
  pushToast: (message: string, kind?: 'info' | 'error') => void;
  dismissToast: (id: string) => void;
}

function makeTrack(kind: TrackKind, order: number): Track {
  return {
    id: uid('track'),
    kind,
    name: `${kind === 'video' ? 'Video' : 'Audio'} ${order + 1}`,
    muted: false,
    solo: false,
    volume: 1,
    locked: false,
    order,
  };
}

const initialTracks: Track[] = [
  { ...makeTrack('video', 0) },
  { ...makeTrack('video', 1), name: 'Video 2' },
  { ...makeTrack('audio', 2), name: 'Audio 1' },
  { ...makeTrack('audio', 3), name: 'Audio 2' },
];

export const useEditorStore = create<EditorState>((set, get) => ({
  mediaItems: [],
  tracks: initialTracks,
  clips: [],
  selectedClipIds: [],
  playhead: 0,
  zoom: 1,
  basePps: 60,
  scrollX: 0,
  fps: 30,
  playing: false,
  rendererBackend: 'detecting…',
  toasts: [],

  addMediaItem: (item) => set((s) => ({ mediaItems: [...s.mediaItems, item] })),
  removeMediaItem: (id) => {
    dropDecoded(id); // decoded PCM for this file is large; don't leak it
    elementPool.release(id);
    set((s) => ({
      mediaItems: s.mediaItems.filter((m) => m.id !== id),
      clips: s.clips.filter((c) => c.mediaId !== id),
    }));
  },

  addTrack: (kind) => {
    const order = get().tracks.length;
    const t = makeTrack(kind, order);
    set((s) => ({ tracks: [...s.tracks, t] }));
    return t;
  },
  removeTrack: (id) =>
    set((s) => ({
      tracks: s.tracks.filter((t) => t.id !== id),
      clips: s.clips.filter((c) => c.trackId !== id),
    })),
  setTrackProp: (id, patch) =>
    set((s) => ({
      tracks: s.tracks.map((t) => (t.id === id ? { ...t, ...patch } : t)),
    })),

  addClipFromMedia: (mediaId, trackId, start) => {
    const state = get();
    const media = state.mediaItems.find((m) => m.id === mediaId);
    const track = state.tracks.find((t) => t.id === trackId);
    if (!media || !track) return;

    const before = state.snapshot();
    const newClips: Clip[] = [];

    const primaryKind: TrackKind = media.kind === 'audio' ? 'audio' : 'video';
    if (track.kind !== primaryKind && !(track.kind === 'audio' && media.hasAudio)) {
      // dropping a video onto an audio track: only allowed if it has audio -> audio clip
      if (!(primaryKind === 'video' && track.kind === 'audio' && media.hasAudio)) {
        state.pushToast(`Cannot place ${media.kind} on ${track.kind} track`, 'error');
        return;
      }
    }

    const dur = media.duration || 5;
    const startClamped = Math.max(0, start);

    const newTracks: Track[] = [];

    if (track.kind === 'video' && primaryKind === 'video') {
      const videoClip: Clip = {
        id: uid('clip'),
        trackId,
        mediaId,
        start: startClamped,
        inPoint: 0,
        outPoint: dur,
      };
      newClips.push(videoClip);

      // One linked audio clip per EMBEDDED audio stream. A file can carry
      // several (original / dub / commentary); each lands on its own audio track
      // so it can be soloed, muted and faded independently. Extra audio tracks
      // are created when the timeline does not have enough.
      const existingAudio = state.tracks
        .filter((t) => t.kind === 'audio')
        .sort((a, b) => a.order - b.order);
      let order = state.tracks.length;

      media.audioTracks.forEach((info, i) => {
        let audioTrack = existingAudio[i] as Track | undefined;
        if (!audioTrack) {
          audioTrack = makeTrack('audio', order++);
          audioTrack.name = `Audio ${existingAudio.length + newTracks.length + 1}`;
          newTracks.push(audioTrack);
        }
        const audioClip: Clip = {
          id: uid('clip'),
          trackId: audioTrack.id,
          mediaId,
          start: startClamped,
          inPoint: 0,
          outPoint: dur,
          audioTrackId: info.id,
          // Only the first stream is "the" linked counterpart for move/trim
          // linking; the rest are independent clips the user can delete freely.
          linkedClipId: i === 0 ? videoClip.id : undefined,
        };
        if (i === 0) videoClip.linkedClipId = audioClip.id;
        newClips.push(audioClip);
      });
    } else {
      // Audio clip placed directly on an audio track (an mp3, or a video's audio
      // dragged onto an audio track). Defaults to the file's first audio stream.
      const info = media.audioTracks[0];
      if (!info) {
        state.pushToast(`${media.name} has no audio to place`, 'error');
        return;
      }
      newClips.push({
        id: uid('clip'),
        trackId,
        mediaId,
        start: startClamped,
        inPoint: 0,
        outPoint: dur,
        audioTrackId: info.id,
      });
    }

    set((s) => ({
      tracks: newTracks.length ? [...s.tracks, ...newTracks] : s.tracks,
      clips: [...s.clips, ...newClips],
      selectedClipIds: [newClips[0].id],
    }));
    get().commitTransient(`Add ${media.name}`, before);
  },

  updateClipTransient: (id, patch) =>
    set((s) => ({
      clips: s.clips.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    })),

  snapshot: () => {
    const s = get();
    return clone({ tracks: s.tracks, clips: s.clips, selectedClipIds: s.selectedClipIds });
  },

  applySnapshot: (snap) =>
    set(() => ({
      tracks: clone(snap.tracks),
      clips: clone(snap.clips),
      selectedClipIds: clone(snap.selectedClipIds),
    })),

  commitTransient: (label, before) => {
    const after = get().snapshot();
    history.push({ label, before, after });
  },

  setSelection: (ids) => set(() => ({ selectedClipIds: ids })),
  toggleSelection: (id, additive) =>
    set((s) => {
      if (!additive) return { selectedClipIds: [id] };
      return s.selectedClipIds.includes(id)
        ? { selectedClipIds: s.selectedClipIds.filter((x) => x !== id) }
        : { selectedClipIds: [...s.selectedClipIds, id] };
    }),

  splitAtPlayhead: () => {
    const state = get();
    const t = state.playhead;
    const targets = state.clips.filter(
      (c) =>
        (state.selectedClipIds.length === 0 || state.selectedClipIds.includes(c.id)) &&
        t > c.start + 0.0001 &&
        t < clipEnd(c) - 0.0001,
    );
    if (targets.length === 0) return;
    const before = state.snapshot();
    const newClips: Clip[] = [...state.clips];
    const newSelection: string[] = [];
    for (const clip of targets) {
      const idx = newClips.findIndex((c) => c.id === clip.id);
      if (idx < 0) continue;
      const offset = t - clip.start; // seconds into clip
      const splitSource = clip.inPoint + offset;
      const left: Clip = { ...clip, outPoint: splitSource };
      const right: Clip = {
        ...clip,
        id: uid('clip'),
        start: t,
        inPoint: splitSource,
        linkedClipId: undefined,
      };
      newClips.splice(idx, 1, left, right);
      newSelection.push(left.id, right.id);
    }
    set(() => ({ clips: newClips, selectedClipIds: newSelection }));
    state.commitTransient('Split', before);
  },

  deleteSelected: () => {
    const state = get();
    if (state.selectedClipIds.length === 0) return;
    const before = state.snapshot();
    const ids = new Set(state.selectedClipIds);
    set((s) => ({
      clips: s.clips.filter((c) => !ids.has(c.id)),
      selectedClipIds: [],
    }));
    state.commitTransient('Delete', before);
  },

  copySelected: () => {
    const state = get();
    const sel = state.clips.filter((c) => state.selectedClipIds.includes(c.id));
    if (sel.length === 0) return;
    const earliest = Math.min(...sel.map((c) => c.start));
    setClipboard({
      earliestStart: earliest,
      clips: sel.map((c) => ({
        mediaId: c.mediaId,
        trackId: c.trackId,
        start: c.start,
        inPoint: c.inPoint,
        outPoint: c.outPoint,
      })),
    });
    state.pushToast(`Copied ${sel.length} clip(s)`);
  },

  paste: () => {
    const state = get();
    const payload = getClipboard();
    if (!payload) return;
    const before = state.snapshot();
    const anchor = state.playhead;
    const added: Clip[] = payload.clips.map((c) => ({
      id: uid('clip'),
      trackId: c.trackId,
      mediaId: c.mediaId,
      start: anchor + (c.start - payload.earliestStart),
      inPoint: c.inPoint,
      outPoint: c.outPoint,
    }));
    // ensure target tracks still exist; else fall back to first track of matching kind
    const validTracks = new Set(state.tracks.map((t) => t.id));
    for (const clip of added) {
      if (!validTracks.has(clip.trackId)) {
        const fallback = state.tracks[0];
        if (fallback) clip.trackId = fallback.id;
      }
    }
    set((s) => ({ clips: [...s.clips, ...added], selectedClipIds: added.map((c) => c.id) }));
    state.commitTransient('Paste', before);
  },

  undo: () => {
    const snap = history.undo();
    if (snap) get().applySnapshot(snap);
  },
  redo: () => {
    const snap = history.redo();
    if (snap) get().applySnapshot(snap);
  },

  setPlayhead: (t) => set(() => ({ playhead: Math.max(0, t) })),
  setZoom: (z) => set(() => ({ zoom: clamp(z, 0.1, 20) })),
  setScrollX: (x) => set(() => ({ scrollX: Math.max(0, x) })),
  setPlaying: (p) => set(() => ({ playing: p })),
  setRendererBackend: (b) => set(() => ({ rendererBackend: b })),

  timelineDuration: () => {
    const s = get();
    let max = 0;
    for (const c of s.clips) max = Math.max(max, clipEnd(c));
    return Math.max(max, 10);
  },

  pushToast: (message, kind = 'info') => {
    const id = uid('toast');
    set((s) => ({ toasts: [...s.toasts, { id, message, kind }] }));
    setTimeout(() => get().dismissToast(id), 4000);
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

// Dev-only handle so the store can be driven from the console / e2e probes.
if (import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>).__editorStore = useEditorStore;
}

export function trackTopVideoAt(clips: Clip[], tracks: Track[], time: number): Clip | null {
  const videoTracks = tracks
    .filter((t) => t.kind === 'video')
    .sort((a, b) => a.order - b.order);
  for (const track of videoTracks) {
    const clip = clips.find(
      (c) => c.trackId === track.id && time >= c.start && time < clipEnd(c),
    );
    if (clip) return clip;
  }
  return null;
}

export function activeClipsAt(clips: Clip[], trackId: string, time: number): Clip | null {
  return (
    clips.find((c) => c.trackId === trackId && time >= c.start && time < clipEnd(c)) ?? null
  );
}

export { clipDuration };
