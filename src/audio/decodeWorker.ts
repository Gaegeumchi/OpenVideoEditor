/// <reference lib="webworker" />
import { ALL_FORMATS, AudioSampleSink, BlobSource, Input, type InputAudioTrack } from 'mediabunny';

// Demux + decode audio OFF the main thread.
//
// This has to be a worker. On the main thread the decode competes with the rAF
// loop and the WebGL/WebGPU draw: a 10s chunk arrives as ~430 decoded samples,
// and under render load the event loop delivered roughly one per frame — 43ms of
// real work stretched to ~7 SECONDS, which starved the scheduler and left the
// timeline silent from the first chunk that had not been prefetched. In a worker
// the same decode takes ~40ms regardless of what the renderer is doing.
//
// AudioBuffer does not exist in workers, so we use AudioSampleSink (raw frames)
// and hand back transferable Float32Array channel data; the main thread wraps it
// back into an AudioBuffer.

interface Handle {
  track: InputAudioTrack;
  sampleRate: number;
  channels: number;
}

const inputs = new Map<string, Input>();
const handles = new Map<string, Promise<Handle>>();

const hkey = (mediaId: string, trackId: number) => `${mediaId}:${trackId}`;

function inputFor(mediaId: string, file: File): Input {
  let input = inputs.get(mediaId);
  if (!input) {
    input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
    inputs.set(mediaId, input);
  }
  return input;
}

function handleFor(mediaId: string, file: File, trackId: number): Promise<Handle> {
  const k = hkey(mediaId, trackId);
  let h = handles.get(k);
  if (!h) {
    h = (async () => {
      const tracks = await inputFor(mediaId, file).getAudioTracks();
      const track = tracks.find((t) => t.id === trackId) ?? tracks[0];
      if (!track) throw new Error(`no audio stream ${trackId}`);
      if (!(await track.canDecode())) {
        throw new Error(`audio codec ${await track.getCodec()} is not decodable in this browser`);
      }
      return {
        track,
        sampleRate: await track.getSampleRate(),
        channels: await track.getNumberOfChannels(),
      };
    })();
    h.catch(() => handles.delete(k));
    handles.set(k, h);
  }
  return h;
}

async function probe(mediaId: string, file: File) {
  const input = inputFor(mediaId, file);
  if (!(await input.canRead())) return [];
  const tracks = await input.getAudioTracks();
  const out = [];
  for (let i = 0; i < tracks.length; i++) {
    const t = tracks[i];
    out.push({
      id: t.id,
      index: i,
      language: await t.getLanguageCode().catch(() => 'und'),
      name: await t.getName().catch(() => null),
      codec: await t.getCodec().catch(() => null),
      channels: await t.getNumberOfChannels().catch(() => 2),
      sampleRate: await t.getSampleRate().catch(() => 48000),
      decodable: await t.canDecode().catch(() => false),
    });
  }
  return out;
}

async function decodeChunk(
  mediaId: string,
  file: File,
  trackId: number,
  chunk: number,
  chunkSec: number,
) {
  const h = await handleFor(mediaId, file, trackId);
  const from = chunk * chunkSec;
  const to = from + chunkSec;
  const length = Math.round(chunkSec * h.sampleRate);

  const channels: Float32Array[] = [];
  for (let c = 0; c < h.channels; c++) channels.push(new Float32Array(length));

  const sink = new AudioSampleSink(h.track);
  let scratch = new Float32Array(0);

  // Drain the iterator fully — never break out of it. An abandoned generator stays
  // suspended holding the demuxer's reader and the next request stalls behind it.
  for await (const sample of sink.samples(from, to)) {
    let at = Math.round((sample.timestamp - from) * h.sampleRate);
    let head = 0;
    if (at < 0) {
      // Real: AAC priming samples decode to before t=0, and samples(start) yields
      // the sample *containing* `start`. Trim the head instead of writing behind
      // the start of the chunk.
      head = -at;
      at = 0;
    }
    const avail = sample.numberOfFrames - head;
    if (at >= length || avail <= 0) {
      sample.close();
      continue;
    }
    const count = Math.min(avail, length - at);
    if (scratch.length < count) scratch = new Float32Array(count);

    for (let ch = 0; ch < h.channels; ch++) {
      sample.copyTo(scratch, {
        planeIndex: Math.min(ch, sample.numberOfChannels - 1),
        format: 'f32-planar',
        frameOffset: head,
        frameCount: count,
      });
      channels[ch].set(scratch.subarray(0, count), at);
    }
    sample.close();
  }

  return { sampleRate: h.sampleRate, length, channels };
}

self.onmessage = async (e: MessageEvent) => {
  const msg = e.data;
  try {
    if (msg.type === 'probe') {
      const tracks = await probe(msg.mediaId, msg.file);
      (self as unknown as Worker).postMessage({ id: msg.id, ok: true, tracks });
    } else if (msg.type === 'chunk') {
      const { sampleRate, length, channels } = await decodeChunk(
        msg.mediaId,
        msg.file,
        msg.trackId,
        msg.chunk,
        msg.chunkSec,
      );
      (self as unknown as Worker).postMessage(
        { id: msg.id, ok: true, sampleRate, length, channels },
        channels.map((c) => c.buffer),
      );
    } else if (msg.type === 'drop') {
      for (const k of [...handles.keys()]) {
        if (k.startsWith(`${msg.mediaId}:`)) handles.delete(k);
      }
      const input = inputs.get(msg.mediaId);
      if (input) {
        input.dispose();
        inputs.delete(msg.mediaId);
      }
    }
  } catch (err) {
    (self as unknown as Worker).postMessage({
      id: msg.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
