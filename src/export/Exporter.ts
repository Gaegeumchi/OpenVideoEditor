import { Muxer as Mp4Muxer, ArrayBufferTarget as Mp4Target } from 'mp4-muxer';
import { Muxer as WebmMuxer, ArrayBufferTarget as WebmTarget } from 'webm-muxer';
import { useEditorStore, trackTopVideoAt } from '../store/editorStore';
import { createRenderer } from '../renderer/createRenderer';
import type { Renderer } from '../renderer/Renderer';
import { audioClips } from '../audio/AudioEngine';
import { CHUNK_SEC, requestChunk } from '../audio/audioDecode';
import { clipEnd, type Clip, type MediaItem, type Track } from '../types';

export type ExportFormat = 'mp4' | 'webm';

export interface ExportOptions {
  width: number;
  height: number;
  fps: number;
  format: ExportFormat;
  videoBitrate: number;
  audioBitrate: number;
}

export interface ExportProgress {
  phase: 'preparing' | 'video' | 'audio' | 'muxing' | 'done' | 'error' | 'cancelled';
  progress: number; // 0..1
  message: string;
}

const AUDIO_SAMPLE_RATE = 48000;
const AUDIO_CHANNELS = 2;

export class Exporter {
  private cancelled = false;

  cancel() {
    this.cancelled = true;
  }

