import { useRef, useState } from 'react';
import { useEditorStore } from '../store/editorStore';
import { importFiles } from '../media/importer';
import { prefetchAudio } from '../audio/audioDecode';
import { formatDuration } from '../utils/time';

export function MediaLibrary() {
  const mediaItems = useEditorStore((s) => s.mediaItems);
  const addMediaItem = useEditorStore((s) => s.addMediaItem);
  const removeMediaItem = useEditorStore((s) => s.removeMediaItem);
  const pushToast = useEditorStore((s) => s.pushToast);
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const [loading, setLoading] = useState(false);

  const handleFiles = async (files: FileList | File[]) => {
    setLoading(true);
    try {
      const items = await importFiles(files);
      items.forEach(addMediaItem);
      // Warm the audio cache now so the first play is not silent while a long
      // stream decodes.
      items.forEach(prefetchAudio);
      if (items.length) pushToast(`Imported ${items.length} file(s)`);
    } catch (e) {
      pushToast((e as Error).message, 'error');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="media-library">
      <div className="panel-header">
        <span>Media</span>
        <button className="btn small" onClick={() => inputRef.current?.click()}>
          + Import
        </button>
        <input
          ref={inputRef}
          type="file"
          accept="video/*,audio/*,image/*"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files) void handleFiles(e.target.files);
            e.target.value = '';
          }}
        />
      </div>

      <div
        className={`drop-zone ${dragOver ? 'active' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (e.dataTransfer.files.length) void handleFiles(e.dataTransfer.files);
        }}
      >
        {loading && <div className="hint">Importing…</div>}
        {!loading && mediaItems.length === 0 && (
          <div className="hint">Drag & drop media here or click Import</div>
        )}

        <div className="media-grid">
          {mediaItems.map((m) => (
            <div
              key={m.id}
              className="media-card"
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData('application/x-media-id', m.id);
                e.dataTransfer.effectAllowed = 'copy';
              }}
              title={m.name}
            >
              <div className="media-thumb">
                {m.thumbnail ? (
                  <img src={m.thumbnail} alt={m.name} />
                ) : (
                  <div className={`thumb-placeholder ${m.kind}`}>{m.kind === 'audio' ? '♪' : '▦'}</div>
                )}
                <span className="media-badge">{m.kind}</span>
                {m.hasAudio && m.kind === 'video' && (
                  <span
                    className="media-badge audio"
                    title={m.audioTracks.map((a) => a.label).join(', ')}
                  >
                    ♪{m.audioTracks.length > 1 ? ` ×${m.audioTracks.length}` : ''}
                  </span>
                )}
              </div>
              <div className="media-meta">
                <div className="media-name">{m.name}</div>
                <div className="media-sub">{formatDuration(m.duration)}</div>
              </div>
              <button
                className="media-remove"
                onClick={() => removeMediaItem(m.id)}
                title="Remove"
              >
                ×
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
