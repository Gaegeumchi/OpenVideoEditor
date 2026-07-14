import { useEditorStore } from '../store/editorStore';
import type { Track } from '../types';
import { TRACK_HEIGHT, TRACK_GAP, RULER_HEIGHT, HEADER_WIDTH } from '../timeline/layout';

export function TrackHeaders() {
  const tracks = useEditorStore((s) => s.tracks);
  const sorted = [...tracks].sort((a, b) => a.order - b.order);
  return (
    <div className="track-headers" style={{ width: HEADER_WIDTH }}>
      <div className="track-headers-ruler" style={{ height: RULER_HEIGHT }} />
      {sorted.map((t) => (
        <TrackHeaderRow key={t.id} track={t} />
      ))}
    </div>
  );
}

function TrackHeaderRow({ track }: { track: Track }) {
  const setTrackProp = useEditorStore((s) => s.setTrackProp);
  return (
    <div
      className={`track-header ${track.kind}`}
      style={{ height: TRACK_HEIGHT, marginBottom: TRACK_GAP }}
    >
      <div className="track-header-top">
        <span className="track-name">{track.name}</span>
        <div className="track-toggles">
          <button
            className={`toggle ${track.muted ? 'on-mute' : ''}`}
            title="Mute"
            onClick={() => setTrackProp(track.id, { muted: !track.muted })}
          >
            M
          </button>
          <button
            className={`toggle ${track.solo ? 'on-solo' : ''}`}
            title="Solo"
            onClick={() => setTrackProp(track.id, { solo: !track.solo })}
          >
            S
          </button>
        </div>
      </div>
      <input
        className="track-volume"
        type="range"
        min={0}
        max={1}
        step={0.01}
        value={track.volume}
        onChange={(e) => setTrackProp(track.id, { volume: Number(e.target.value) })}
        title={`Volume ${Math.round(track.volume * 100)}%`}
      />
    </div>
  );
}
