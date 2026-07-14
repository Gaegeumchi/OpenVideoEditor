import { useEditorStore } from '../store/editorStore';
import type { Clip, Track } from '../types';
import { clipDuration, clipEnd } from '../types';
import type { TimelineSnapshot } from '../store/history';
import { HEADER_WIDTH, RULER_HEIGHT, TRACK_GAP, TRACK_HEIGHT, TRIM_HANDLE_PX, laneTop } from './layout';
import { pixelToTime } from '../utils/time';
import { snapTime } from './snapping';

type Mode = 'idle' | 'move' | 'trim-left' | 'trim-right' | 'scrub' | 'select';

interface GestureState {
  mode: Mode;
  clipId?: string;
  grabOffsetTime?: number; // time from clip.start to pointer
  before?: TimelineSnapshot;
  origClip?: Clip;
  origLinked?: Clip;
  moved?: boolean;
}

export interface HitInfo {
  clip: Clip | null;
  region: 'body' | 'trim-left' | 'trim-right' | null;
  laneIndex: number;
}

export class InteractionController {
  private gesture: GestureState = { mode: 'idle' };
  public snapGuide: number | null = null;

  private pps(): number {
    const s = useEditorStore.getState();
    return s.basePps * s.zoom;
  }

  private xToTime(x: number): number {
    const s = useEditorStore.getState();
    return Math.max(0, pixelToTime(x - HEADER_WIDTH, this.pps(), s.scrollX));
  }

  private yToLane(y: number): number {
    if (y < RULER_HEIGHT) return -1;
    return Math.floor((y - RULER_HEIGHT) / (TRACK_HEIGHT + TRACK_GAP));
  }

  hitTest(x: number, y: number): HitInfo {
    const s = useEditorStore.getState();
    const laneIndex = this.yToLane(y);
    const tracks = [...s.tracks].sort((a, b) => a.order - b.order);
    if (laneIndex < 0 || laneIndex >= tracks.length) {
      return { clip: null, region: null, laneIndex };
    }
    const track = tracks[laneIndex];
    const t = this.xToTime(x);
    const pps = this.pps();
    for (const clip of s.clips) {
      if (clip.trackId !== track.id) continue;
      if (t >= clip.start && t <= clipEnd(clip)) {
        const leftPx = (t - clip.start) * pps;
        const rightPx = (clipEnd(clip) - t) * pps;
        let region: HitInfo['region'] = 'body';
        if (leftPx <= TRIM_HANDLE_PX) region = 'trim-left';
        else if (rightPx <= TRIM_HANDLE_PX) region = 'trim-right';
        return { clip, region, laneIndex };
      }
    }
    return { clip: null, region: null, laneIndex };
  }

  cursorFor(x: number, y: number): string {
    if (y < RULER_HEIGHT && x > HEADER_WIDTH) return 'pointer';
    const hit = this.hitTest(x, y);
    if (!hit.clip) return 'default';
    if (hit.region === 'trim-left' || hit.region === 'trim-right') return 'ew-resize';
    return 'grab';
  }

  pointerDown(x: number, y: number, additive: boolean) {
    const store = useEditorStore.getState();

    // Ruler → scrub
    if (y < RULER_HEIGHT && x > HEADER_WIDTH) {
      this.gesture = { mode: 'scrub' };
      store.setPlayhead(this.xToTime(x));
      return;
    }
    if (x < HEADER_WIDTH) return;

    const hit = this.hitTest(x, y);
    if (!hit.clip) {
      store.setSelection([]);
      this.gesture = { mode: 'idle' };
      return;
    }

    const clip = hit.clip;
    if (!store.selectedClipIds.includes(clip.id)) {
      store.toggleSelection(clip.id, additive);
    }

    const linked = clip.linkedClipId
      ? store.clips.find((c) => c.id === clip.linkedClipId)
      : undefined;
    const before = store.snapshot();

    if (hit.region === 'trim-left') {
      this.gesture = { mode: 'trim-left', clipId: clip.id, before, origClip: { ...clip }, origLinked: linked ? { ...linked } : undefined };
    } else if (hit.region === 'trim-right') {
      this.gesture = { mode: 'trim-right', clipId: clip.id, before, origClip: { ...clip }, origLinked: linked ? { ...linked } : undefined };
    } else {
      this.gesture = {
        mode: 'move',
        clipId: clip.id,
        grabOffsetTime: this.xToTime(x) - clip.start,
        before,
        origClip: { ...clip },
        origLinked: linked ? { ...linked } : undefined,
        moved: false,
      };
    }
  }

