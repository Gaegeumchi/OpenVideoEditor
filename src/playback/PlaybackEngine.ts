import { useEditorStore, trackTopVideoAt, activeClipsAt } from '../store/editorStore';
import { elementPool } from '../media/elementPool';
import { clipEnd, type Clip, type MediaItem } from '../types';
import type { Renderer } from '../renderer/Renderer';
import type { AudioEngine } from '../audio/AudioEngine';

const DRIFT_THRESHOLD = 0.08; // seconds (80ms)
const SEEK_COOLDOWN_MS = 250; // min gap between drift-correction seeks per element

export class PlaybackEngine {
  private renderer: Renderer | null = null;
  private audio: AudioEngine | null = null;
  private rafId = 0;
  private lastTs = 0;
  private running = false;
  private activeMedia = new Set<string>();
  private lastSeekAt = new Map<string, number>(); // mediaId -> performance.now() of last issued seek

  // Issue a seek only if the element is not already seeking and the per-element
  // cooldown has elapsed. Prevents a "seek storm" where drift correction fires
  // a new seek every rAF tick before the previous one completes.
  private trySeek(
    el: HTMLVideoElement,
    mediaId: string,
    time: number,
    cooldownMs = SEEK_COOLDOWN_MS,
  ): boolean {
    if (el.seeking) return false;
    const now = performance.now();
    const last = this.lastSeekAt.get(mediaId) ?? -Infinity;
    if (now - last < cooldownMs) return false;
    try {
      el.currentTime = time;
      this.lastSeekAt.set(mediaId, now);
      return true;
    } catch {
      return false;
    }
  }

  setRenderer(r: Renderer | null) {
    this.renderer = r;
  }
  setAudioEngine(a: AudioEngine | null) {
    this.audio = a;
  }

