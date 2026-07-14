import type { MediaItem } from '../types';

// Owns the hidden <video> elements used for picture. Audio does NOT come from
// these elements — it is demuxed, decoded and scheduled by the AudioEngine — so
// every element here is muted and no MediaElementAudioSourceNode is ever created.
// Audio-only media has no element at all.
export interface PooledElement {
  media: MediaItem;
  el: HTMLVideoElement;
}

class ElementPool {
  private map = new Map<string, PooledElement>();

  get(media: MediaItem): PooledElement {
    let entry = this.map.get(media.id);
    if (entry) return entry;

    const el = document.createElement('video');
    el.playsInline = true;
    // Muted: the element is a picture source only. Its own audio output would
    // double up with the decoded buffers the AudioEngine plays.
    el.muted = true;
    el.src = media.url;
    el.preload = 'auto';
    el.crossOrigin = 'anonymous';
    el.style.display = 'none'; // kept off the DOM but loadable

    entry = { media, el };
    this.map.set(media.id, entry);
    return entry;
  }

  has(mediaId: string): boolean {
    return this.map.has(mediaId);
  }

  release(mediaId: string) {
    const entry = this.map.get(mediaId);
    if (!entry) return;
    try {
      entry.el.pause();
      entry.el.removeAttribute('src');
      entry.el.load();
    } catch {
      /* ignore */
    }
    this.map.delete(mediaId);
  }

  all(): PooledElement[] {
    return [...this.map.values()];
  }
}

export const elementPool = new ElementPool();