  async export(
    options: ExportOptions,
    onProgress: (p: ExportProgress) => void,
  ): Promise<Blob | null> {
    this.cancelled = false;
    const state = useEditorStore.getState();
    const clips = state.clips;
    const tracks = state.tracks;
    const media = state.mediaItems;

    const duration = Math.max(0, ...clips.map((c) => clipEnd(c)));
    if (duration <= 0) throw new Error('Timeline is empty — nothing to export.');

    onProgress({ phase: 'preparing', progress: 0, message: 'Setting up encoders…' });

    // Decide the actual format via codec support probing.
    let format = options.format;
    let videoCodec = format === 'mp4' ? 'avc1.42003e' : 'vp09.00.10.08';
    const supported = await VideoEncoder.isConfigSupported({
      codec: videoCodec,
      width: options.width,
      height: options.height,
      bitrate: options.videoBitrate,
      framerate: options.fps,
    }).catch(() => ({ supported: false }));

    if (!supported.supported && format === 'mp4') {
      format = 'webm';
      videoCodec = 'vp09.00.10.08';
    }

    // Sound comes only from clips on audio tracks — exactly like playback. (The
    // old rule also counted the video-track clip itself, so a video and its
    // linked audio clip were both mixed in and the audio came out doubled.)
    const hasAudio = audioClips(clips, tracks).length > 0;

    // Set up muxer
    let mp4Muxer: Mp4Muxer<Mp4Target> | null = null;
    let webmMuxer: WebmMuxer<WebmTarget> | null = null;

    if (format === 'mp4') {
      mp4Muxer = new Mp4Muxer({
        target: new Mp4Target(),
        video: { codec: 'avc', width: options.width, height: options.height },
        audio: hasAudio
          ? { codec: 'aac', numberOfChannels: AUDIO_CHANNELS, sampleRate: AUDIO_SAMPLE_RATE }
          : undefined,
        fastStart: 'in-memory',
      });
    } else {
      webmMuxer = new WebmMuxer({
        target: new WebmTarget(),
        video: { codec: 'V_VP9', width: options.width, height: options.height, frameRate: options.fps },
        audio: hasAudio
          ? { codec: 'A_OPUS', numberOfChannels: AUDIO_CHANNELS, sampleRate: AUDIO_SAMPLE_RATE }
          : undefined,
      });
    }

    const addVideoChunk = (chunk: EncodedVideoChunk, meta?: EncodedVideoChunkMetadata) => {
      if (mp4Muxer) mp4Muxer.addVideoChunk(chunk, meta);
      else webmMuxer!.addVideoChunk(chunk, meta);
    };
    const addAudioChunk = (chunk: EncodedAudioChunk, meta?: EncodedAudioChunkMetadata) => {
      if (mp4Muxer) mp4Muxer.addAudioChunk(chunk, meta);
      else webmMuxer!.addAudioChunk(chunk, meta);
    };

    // ---- Video encode ----
    const videoEncoder = new VideoEncoder({
      output: (chunk, meta) => addVideoChunk(chunk, meta),
      error: (e) => console.error('VideoEncoder error', e),
    });
    videoEncoder.configure({
      codec: videoCodec,
      width: options.width,
      height: options.height,
      bitrate: options.videoBitrate,
      framerate: options.fps,
    });

    // Dedicated export renderer + canvas
    const exportCanvas = document.createElement('canvas');
    exportCanvas.width = options.width;
    exportCanvas.height = options.height;
    let renderer: Renderer;
    try {
      renderer = (await createRenderer(exportCanvas)).renderer;
      renderer.resize(options.width, options.height);
    } catch (e) {
      throw new Error('Failed to init export renderer: ' + (e as Error).message);
    }

    // Export-dedicated video elements (avoid disturbing playback pool).
    const exportEls = new Map<string, HTMLVideoElement>();
    const getExportEl = (m: MediaItem): HTMLVideoElement => {
      let el = exportEls.get(m.id);
      if (!el) {
        el = document.createElement('video');
        el.src = m.url;
        el.muted = true;
        el.preload = 'auto';
        exportEls.set(m.id, el);
      }
      return el;
    };

    const totalFrames = Math.ceil(duration * options.fps);
    onProgress({ phase: 'video', progress: 0, message: 'Rendering video…' });

    for (let frame = 0; frame < totalFrames; frame++) {
      if (this.cancelled) {
        videoEncoder.close();
        onProgress({ phase: 'cancelled', progress: 0, message: 'Cancelled' });
        return null;
      }
      const t = frame / options.fps;
      const clip = trackTopVideoAt(clips, tracks, t);
      if (clip) {
        const m = media.find((mm) => mm.id === clip.mediaId);
        if (m && m.kind !== 'audio') {
          if (m.kind === 'image') {
            const img = await loadImage(m.url);
            renderer.drawFrame(img, m.width ?? img.naturalWidth, m.height ?? img.naturalHeight);
          } else {
            const el = getExportEl(m);
            const srcTime = clip.inPoint + (t - clip.start);
            await seekElement(el, srcTime);
            renderer.drawFrame(el, el.videoWidth || m.width || options.width, el.videoHeight || m.height || options.height);
          }
        } else {
          renderer.drawFrame(null, 0, 0);
        }
      } else {
        renderer.drawFrame(null, 0, 0);
      }

      const vf = new VideoFrame(exportCanvas, {
        timestamp: Math.round((frame / options.fps) * 1_000_000),
        duration: Math.round(1_000_000 / options.fps),
      });
      videoEncoder.encode(vf, { keyFrame: frame % (options.fps * 2) === 0 });
      vf.close();

      if (frame % 5 === 0) {
        onProgress({ phase: 'video', progress: (frame / totalFrames) * 0.7, message: `Rendering video… ${frame}/${totalFrames}` });
        await new Promise((r) => setTimeout(r, 0));
      }
      // avoid overfilling the encoder queue
      if (videoEncoder.encodeQueueSize > 30) {
        await encoderDrain(videoEncoder);
      }
    }
    await videoEncoder.flush();
    videoEncoder.close();
    renderer.dispose();

    // ---- Audio encode ----
    if (hasAudio) {
      onProgress({ phase: 'audio', progress: 0.72, message: 'Mixing audio…' });
      try {
        await this.encodeAudio(options, format, duration, clips, tracks, media, addAudioChunk, onProgress);
      } catch (e) {
        console.warn('Audio export failed, exporting video only', e);
      }
    }

    if (this.cancelled) {
      onProgress({ phase: 'cancelled', progress: 0, message: 'Cancelled' });
      return null;
    }

    // ---- Mux & finalize ----
    onProgress({ phase: 'muxing', progress: 0.95, message: 'Finalizing file…' });
    let buffer: ArrayBuffer;
    if (mp4Muxer) {
      mp4Muxer.finalize();
      buffer = mp4Muxer.target.buffer;
    } else {
      webmMuxer!.finalize();
      buffer = webmMuxer!.target.buffer;
    }
    const blob = new Blob([buffer], { type: format === 'mp4' ? 'video/mp4' : 'video/webm' });
    onProgress({ phase: 'done', progress: 1, message: 'Export complete' });
    return blob;
  }

