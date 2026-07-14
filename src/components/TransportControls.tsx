import { useEditorStore } from '../store/editorStore';
import { playbackEngine } from '../playback/PlaybackEngine';
import { formatTime } from '../utils/time';

export function TransportControls() {
  const playing = useEditorStore((s) => s.playing);
  const playhead = useEditorStore((s) => s.playhead);
  const fps = useEditorStore((s) => s.fps);
  const duration = useEditorStore((s) => s.timelineDuration());
  const setPlaying = useEditorStore((s) => s.setPlaying);
  const setPlayhead = useEditorStore((s) => s.setPlayhead);

  const togglePlay = () => {
    const next = !playing;
    setPlaying(next);
    if (next) playbackEngine.start();
    else {
      playbackEngine.stop();
      playbackEngine.refresh();
    }
  };

  const stepFrame = (dir: number) => {
    setPlayhead(Math.max(0, playhead + (dir / fps)));
    playbackEngine.refresh();
  };

  const goStart = () => {
    setPlayhead(0);
    playbackEngine.refresh();
  };

  return (
    <div className="transport">
      <button className="btn icon" onClick={goStart} title="Go to start">
        ⏮
      </button>
      <button className="btn icon" onClick={() => stepFrame(-1)} title="Previous frame (←)">
        ◀
      </button>
      <button className="btn icon play" onClick={togglePlay} title="Play/Pause (Space)">
        {playing ? '⏸' : '▶'}
      </button>
      <button className="btn icon" onClick={() => stepFrame(1)} title="Next frame (→)">
        ▶
      </button>
      <div className="time-display">
        <span className="tc-current">{formatTime(playhead, fps)}</span>
        <span className="tc-sep">/</span>
        <span className="tc-total">{formatTime(duration, fps)}</span>
      </div>
    </div>
  );
}
