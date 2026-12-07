import { useSearchDraftStore } from '../stores/searchDraftStore';

/**
 * The search box's value and setter.
 *
 * Both of the mounted boxes (the title bar's and the toolbar's) call this, so
 * the draft, the debounce timer and the echo guard all live in one store
 * rather than one copy per mount — see `searchDraftStore` for why that
 * matters and for the loop the shape avoids.
 */
export function useSearch() {
  const draft = useSearchDraftStore((s) => s.draft);
  const setDraft = useSearchDraftStore((s) => s.setDraft);
  return [draft, setDraft] as const;
}
