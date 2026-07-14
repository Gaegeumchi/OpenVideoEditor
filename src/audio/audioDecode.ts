import type { AudioTrackInfo, MediaItem } from '../types';

// Audio never comes out of the <video>/<audio> element anymore.
//
// A media element only ever exposes its container's DEFAULT audio stream — Chrome
// does not implement HTMLMediaElement.audioTracks at all — so a file with several
// audio streams (original + dub + commentary) is unusable through it. Instead we
// demux the container ourselves and decode audio to PCM, which the AudioEngine
// schedules on the Web Audio clock.
//
// Two things make this hold up on real footage:
//   - Decoding runs in a WORKER (see decodeWorker.ts). On the main thread it is
//     starved by the render loop and a 43ms decode can take 7 seconds.
//   - PCM is decoded in CHUNK_SEC windows on demand and kept in a bounded LRU.
//     An hour of stereo 48k float PCM is ~1.4 GB per stream; nothing may hold that.

export const CHUNK_SEC = 10; // source seconds per decoded chunk
const MAX_CACHE_BYTES = 320 * 1024 * 1024;

const LANG_NAMES: Record<string, string> = {
  eng: 'English', kor: 'Korean', jpn: 'Japanese', spa: 'Spanish', fra: 'French',
  deu: 'German', zho: 'Chinese', cmn: 'Chinese', rus: 'Russian', por: 'Portuguese',
  ita: 'Italian', und: '',
};

// --- worker plumbing ---

interface WorkerReply {
  id: number;
  ok: boolean;
  error?: string;
  tracks?: Array<{
    id: number;
    index: number;
    language: string;
    name: string | null;
    codec: string | null;
    channels: number;
    sampleRate: number;
    decodable: boolean;
  }>;
  sampleRate?: number;
  length?: number;
  channels?: Float32Array[];
}

let worker: Worker | null = null;
let nextId = 1;
const waiting = new Map<number, { resolve: (r: WorkerReply) => void; reject: (e: Error) => void }>();

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('./decodeWorker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<WorkerReply>) => {
      const reply = e.data;
      const pending = waiting.get(reply.id);
      if (!pending) return;
      waiting.delete(reply.id);
      if (reply.ok) pending.resolve(reply);
      else pending.reject(new Error(reply.error ?? 'audio decode failed'));
    };
    worker.onerror = (e) => {
      for (const [, p] of waiting) p.reject(new Error(`audio worker crashed: ${e.message}`));
      waiting.clear();
    };
  }
  return worker;
}

function ask(msg: Record<string, unknown>): Promise<WorkerReply> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    getWorker().postMessage({ ...msg, id });
  });
}

// --- probing ---

/** Every audio stream in the file. [] when there is no audio (or we cannot read it). */
export async function probeAudioTracks(mediaId: string, file: File): Promise<AudioTrackInfo[]> {
  try {
    const reply = await ask({ type: 'probe', mediaId, file });
    return (reply.tracks ?? []).map((t) => {
      const langName = LANG_NAMES[t.language] ?? t.language;
      const suffix = t.name ?? (langName || (t.language !== 'und' ? t.language : ''));
      return {
        id: t.id,
        index: t.index,
        label: `Audio ${t.index + 1}${suffix ? ` (${suffix})` : ''}`,
        language: t.language,
        codec: t.codec,
        channels: t.channels,
        sampleRate: t.sampleRate,
        decodable: t.decodable,
      };
    });
  } catch {
    return [];
  }
}

// --- bounded chunk cache ---

const chunks = new Map<string, AudioBuffer>(); // insertion order == LRU order
const inflight = new Map<string, Promise<AudioBuffer>>();
let cacheBytes = 0;

const ckey = (mediaId: string, trackId: number, chunk: number) => `${mediaId}:${trackId}:${chunk}`;

function bytesOf(buf: AudioBuffer) {
  return buf.length * buf.numberOfChannels * 4;
}

function admit(k: string, buf: AudioBuffer) {
  chunks.set(k, buf);
  cacheBytes += bytesOf(buf);
  // Evict oldest until under budget. Evicting a chunk that is currently playing is
  // harmless: the AudioBufferSourceNode holds its own reference to the buffer.
  for (const [oldest, b] of chunks) {
    if (cacheBytes <= MAX_CACHE_BYTES) break;
    if (oldest === k) continue;
    chunks.delete(oldest);
    cacheBytes -= bytesOf(b);
  }
}

/** A decoded chunk, if it is already in memory. Never blocks. */
export function getChunk(mediaId: string, trackId: number, chunk: number): AudioBuffer | undefined {
  const k = ckey(mediaId, trackId, chunk);
  const buf = chunks.get(k);
  if (buf) {
    chunks.delete(k); // refresh LRU position
    chunks.set(k, buf);
  }
  return buf;
}

/** Decode one window of source time: [chunk*CHUNK_SEC, (chunk+1)*CHUNK_SEC). */
export function requestChunk(
  media: MediaItem,
  trackId: number,
  chunk: number,
): Promise<AudioBuffer> {
  const k = ckey(media.id, trackId, chunk);
  const cached = getChunk(media.id, trackId, chunk);
  if (cached) return Promise.resolve(cached);

  let p = inflight.get(k);
  if (!p) {
    p = ask({
      type: 'chunk',
      mediaId: media.id,
      file: media.file,
      trackId,
      chunk,
      chunkSec: CHUNK_SEC,
    }).then((reply) => {
      const channels = reply.channels!;
      const buf = new AudioBuffer({
        numberOfChannels: channels.length,
        length: reply.length!,
        sampleRate: reply.sampleRate!,
      });
      channels.forEach((data, i) => buf.copyToChannel(data as Float32Array<ArrayBuffer>, i));
      return buf;
    });
    p.then((buf) => {
      inflight.delete(k);
      admit(k, buf);
    }).catch(() => inflight.delete(k));
    inflight.set(k, p);
  }
  return p;
}

/**
 * Warm the first chunks of every stream right after import, so hitting play does
 * not start with a silent gap while the decoder spins up.
 */
export function prefetchAudio(media: MediaItem): void {
  for (const info of media.audioTracks) {
    if (!info.decodable) continue;
    for (let i = 0; i < 2; i++) {
      requestChunk(media, info.id, i).catch(() => {
        /* surfaced when actually needed */
      });
    }
  }
}

export function dropDecoded(mediaId: string) {
  for (const [k, buf] of [...chunks]) {
    if (k.startsWith(`${mediaId}:`)) {
      chunks.delete(k);
      cacheBytes -= bytesOf(buf);
    }
  }
  if (worker) worker.postMessage({ type: 'drop', mediaId, id: nextId++ });
}