  pointerMove(x: number, y: number) {
    const g = this.gesture;
    if (g.mode === 'idle') return;
    const store = useEditorStore.getState();

    if (g.mode === 'scrub') {
      store.setPlayhead(this.xToTime(x));
      return;
    }

    const clip = g.origClip;
    if (!clip) return;
    const media = store.mediaItems.find((m) => m.id === clip.mediaId);
    const maxSource = media?.duration ?? Infinity;
    const excl = new Set<string>([clip.id]);
    if (g.origLinked) excl.add(g.origLinked.id);

    if (g.mode === 'move') {
      g.moved = true;
      const rawStart = Math.max(0, this.xToTime(x) - (g.grabOffsetTime ?? 0));
      const dur = clipDuration(clip);
      // snap both start and end
      const snapStart = snapTime(rawStart, store.clips, store.playhead, excl, this.pps());
      const snapEnd = snapTime(rawStart + dur, store.clips, store.playhead, excl, this.pps());
      let start = rawStart;
      this.snapGuide = null;
      if (snapStart.snapped && (!snapEnd.snapped || Math.abs(snapStart.time - rawStart) <= Math.abs(snapEnd.time - (rawStart + dur)))) {
        start = snapStart.time;
        this.snapGuide = snapStart.guideTime;
      } else if (snapEnd.snapped) {
        start = snapEnd.time - dur;
        this.snapGuide = snapEnd.guideTime;
      }
      start = Math.max(0, start);

      // allow moving to another track of the same kind
      const laneIndex = this.yToLane(y);
      const tracks = [...store.tracks].sort((a, b) => a.order - b.order);
      const origTrack = tracks.find((t) => t.id === clip.trackId);
      let newTrackId = clip.trackId;
      if (laneIndex >= 0 && laneIndex < tracks.length) {
        const target = tracks[laneIndex];
        if (origTrack && target.kind === origTrack.kind) newTrackId = target.id;
      }

      store.updateClipTransient(clip.id, { start, trackId: newTrackId });
      if (g.origLinked) {
        const delta = start - clip.start;
        store.updateClipTransient(g.origLinked.id, { start: Math.max(0, g.origLinked.start + delta) });
      }
      return;
    }

    if (g.mode === 'trim-left') {
      const rawStart = this.xToTime(x);
      const snap = snapTime(rawStart, store.clips, store.playhead, excl, this.pps());
      this.snapGuide = snap.snapped ? snap.guideTime : null;
      let start = snap.time;
      // clamp: cannot exceed (end - min duration) and inPoint >= 0
      const minDur = 1 / (store.fps || 30);
      const end = clipEnd(clip);
      start = Math.min(start, end - minDur);
      const deltaStart = start - clip.start;
      let newIn = clip.inPoint + deltaStart;
      if (newIn < 0) {
        start -= newIn; // pull start back so inPoint hits 0
        newIn = 0;
      }
      start = Math.max(0, start);
      store.updateClipTransient(clip.id, { start, inPoint: newIn });
      if (g.origLinked) store.updateClipTransient(g.origLinked.id, { start, inPoint: newIn });
      return;
    }

    if (g.mode === 'trim-right') {
      const rawEnd = this.xToTime(x);
      const snap = snapTime(rawEnd, store.clips, store.playhead, excl, this.pps());
      this.snapGuide = snap.snapped ? snap.guideTime : null;
      let end = snap.time;
      const minDur = 1 / (store.fps || 30);
      end = Math.max(end, clip.start + minDur);
      let newOut = clip.inPoint + (end - clip.start);
      if (newOut > maxSource) newOut = maxSource;
      store.updateClipTransient(clip.id, { outPoint: newOut });
      if (g.origLinked) store.updateClipTransient(g.origLinked.id, { outPoint: newOut });
      return;
    }
  }

  pointerUp() {
    const g = this.gesture;
    const store = useEditorStore.getState();
    this.snapGuide = null;
    if (g.before && (g.mode === 'move' || g.mode === 'trim-left' || g.mode === 'trim-right')) {
      const label = g.mode === 'move' ? 'Move clip' : 'Trim clip';
      store.commitTransient(label, g.before);
    }
    this.gesture = { mode: 'idle' };
  }

  isDragging(): boolean {
    return this.gesture.mode !== 'idle';
  }
}

export function trackAtLane(tracks: Track[], laneIndex: number): Track | null {
  const sorted = [...tracks].sort((a, b) => a.order - b.order);
  return sorted[laneIndex] ?? null;
}

export { laneTop };
