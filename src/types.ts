export type TrackKind = 'video' | 'audio';

export interface Track {
  id: string;
  kind: TrackKind;
  name: string;
  muted: boolean;
  solo: boolean;
  volume: number; // 0..1
  locked: boolean;
  order: number; // lower = higher priority for video (topmost wins)
}

export interface Clip {
  id: string;
  trackId: string;
  mediaId: string;
  start: number; // timeline position, seconds
  inPoint: number; // source in, seconds
  outPoint: number; // source out, seconds
  linkedClipId?: string; // linked audio/video counterpart
  // Which embedded audio track of the media this clip plays. Set on every clip
  // that lives on an audio track; undefined on video-track clips (a video clip
  // is picture only — its sound comes from its linked audio clip).
  audioTrackId?: number;
}

export type MediaKind = 'video' | 'audio' | 'image';

// One audio stream inside a media file. A single video can carry several
// (e.g. original / dub / commentary), which the browser's <video> element does
// not expose at all — they are only reachable by demuxing the container.
export interface AudioTrackInfo {
  id: number; // container track id, used to demux/decode this stream
  index: number; // 0-based position among the file's audio tracks
  label: string; // display name, e.g. "Audio 2 (kor)"
  language: string; // ISO 639-2/T, 'und' when unknown
  codec: string | null;
  channels: number;
  sampleRate: number;
  decodable: boolean; // false when this browser cannot decode the codec
}

export interface MediaItem {
  id: string;
  file: File;
  url: string;
  name: string;
  kind: MediaKind;
  duration: number; // seconds
  width?: number;
  height?: number;
  audioTracks: AudioTrackInfo[];
  hasAudio: boolean; // === audioTracks.length > 0
  thumbnail?: string; // data URL
}

export function clipDuration(clip: Clip): number {
  return Math.max(0, clip.outPoint - clip.inPoint);
}

export function clipEnd(clip: Clip): number {
  return clip.start + clipDuration(clip);
}
