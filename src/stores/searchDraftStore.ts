import { create } from 'zustand';
import { useFilterStore } from './filterStore';

/**
 * The one search draft, shared by every box that shows it.
 *
 * The draft is the source of truth while you type — reading the store back as
 * a plain effect dependency caused an infinite loop (type → store updates →
 * effect re-runs → repeat). So the draft is pushed to the store on a timer,
 * and the store is adopted back only when something *else* changed it: a
 * suggestion chip, "clear search", a link. `lastPushed` is what distinguishes
 * the two — an echo of our own write is ignored, anyone else's is taken.
 *
 * It lives here rather than in `useSearch` because two boxes are mounted at
 * once: the title bar's and the toolbar's. A draft, a timer and a `lastPushed`
 * per mount meant two 200ms timers racing to write one store value — whichever
 * fired second won, and read the other's write as its own echo, so the two
 * boxes drifted apart and the query settled on whatever the loser had typed.
 */
const DEBOUNCE_MS = 200;

interface SearchDraftStore {
  draft: string;
  setDraft: (value: string) => void;
}

let timer: ReturnType<typeof setTimeout> | null = null;
let lastPushed = useFilterStore.getState().filters.query;

function cancelPending() {
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
}

export const useSearchDraftStore = create<SearchDraftStore>((set) => ({
  draft: lastPushed,

  setDraft: (value) => {
    set({ draft: value });
    cancelPending();
    timer = setTimeout(() => {
      timer = null;
      lastPushed = value;
      useFilterStore.getState().setQuery(value);
    }, DEBOUNCE_MS);
  },
}));

// Someone else wrote the query: a suggestion chip, SearchHero's clear button,
// NoResults, a filter reset. Cancelling the pending push is the half of this
// the per-hook version got for free from its effect cleanup — without it a
// half-typed draft lands a tick after the user presses clear and puts the
// query straight back.
useFilterStore.subscribe((state, prev) => {
  const query = state.filters.query;
  if (query === prev.filters.query || query === lastPushed) return;
  lastPushed = query;
  cancelPending();
  useSearchDraftStore.setState({ draft: query });
});
