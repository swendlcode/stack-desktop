import { create } from 'zustand';
import { loadLabels, saveLabels, type Label } from '../utils/labels';

interface LabelStore {
  labels: Label[];
  add: (label: Label) => void;
  rename: (oldName: string, newName: string) => void;
  remove: (name: string) => void;
  setColor: (name: string, color: string) => void;
}

/**
 * Client UI state, so Zustand rather than react-query: the label list is not
 * the server's to answer for. It is a store rather than bare localStorage
 * because editing a label in Settings has to repaint the rows that carry it,
 * and localStorage notifies nobody in its own tab.
 *
 * `labels` is replaced only when it genuinely changes, so the memoized rows
 * reading it do not churn.
 */
export const useLabelStore = create<LabelStore>((set) => {
  const persist = (labels: Label[]) => {
    saveLabels(labels);
    return { labels };
  };

  return {
    labels: loadLabels(),

    add: (label) =>
      set((s) =>
        s.labels.some((l) => l.name === label.name)
          ? s
          : persist([...s.labels, label]),
      ),

    rename: (oldName, newName) =>
      set((s) => {
        if (oldName === newName) return s;
        // Renaming onto a name that already exists would leave two rows that
        // are the same tag; the survivor keeps the colour being edited.
        const merged = s.labels
          .filter((l) => l.name !== newName || l.name === oldName)
          .map((l) => (l.name === oldName ? { ...l, name: newName } : l));
        return persist(merged);
      }),

    remove: (name) => set((s) => persist(s.labels.filter((l) => l.name !== name))),

    setColor: (name, color) =>
      set((s) =>
        persist(s.labels.map((l) => (l.name === name ? { ...l, color } : l))),
      ),
  };
});
