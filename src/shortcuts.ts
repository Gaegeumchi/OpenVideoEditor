import { useEditorStore } from './store/editorStore';
import { playbackEngine } from './playback/PlaybackEngine';

// Install the global keyboard shortcut map. Returns an uninstaller.
export function installShortcuts(): () => void {
  const handler = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement;
    const tag = target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
      return;
    }

    const store = useEditorStore.getState();
    const ctrl = e.ctrlKey || e.metaKey;

    // Ctrl/Cmd combos
    if (ctrl) {
      switch (e.key.toLowerCase()) {
        case 'c':
          e.preventDefault();
          store.copySelected();
          return;
        case 'v':
          e.preventDefault();
          store.paste();
          playbackEngine.refresh();
          return;
        case 'z':
          e.preventDefault();
          if (e.shiftKey) store.redo();
          else store.undo();
          playbackEngine.refresh();
          return;
        case 'y':
          e.preventDefault();
          store.redo();
          playbackEngine.refresh();
          return;
        default:
          return;
      }
    }

    switch (e.key) {
      case ' ': {
        e.preventDefault();
        const next = !store.playing;
        store.setPlaying(next);
        if (next) playbackEngine.start();
        else {
          playbackEngine.stop();
          playbackEngine.refresh();
        }
        return;
      }
      case 'c':
      case 'C': {
        e.preventDefault();
        store.splitAtPlayhead();
        playbackEngine.refresh();
        return;
      }
      case 'Delete':
      case 'Backspace': {
        e.preventDefault();
        store.deleteSelected();
        playbackEngine.refresh();
        return;
      }
      case 'ArrowLeft': {
        e.preventDefault();
        store.setPlayhead(Math.max(0, store.playhead - 1 / store.fps));
        playbackEngine.refresh();
        return;
      }
      case 'ArrowRight': {
        e.preventDefault();
        store.setPlayhead(store.playhead + 1 / store.fps);
        playbackEngine.refresh();
        return;
      }
      case 'Home': {
        e.preventDefault();
        store.setPlayhead(0);
        playbackEngine.refresh();
        return;
      }
    }
  };

  window.addEventListener('keydown', handler);
  return () => window.removeEventListener('keydown', handler);
}