  start() {
    if (this.running) return;

    // Pressing play while parked at the end of the timeline should replay from
    // the top rather than sit there doing nothing.
    const store = useEditorStore.getState();
    const lastContent = Math.max(0, ...store.clips.map((c) => clipEnd(c)));
    if (lastContent > 0 && store.playhead >= lastContent - 1e-3) store.setPlayhead(0);

    this.running = true;
    this.lastTs = performance.now();
    this.audio?.resume();
    const loop = (ts: number) => {
      if (!this.running) return;
      const dt = (ts - this.lastTs) / 1000;
      this.lastTs = ts;
      this.tick(dt, true);
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  stop() {
    this.running = false;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    this.pauseAll();
  }

  // Advance/refresh a single frame. When advance is true (playing), the playhead moves.
  //
  // Clock architecture: while a video clip is active at the playhead, its media
  // element is the MASTER CLOCK — the playhead is derived from el.currentTime,
  // never the other way around. Decoder spin-up after play()/seek therefore
  // pauses timeline time instead of creating drift (which previously triggered
  // an endless re-seek chase where the video never actually played). In regions
  // with no video (audio-only, gaps) the AUDIO clock takes over, and only when
  // there is neither does the wall clock (dt) advance the playhead.
  //
  // Audio itself is not driven from elements at all: the AudioEngine schedules
  // decoded buffers and is slaved to whatever this clock reports.
  private tick(dt: number, advance: boolean) {
    const store = useEditorStore.getState();
    const { clips, tracks, mediaItems } = store;
    let playhead = store.playhead;
    const mediaById = new Map(mediaItems.map((m) => [m.id, m]));

    // Whether transport is rolling comes from the STORE, not from `advance`.
    // refresh() ticks with advance=false purely to redraw at the current
    // playhead; if it also drove elements as "not playing" it would pause them
    // mid-playback (any toolbar action, shortcut or panel resize calls refresh()).
    const playing = store.playing;

    // The media element acting as master clock this tick (if any). Elements
    // matching this id are exempt from drift correction — they ARE the clock.
    let masterMediaId: string | null = null;
    // True while the master element is seeking / spinning up: the playhead is
    // frozen, so audio must hold with it instead of running ahead.
    let clockHeld = false;

    if (advance) {
      const masterClip = trackTopVideoAt(clips, tracks, playhead);
      const masterMedia = masterClip ? mediaById.get(masterClip.mediaId) : undefined;

      if (masterClip && masterMedia && masterMedia.kind === 'video') {
        // --- Master mode: derive the playhead from the element. ---
        masterMediaId = masterMedia.id;
        const el = elementPool.get(masterMedia).el;
        const expected = masterClip.inPoint + (playhead - masterClip.start);

        if (el.ended) {
          // Source ran out before outPoint — advance past the clip so the
          // gap/next-clip logic takes over next tick.
          playhead = clipEnd(masterClip);
        } else if (el.paused) {
          // Resume / just entered this clip: position once, start playback,
          // and HOLD the playhead until the element actually plays.
          clockHeld = true;
          if (!el.seeking && Math.abs(el.currentTime - expected) > 0.02) {
            this.trySeek(el, masterMedia.id, expected);
          }
          void el.play().catch(() => {});
        } else if (el.seeking || el.readyState < 3) {
          // Decoder spin-up or seek in flight: hold the playhead.
          clockHeld = true;
        } else {
          // Element is playing: it is the clock.
          playhead = Math.min(
            Math.max(masterClip.start + (el.currentTime - masterClip.inPoint), masterClip.start),
            clipEnd(masterClip),
          );
        }
      } else {
        // --- No video at the playhead: audio-only region, gap or image. ---
        // Prefer the AudioContext clock, which is what the audible buffers are
        // actually running on; fall back to the wall clock in silence.
        const projected = this.audio?.projectedPlayhead() ?? null;
        playhead = projected !== null ? projected : playhead + dt;
      }

      const end = store.timelineDuration();
      const lastContent = Math.max(0, ...clips.map((c) => clipEnd(c)));
      if (playhead >= lastContent && lastContent > 0) {
        playhead = lastContent;
        store.setPlaying(false);
        this.running = false;
        cancelAnimationFrame(this.rafId);
        this.pauseAll();
      } else if (playhead > end) {
        playhead = end;
      }
      store.setPlayhead(playhead);
    }

    const nowActive = new Set<string>();

    if (this.audio) {
      this.audio.applyTrackMix(tracks);
      // Audio rolls only while the picture clock is actually moving.
      this.audio.sync(this.running && playing && !clockHeld, playhead, clips, tracks, mediaById);
    }

    // Resolve the active clip per video track; drive its element.
    for (const track of tracks) {
      if (track.kind !== 'video') continue;
      const clip = activeClipsAt(clips, track.id, playhead);
      if (!clip) continue;
      const media = mediaById.get(clip.mediaId);
      if (!media || media.kind !== 'video') continue;
      nowActive.add(media.id);
      // The master element is driven above in the clock step.
      if (!(advance && media.id === masterMediaId)) {
        this.driveElement(clip, media, playhead, playing, clockHeld);
      }
    }

    // Pause elements no longer active.
    for (const mediaId of this.activeMedia) {
      if (!nowActive.has(mediaId)) {
        const entry = elementPool.all().find((e) => e.media.id === mediaId);
        if (entry) {
          try {
            entry.el.pause();
          } catch {
            /* ignore */
          }
        }
      }
    }
    this.activeMedia = nowActive;

    // Render the topmost video clip.
    this.renderTopVideo(clips, tracks, mediaById, playhead);
  }

  private driveElement(
    clip: Clip,
    media: MediaItem,
    playhead: number,
    playing: boolean,
    clockHeld: boolean,
  ) {
    if (media.kind !== 'video') return;
    const el = elementPool.get(media).el;
    const expected = clip.inPoint + (playhead - clip.start);

    if (playing) {
      if (el.paused) {
        if (!el.seeking && Math.abs(el.currentTime - expected) > 0.02) {
          this.trySeek(el, media.id, expected);
        }
        void el.play().catch(() => {});
      } else if (
        // While the master video holds the playhead, timeline time is frozen but
        // this element keeps running, so `expected` goes stale and drift grows by
        // construction. Correcting against it would seek the element backwards
        // every cooldown — a seek storm that replays the same fraction of a second.
        !clockHeld &&
        !el.seeking &&
        Math.abs(el.currentTime - expected) > DRIFT_THRESHOLD
      ) {
        this.trySeek(el, media.id, expected);
      }
    } else {
      if (!el.paused) el.pause();
      // Paused scrubbing: the el.seeking guard alone prevents overlapping seeks;
      // skip the cooldown so scrubbing stays responsive.
      if (!el.seeking && Math.abs(el.currentTime - expected) > 0.02) {
        this.trySeek(el, media.id, expected, 0);
      }
    }
  }

  private renderTopVideo(
    clips: Clip[],
    tracks: ReturnType<typeof useEditorStore.getState>['tracks'],
    mediaById: Map<string, MediaItem>,
    playhead: number,
  ) {
    if (!this.renderer) return;
    const clip = trackTopVideoAt(clips, tracks, playhead);
    if (!clip) {
      this.renderer.drawFrame(null, 0, 0);
      return;
    }
    const media = mediaById.get(clip.mediaId);
    if (!media) {
      this.renderer.drawFrame(null, 0, 0);
      return;
    }
    if (media.kind === 'image') {
      const img = imageCache.get(media.id, media.url);
      if (img && img.complete) this.renderer.drawFrame(img, media.width ?? img.naturalWidth, media.height ?? img.naturalHeight);
      else this.renderer.drawFrame(null, 0, 0);
      return;
    }
    if (media.kind !== 'video') {
      this.renderer.drawFrame(null, 0, 0);
      return;
    }
    const el = elementPool.get(media).el;
    if (el.readyState >= 2) {
      this.renderer.drawFrame(el, el.videoWidth || media.width || 1280, el.videoHeight || media.height || 720);
    } else if (el.seeking) {
      // A seek is in flight on the active video — keep showing the last rendered
      // frame instead of flashing to black.
      return;
    } else {
      this.renderer.drawFrame(null, 0, 0);
    }
  }

  // Force a render at the current playhead (used when paused & scrubbing).
  refresh() {
    const store = useEditorStore.getState();
    if (store.playing) {
      // The rAF loop owns the media elements while rolling. Driving them from
      // here would pause and re-seek them mid-playback; just redraw.
      const mediaById = new Map(store.mediaItems.map((m) => [m.id, m]));
      this.renderTopVideo(store.clips, store.tracks, mediaById, store.playhead);
      return;
    }
    this.tick(0, false);
  }

  private pauseAll() {
    for (const entry of elementPool.all()) {
      try {
        entry.el.pause();
      } catch {
        /* ignore */
      }
    }
    this.audio?.sync(false, 0, [], [], new Map());
  }
}

class ImageCache {
  private map = new Map<string, HTMLImageElement>();
  get(id: string, url: string): HTMLImageElement {
    let img = this.map.get(id);
    if (!img) {
      img = new Image();
      img.src = url;
      this.map.set(id, img);
    }
    return img;
  }
}
const imageCache = new ImageCache();

export const playbackEngine = new PlaybackEngine();
