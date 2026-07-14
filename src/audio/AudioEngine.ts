import type { Clip, MediaItem, Track } from '../types';
import { clipEnd } from '../types';
import { CHUNK_SEC, getChunk, requestChunk } from './audioDecode';

// Web Audio graph: one AudioBufferSourceNode per scheduled audio chunk →
// per-source gain (click-free edges) → per-track gain (mute/solo/volume) →
// master → output.
//
// Audio is NOT taken from the media elements. Every audio clip plays decoded PCM
// scheduled on the AudioContext clock, which means:
//   - a video's 2nd/3rd embedded audio stream is playable (elements only ever
//     expose the default one),
//   - sample-accurate start times: no drift correction, no seek storms, and
//     pause/resume is just stop-and-reschedule — there is no element state that
//     can get stuck silent.
//
// PCM is decoded in CHUNK_SEC windows on demand and scheduled a little ahead of
// the playhead, so memory stays bounded no matter how long the footage is.
//
// The video element remains the master *clock* (its currentTime drives the
// playhead). Audio is slaved to it: when the video clock stalls or jumps,
// PlaybackEngine says so and we rebuild the schedule from the new playhead.
const LOOKAHEAD = 2.0; // seconds of timeline scheduled ahead of the playhead
const RESYNC_THRESHOLD = 0.12; // A/V divergence that forces a rebuild
const SCHEDULE_LEAD = 0.03; // lead-in so a start() is never in the past
const GAIN_RAMP = 0.015; // fader/mute ramp — a step change in gain clicks
const EDGE_FADE = 0.008; // fade at clip edges and on stop, same reason

interface ActiveSource {
  key: string; // clipId:chunkIndex
  node: AudioBufferSourceNode;
  gain: GainNode;
}

export class AudioEngine {
  private ctx: AudioContext;
  private master: GainNode;
  private trackGains = new Map<string, GainNode>();

  private sources: ActiveSource[] = [];
  private scheduledKeys = new Set<string>();
  private scheduled = false;
  // Maps AudioContext time <-> timeline time for everything currently scheduled.
  private refCtxTime = 0;
  private refPlayhead = 0;
  private signature = ''; // clip layout the current schedule was built from

  constructor() {
    this.ctx = new AudioContext();
    this.master = this.ctx.createGain();
    this.master.gain.value = 1;
    this.master.connect(this.ctx.destination);
  }

  get context() {
    return this.ctx;
  }

  resume() {
    // 'interrupted' is a Safari/iOS state that also needs an explicit resume.
    if (this.ctx.state !== 'running') void this.ctx.resume();
  }

  private ensureTrackGain(trackId: string): GainNode {
    let g = this.trackGains.get(trackId);
    if (!g) {
      g = this.ctx.createGain();
      g.connect(this.master);
      this.trackGains.set(trackId, g);
    }
    return g;
  }

  // Recompute effective gains honoring mute/solo/volume. Applied live: moving a
  // fader mid-playback takes effect without touching the schedule.
  applyTrackMix(tracks: Track[]) {
    const anySolo = tracks.some((t) => t.solo);
    const now = this.ctx.currentTime;
    for (const t of tracks) {
      const g = this.ensureTrackGain(t.id);
      let value = t.volume;
      if (t.muted) value = 0;
      if (anySolo && !t.solo) value = 0;
      if (g.gain.value === value) continue;
      // Ramp instead of jumping: a step in gain is a discontinuity in the
      // waveform, audible as a click on every mute/solo/fader move.
      g.gain.cancelScheduledValues(now);
      g.gain.setValueAtTime(g.gain.value, now);
      g.gain.linearRampToValueAtTime(value, now + GAIN_RAMP);
    }
  }

  /** Where the audio schedule believes the playhead is, right now. */
  projectedPlayhead(): number | null {
    if (!this.scheduled) return null;
    return this.refPlayhead + (this.ctx.currentTime - this.refCtxTime);
  }

  /**
   * Called every tick by PlaybackEngine.
   *
   * `rolling` is false when transport is paused AND while the master video clock
   * is held (decoder spin-up / seek in flight) — audio stops with the picture
   * rather than running ahead of a frozen playhead.
   */
  sync(
    rolling: boolean,
    playhead: number,
    clips: Clip[],
    tracks: Track[],
    mediaById: Map<string, MediaItem>,
  ) {
    if (!rolling) {
      this.stopSources();
      return;
    }
    this.resume();

    const audible = audioClips(clips, tracks);
    const sig = signatureOf(audible);
    const projected = this.projectedPlayhead();

    const needsRebuild =
      !this.scheduled ||
      sig !== this.signature || // the timeline was edited under us
      projected === null ||
      Math.abs(projected - playhead) > RESYNC_THRESHOLD; // the picture clock jumped or stalled

    if (needsRebuild) {
      this.stopSources();
      this.refCtxTime = this.ctx.currentTime + SCHEDULE_LEAD;
      this.refPlayhead = playhead;
      this.scheduled = true;
      this.signature = sig;
    }

    this.fill(playhead, audible, mediaById);
  }

