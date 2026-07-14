import { useEditorStore } from '../store/editorStore';
import { history } from '../store/history';
import { playbackEngine } from '../playback/PlaybackEngine';

interface Props {
  onExport: () => void;
}

export function Toolbar({ onExport }: Props) {
  const splitAtPlayhead = useEditorStore((s) => s.splitAtPlayhead);
  const deleteSelected = useEditorStore((s) => s.deleteSelected);
  const copySelected = useEditorStore((s) => s.copySelected);
  const paste = useEditorStore((s) => s.paste);
  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);
  const addTrack = useEditorStore((s) => s.addTrack);
  const zoom = useEditorStore((s) => s.zoom);
  const setZoom = useEditorStore((s) => s.setZoom);

  const refreshAfter = (fn: () => void) => () => {
    fn();
    playbackEngine.refresh();
  };

  return (
    <div className="toolbar">
      <div className="toolbar-title">Web Video Editor</div>
      <div className="toolbar-group">
        <button className="btn" onClick={refreshAfter(splitAtPlayhead)} title="Split at playhead (C)">
          Split
        </button>
        <button className="btn" onClick={refreshAfter(copySelected)} title="Copy (Ctrl+C)">
          Copy
        </button>
        <button className="btn" onClick={refreshAfter(paste)} title="Paste (Ctrl+V)">
          Paste
        </button>
        <button className="btn" onClick={refreshAfter(deleteSelected)} title="Delete (Del)">
          Delete
        </button>
      </div>
      <div className="toolbar-group">
        <button className="btn" disabled={!history.canUndo()} onClick={refreshAfter(undo)} title="Undo (Ctrl+Z)">
          Undo
        </button>
        <button className="btn" disabled={!history.canRedo()} onClick={refreshAfter(redo)} title="Redo (Ctrl+Shift+Z)">
          Redo
        </button>
      </div>
      <div className="toolbar-group">
        <button className="btn" onClick={() => addTrack('video')}>+ Video Track</button>
        <button className="btn" onClick={() => addTrack('audio')}>+ Audio Track</button>
      </div>
      <div className="toolbar-group zoom-group">
        <span className="zoom-label">Zoom</span>
        <input
          type="range"
          min={0.1}
          max={20}
          step={0.1}
          value={zoom}
          onChange={(e) => setZoom(Number(e.target.value))}
        />
      </div>
      <div className="toolbar-spacer" />
      <button className="btn primary" onClick={onExport}>
        Export
      </button>
    </div>
  );
}
