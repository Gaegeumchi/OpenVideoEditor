import { useEffect, useState } from 'react';
import { MediaLibrary } from './components/MediaLibrary';
import { PreviewPanel } from './components/PreviewPanel';
import { Toolbar } from './components/Toolbar';
import { TransportControls } from './components/TransportControls';
import { TrackHeaders } from './components/TrackHeader';
import { TimelineCanvas } from './timeline/TimelineCanvas';
import { ExportDialog } from './export/ExportDialog';
import { installShortcuts } from './shortcuts';
import { useEditorStore } from './store/editorStore';
import { AudioEngine } from './audio/AudioEngine';
import { playbackEngine } from './playback/PlaybackEngine';

export default function App() {
  const [showExport, setShowExport] = useState(false);
  const toasts = useEditorStore((s) => s.toasts);
  const dismissToast = useEditorStore((s) => s.dismissToast);
  const backend = useEditorStore((s) => s.rendererBackend);

  useEffect(() => {
    const audio = new AudioEngine();
    playbackEngine.setAudioEngine(audio);
    if (import.meta.env.DEV) {
      (window as unknown as Record<string, unknown>).__audioEngine = audio;
    }
    const uninstall = installShortcuts();
    return () => {
      uninstall();
      playbackEngine.stop();
    };
  }, []);

  return (
    <div className="app">
      <Toolbar onExport={() => setShowExport(true)} />

      {backend === 'unsupported' && (
        <div className="unsupported-banner">
          Your browser does not support WebGPU or WebGL2. Preview and export are unavailable.
        </div>
      )}

      <div className="main">
        <aside className="left-panel">
          <MediaLibrary />
        </aside>
        <section className="center-panel">
          <PreviewPanel />
          <TransportControls />
          <div className="timeline-container">
            <TrackHeaders />
            <div className="timeline-canvas-wrap">
              <TimelineCanvas />
            </div>
          </div>
        </section>
      </div>

      {showExport && <ExportDialog onClose={() => setShowExport(false)} />}

      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`} onClick={() => dismissToast(t.id)}>
            {t.message}
          </div>
        ))}
      </div>
    </div>
  );
}