  /** Schedule every chunk that falls inside [playhead, playhead + LOOKAHEAD). */
  private fill(playhead: number, audible: Clip[], mediaById: Map<string, MediaItem>) {
    const horizon = playhead + LOOKAHEAD;

    for (const clip of audible) {
      const media = mediaById.get(clip.mediaId);
      if (!media || clip.audioTrackId === undefined) continue;

      // Timeline span of this clip still ahead of us, clipped to the window.
      const from = Math.max(clip.start, playhead);
      const to = Math.min(clipEnd(clip), horizon);
      if (to <= from) continue;

      // ...expressed in the source's own timeline.
      const srcFrom = clip.inPoint + (from - clip.start);
      const srcTo = clip.inPoint + (to - clip.start);

      const first = Math.floor(srcFrom / CHUNK_SEC);
      const last = Math.floor((srcTo - 1e-9) / CHUNK_SEC);

      for (let i = first; i <= last; i++) {
        const key = `${clip.id}:${i}`;
        if (this.scheduledKeys.has(key)) continue;

        const buf = getChunk(media.id, clip.audioTrackId, i);
        if (!buf) {
          // Not decoded yet. Kick it off; a later tick schedules it once it lands
          // (it stays inside the lookahead window until then).
          requestChunk(media, clip.audioTrackId, i).catch((e) => {
            console.warn('Audio decode failed', media.name, e);
          });
          continue;
        }
        this.scheduleChunk(clip, i, buf, key);
      }
    }
  }

  private scheduleChunk(clip: Clip, index: number, buf: AudioBuffer, key: string) {
    const chunkFrom = index * CHUNK_SEC;

    // Source-time span this chunk contributes to this clip.
    let srcFrom = Math.max(chunkFrom, clip.inPoint);
    const srcTo = Math.min(chunkFrom + CHUNK_SEC, clip.outPoint, chunkFrom + buf.duration);
    if (srcTo <= srcFrom) return;

    // Map to timeline time, then to context time.
    const now = this.ctx.currentTime;
    let when = this.refCtxTime + (clip.start + (srcFrom - clip.inPoint) - this.refPlayhead);

    // A chunk whose decode landed late starts part-way in rather than in the past.
    if (when < now) {
      srcFrom += now - when;
      when = now;
      if (srcFrom >= srcTo) {
        this.scheduledKeys.add(key); // it is behind us; don't retry it
        return;
      }
    }

    const playDur = srcTo - srcFrom;
    const node = this.ctx.createBufferSource();
    node.buffer = buf;
    const gain = this.ctx.createGain();
    node.connect(gain).connect(this.ensureTrackGain(clip.trackId));

    // Fade only at real seams — a cut edge, or a mid-waveform entry after a
    // resume/seek. Chunk-to-chunk boundaries inside a clip are sample-contiguous
    // and must stay at full gain, or every CHUNK_SEC would dip.
    const atClipStart = Math.abs(srcFrom - clip.inPoint) < 1e-6;
    const atClipEnd = Math.abs(srcTo - clip.outPoint) < 1e-6;
    const midEntry = when <= now + SCHEDULE_LEAD + 1e-6 && !atClipStart;
    const fade = Math.min(EDGE_FADE, playDur / 2);

    if (atClipStart || midEntry) {
      gain.gain.setValueAtTime(0, when);
      gain.gain.linearRampToValueAtTime(1, when + fade);
    } else {
      gain.gain.setValueAtTime(1, when);
    }
    if (atClipEnd) {
      gain.gain.setValueAtTime(1, when + playDur - fade);
      gain.gain.linearRampToValueAtTime(0, when + playDur);
    }

    try {
      node.start(when, srcFrom - chunkFrom, playDur);
    } catch {
      return;
    }

    const entry: ActiveSource = { key, node, gain };
    node.onended = () => {
      this.sources = this.sources.filter((s) => s !== entry);
      node.disconnect();
      gain.disconnect();
    };
    this.sources.push(entry);
    this.scheduledKeys.add(key);
  }

  // Stop everything with a short fade so pausing (and rescheduling) does not click.
  private stopSources() {
    this.scheduled = false;
    this.scheduledKeys.clear();
    if (this.sources.length === 0) return;

    const now = this.ctx.currentTime;
    const dying = this.sources;
    this.sources = [];

    for (const s of dying) {
      try {
        s.node.onended = null;
        s.gain.gain.cancelScheduledValues(now);
        s.gain.gain.setValueAtTime(s.gain.gain.value, now);
        s.gain.gain.linearRampToValueAtTime(0, now + EDGE_FADE);
        s.node.stop(now + EDGE_FADE);
        s.node.onended = () => {
          s.node.disconnect();
          s.gain.disconnect();
        };
      } catch {
        try {
          s.node.disconnect();
          s.gain.disconnect();
        } catch {
          /* ignore */
        }
      }
    }
  }

  setMasterVolume(v: number) {
    this.master.gain.value = v;
  }

  dispose() {
    this.stopSources();
    void this.ctx.close();
  }
}

// Sound comes only from clips on AUDIO tracks. A clip on a video track is picture
// only — import gives it a linked audio clip per embedded stream, and deleting
// that clip is how you silence the video.
export function audioClips(clips: Clip[], tracks: Track[]): Clip[] {
  const audioTrackIds = new Set(tracks.filter((t) => t.kind === 'audio').map((t) => t.id));
  return clips.filter((c) => audioTrackIds.has(c.trackId) && c.audioTrackId !== undefined);
}

function signatureOf(clips: Clip[]): string {
  return clips
    .map((c) => `${c.id}:${c.trackId}:${c.mediaId}:${c.audioTrackId}:${c.start}:${c.inPoint}:${c.outPoint}`)
    .sort()
    .join('|');
}
