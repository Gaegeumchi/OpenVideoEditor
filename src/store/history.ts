import type { Clip, Track } from '../types';

// A serializable snapshot of the editable timeline state.
export interface TimelineSnapshot {
  tracks: Track[];
  clips: Clip[];
  selectedClipIds: string[];
}

export interface HistoryEntry {
  label: string;
  before: TimelineSnapshot;
  after: TimelineSnapshot;
}

export class History {
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  private limit = 200;

  push(entry: HistoryEntry) {
    this.undoStack.push(entry);
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack = [];
  }

  canUndo() {
    return this.undoStack.length > 0;
  }
  canRedo() {
    return this.redoStack.length > 0;
  }

  undo(): TimelineSnapshot | null {
    const entry = this.undoStack.pop();
    if (!entry) return null;
    this.redoStack.push(entry);
    return clone(entry.before);
  }

  redo(): TimelineSnapshot | null {
    const entry = this.redoStack.pop();
    if (!entry) return null;
    this.undoStack.push(entry);
    return clone(entry.after);
  }

  clear() {
    this.undoStack = [];
    this.redoStack = [];
  }
}

export function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

export const history = new History();
