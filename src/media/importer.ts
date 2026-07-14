import type { AudioTrackInfo, MediaItem, MediaKind } from '../types';
import { probeAudioTracks } from '../audio/audioDecode';
import { uid } from '../utils/time';

const VIDEO_EXT = /\.(mp4|webm|mov|m4v|ogv|mkv)$/i;
const AUDIO_EXT = /\.(mp3|wav|m4a|aac|ogg|flac|opus)$/i;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp)$/i;

function kindFromFile(file: File): MediaKind {
  if (file.type.startsWith('video/') || VIDEO_EXT.test(file.name)) return 'video';
  if (file.type.startsWith('audio/') || AUDIO_EXT.test(file.name)) return 'audio';
  if (file.type.startsWith('image/') || IMAGE_EXT.test(file.name)) return 'image';
  return 'video';
}

// Probe duration/dimensions using a throwaway media element.
function probeMedia(
  url: string,
  kind: MediaKind,
): Promise<{ duration: number; width?: number; height?: number }> {
  return new Promise((resolve, reject) => {
    if (kind === 'image') {
      const img = new Image();
      img.onload = () => resolve({ duration: 5, width: img.naturalWidth, height: img.naturalHeight });
      img.onerror = () => reject(new Error('Failed to load image'));
      img.src = url;
      return;
    }
    const el = kind === 'audio' ? document.createElement('audio') : document.createElement('video');
    el.preload = 'metadata';
    el.src = url;
    const cleanup = () => {
      el.onloadedmetadata = null;
      el.onerror = null;
    };
    el.onloadedmetadata = () => {
      const v = el as HTMLVideoElement;
      cleanup();
      resolve({
        duration: isFinite(el.duration) ? el.duration : 0,
        width: kind === 'video' ? v.videoWidth : undefined,
        height: kind === 'video' ? v.videoHeight : undefined,
      });
    };
    el.onerror = () => {
      cleanup();
      reject(new Error('Failed to probe media metadata'));
    };
  });
}

// Every audio stream in the file, read straight from the container. This replaces
// the old guess-by-playing-it heuristic (webkitAudioDecodedByteCount), which could
// only ever answer yes/no about the DEFAULT stream and defaulted to a guess.
async function detectAudioTracks(
  mediaId: string,
  file: File,
  kind: MediaKind,
): Promise<AudioTrackInfo[]> {
  if (kind === 'image') return [];
  return probeAudioTracks(mediaId, file);
}

// Capture a thumbnail at ~1s (or midpoint for short clips).
function makeThumbnail(url: string, kind: MediaKind): Promise<string | undefined> {
  return new Promise((resolve) => {
    if (kind === 'audio') return resolve(undefined);
    if (kind === 'image') {
      const img = new Image();
      img.onload = () => resolve(drawToCanvas(img, img.naturalWidth, img.naturalHeight));
      img.onerror = () => resolve(undefined);
      img.src = url;
      return;
    }
    const v = document.createElement('video');
    v.preload = 'auto';
    v.muted = true;
    v.src = url;
    const onErr = () => resolve(undefined);
    v.onerror = onErr;
    v.onloadeddata = () => {
      const target = Math.min(1, (v.duration || 2) / 2);
      const grab = () => {
        try {
          resolve(drawToCanvas(v, v.videoWidth, v.videoHeight));
        } catch {
          resolve(undefined);
        }
      };
      v.onseeked = grab;
      try {
        v.currentTime = target;
      } catch {
        grab();
      }
    };
  });
}

function drawToCanvas(
  src: CanvasImageSource,
  w: number,
  h: number,
): string | undefined {
  const maxW = 160;
  const ratio = w > 0 ? h / w : 9 / 16;
  const cw = maxW;
  const ch = Math.round(maxW * ratio) || 90;
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d');
  if (!ctx) return undefined;
  ctx.drawImage(src, 0, 0, cw, ch);
  try {
    return canvas.toDataURL('image/jpeg', 0.7);
  } catch {
    return undefined;
  }
}

export async function importFile(file: File): Promise<MediaItem> {
  const kind = kindFromFile(file);
  const url = URL.createObjectURL(file);
  const id = uid('media');
  const [meta, audioTracks, thumbnail] = await Promise.all([
    probeMedia(url, kind),
    detectAudioTracks(id, file, kind),
    makeThumbnail(url, kind),
  ]);
  return {
    id,
    file,
    url,
    name: file.name,
    kind,
    duration: meta.duration,
    width: meta.width,
    height: meta.height,
    audioTracks,
    hasAudio: audioTracks.length > 0,
    thumbnail,
  };
}

export async function importFiles(files: FileList | File[]): Promise<MediaItem[]> {
  const arr = Array.from(files);
  const results: MediaItem[] = [];
  for (const f of arr) {
    try {
      results.push(await importFile(f));
    } catch (e) {
      console.error('Import failed', f.name, e);
      throw new Error(`Failed to import ${f.name}`);
    }
  }
  return results;
}