  private async encodeAudio(
    options: ExportOptions,
    format: ExportFormat,
    duration: number,
    clips: Clip[],
    tracks: Track[],
    media: MediaItem[],
    addAudioChunk: (chunk: EncodedAudioChunk, meta?: EncodedAudioChunkMetadata) => void,
    onProgress: (p: ExportProgress) => void,
  ) {
    const length = Math.ceil(duration * AUDIO_SAMPLE_RATE);
    const offline = new OfflineAudioContext(AUDIO_CHANNELS, length, AUDIO_SAMPLE_RATE);
    const anySolo = tracks.some((t) => t.solo);

    // Schedule every audio clip, decoding the exact embedded stream it points at
    // (decodeAudioTrack caches, so playback and export share the same PCM).
    for (const clip of audioClips(clips, tracks)) {
      const track = tracks.find((t) => t.id === clip.trackId);
      const m = media.find((mm) => mm.id === clip.mediaId);
      if (!track || !m || clip.audioTrackId === undefined) continue;

      let effVol = track.volume;
      if (track.muted) effVol = 0;
      if (anySolo && !track.solo) effVol = 0;
      if (effVol <= 0) continue;

      const gain = offline.createGain();
      gain.gain.value = effVol;
      gain.connect(offline.destination);

      // Same chunked decode the player uses, so a long file never has to be held
      // in memory as one PCM blob (and the cache is shared with playback).
      try {
        const first = Math.floor(clip.inPoint / CHUNK_SEC);
        const last = Math.floor((clip.outPoint - 1e-9) / CHUNK_SEC);
        for (let i = first; i <= last; i++) {
          if (this.cancelled) return;
          const buf = await requestChunk(m, clip.audioTrackId, i);
          const chunkFrom = i * CHUNK_SEC;
          const srcFrom = Math.max(chunkFrom, clip.inPoint);
          const srcTo = Math.min(chunkFrom + CHUNK_SEC, clip.outPoint, chunkFrom + buf.duration);
          if (srcTo <= srcFrom) continue;

          const src = offline.createBufferSource();
          src.buffer = buf;
          src.connect(gain);
          src.start(
            clip.start + (srcFrom - clip.inPoint), // when, on the export timeline
            srcFrom - chunkFrom, // offset into the chunk
            srcTo - srcFrom, // duration
          );
        }
      } catch (e) {
        console.warn('Export: audio decode failed', m.name, e);
      }
    }

    const rendered = await offline.startRendering();

    const audioCodec = format === 'mp4' ? 'mp4a.40.2' : 'opus';
    const audioEncoder = new AudioEncoder({
      output: (chunk, meta) => addAudioChunk(chunk, meta),
      error: (e) => console.error('AudioEncoder error', e),
    });
    audioEncoder.configure({
      codec: audioCodec,
      sampleRate: AUDIO_SAMPLE_RATE,
      numberOfChannels: AUDIO_CHANNELS,
      bitrate: options.audioBitrate,
    });

    // interleave channels into one Float32Array
    const frames = rendered.length;
    const ch0 = rendered.getChannelData(0);
    const ch1 = rendered.numberOfChannels > 1 ? rendered.getChannelData(1) : ch0;
    const chunkFrames = 4096;
    for (let offset = 0; offset < frames; offset += chunkFrames) {
      if (this.cancelled) break;
      const count = Math.min(chunkFrames, frames - offset);
      const interleaved = new Float32Array(count * AUDIO_CHANNELS);
      for (let i = 0; i < count; i++) {
        interleaved[i * 2] = ch0[offset + i];
        interleaved[i * 2 + 1] = ch1[offset + i];
      }
      const data = new AudioData({
        format: 'f32',
        sampleRate: AUDIO_SAMPLE_RATE,
        numberOfFrames: count,
        numberOfChannels: AUDIO_CHANNELS,
        timestamp: Math.round((offset / AUDIO_SAMPLE_RATE) * 1_000_000),
        data: interleaved,
      });
      audioEncoder.encode(data);
      data.close();
      if (offset % (chunkFrames * 10) === 0) {
        onProgress({ phase: 'audio', progress: 0.72 + (offset / frames) * 0.2, message: 'Encoding audio…' });
        await new Promise((r) => setTimeout(r, 0));
      }
    }
    await audioEncoder.flush();
    audioEncoder.close();
  }
}

function seekElement(el: HTMLVideoElement, time: number): Promise<void> {
  return new Promise((resolve) => {
    const target = Math.max(0, time);
    if (el.readyState >= 1 && Math.abs(el.currentTime - target) < 0.001) {
      resolve();
      return;
    }
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      el.removeEventListener('seeked', done);
      resolve();
    };
    el.addEventListener('seeked', done);
    const start = () => {
      try {
        el.currentTime = target;
      } catch {
        done();
      }
    };
    if (el.readyState >= 1) start();
    else {
      el.addEventListener('loadeddata', start, { once: true });
      el.load();
    }
    setTimeout(done, 3000); // safety timeout
  });
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image load failed'));
    img.src = url;
  });
}

function encoderDrain(encoder: VideoEncoder): Promise<void> {
  return new Promise((resolve) => {
    const check = () => {
      if (encoder.encodeQueueSize <= 10) resolve();
      else setTimeout(check, 5);
    };
    check();
  });
}
