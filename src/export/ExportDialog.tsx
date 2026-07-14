import { useRef, useState } from 'react';
import { Exporter, type ExportFormat, type ExportProgress } from './Exporter';

interface Props {
  onClose: () => void;
}

const RESOLUTIONS: Array<{ label: string; w: number; h: number }> = [
  { label: '1920 × 1080', w: 1920, h: 1080 },
  { label: '1280 × 720', w: 1280, h: 720 },
  { label: '854 × 480', w: 854, h: 480 },
];

export function ExportDialog({ onClose }: Props) {
  const [resIndex, setResIndex] = useState(1);
  const [format, setFormat] = useState<ExportFormat>('mp4');
  const [fps, setFps] = useState(30);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const exporterRef = useRef<Exporter | null>(null);

  const start = async () => {
    if (busy) return;
    setBusy(true);
    const exporter = new Exporter();
    exporterRef.current = exporter;
    const res = RESOLUTIONS[resIndex];
    try {
      const blob = await exporter.export(
        {
          width: res.w,
          height: res.h,
          fps,
          format,
          videoBitrate: 8_000_000,
          audioBitrate: 128_000,
        },
        (p) => setProgress(p),
      );
      if (blob) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `export.${blob.type.includes('webm') ? 'webm' : 'mp4'}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
      }
    } catch (e) {
      setProgress({ phase: 'error', progress: 0, message: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const cancel = () => {
    exporterRef.current?.cancel();
  };

  return (
    <div className="modal-overlay" onClick={busy ? undefined : onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>Export Video</h2>

        <label className="field">
          <span>Resolution</span>
          <select value={resIndex} disabled={busy} onChange={(e) => setResIndex(Number(e.target.value))}>
            {RESOLUTIONS.map((r, i) => (
              <option key={r.label} value={i}>
                {r.label}
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          <span>Format</span>
          <select value={format} disabled={busy} onChange={(e) => setFormat(e.target.value as ExportFormat)}>
            <option value="mp4">MP4 (H.264 / AAC)</option>
            <option value="webm">WebM (VP9 / Opus)</option>
          </select>
        </label>

        <label className="field">
          <span>Frame rate</span>
          <select value={fps} disabled={busy} onChange={(e) => setFps(Number(e.target.value))}>
            <option value={24}>24 fps</option>
            <option value={30}>30 fps</option>
            <option value={60}>60 fps</option>
          </select>
        </label>

        {progress && (
          <div className="progress-block">
            <div className="progress-bar">
              <div className="progress-fill" style={{ width: `${Math.round(progress.progress * 100)}%` }} />
            </div>
            <div className={`progress-msg ${progress.phase === 'error' ? 'error' : ''}`}>{progress.message}</div>
          </div>
        )}

        <div className="modal-actions">
          {busy ? (
            <button className="btn" onClick={cancel}>
              Cancel Export
            </button>
          ) : (
            <>
              <button className="btn ghost" onClick={onClose}>
                Close
              </button>
              <button className="btn primary" onClick={start}>
                Start Export
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
