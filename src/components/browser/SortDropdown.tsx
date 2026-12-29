import { useState, useRef, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useFilterStore } from '../../stores/filterStore';
import { ArrowSwapVertical } from '../ui/icons';
import type { SortField } from '../../types';

const SORT_FIELDS: Array<{ field: SortField; label: string }> = [
  { field: 'relevance', label: 'Relevance' },
  { field: 'mostRecent', label: 'Most Recent' },
  { field: 'mostUsed', label: 'Most Used' },
  { field: 'filename', label: 'Name' },
  { field: 'bpm',      label: 'BPM' },
  { field: 'key',      label: 'Key' },
  { field: 'duration', label: 'Length' },
  { field: 'pack',     label: 'Pack' },
  { field: 'added',    label: 'Date Added' },
  { field: 'modified', label: 'Date Modified' },
];

// Recency/usage fields read naturally newest/most first; the rest A→Z, low→high.
const DEFAULT_DIRECTION: Record<string, 'asc' | 'desc'> = {
  relevance: 'desc',
  mostRecent: 'desc',
  mostUsed: 'desc',
  added: 'desc',
  modified: 'desc',
};

export function SortDropdown() {
  const sort = useFilterStore((s) => s.sort);
  const setSort = useFilterStore((s) => s.setSort);
  const hasQuery = useFilterStore((s) => s.filters.query.trim() !== '');
  // Ranking an unfiltered library by a MATCH that does not exist means
  // nothing, so Relevance is only on the menu while there is something to
  // rank. The label still resolves when it is the active sort, which is the
  // moment between emptying the box and the store restoring the old sort.
  const onlyProjects = useFilterStore(
    (s) => s.filters.types.length === 1 && s.filters.types[0] === 'project',
  );
  const fields = SORT_FIELDS.filter(
    (f) =>
      (f.field !== 'relevance' || hasQuery) && (f.field !== 'modified' || onlyProjects),
  );
  const currentLabel =
    SORT_FIELDS.find((f) => f.field === sort.field)?.label ?? 'Sort';

  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ top: 0, left: 0 });

  const reposition = useCallback(() => {
    const btn = triggerRef.current;
    if (!btn) return;
    const r = btn.getBoundingClientRect();

    let left = r.left; // Left align by default
    // Ensure it doesn't go off the right edge of the screen
    const maxLeft = window.innerWidth - 180 - 8;
    left = Math.min(left, maxLeft);
    // Ensure it doesn't go off the left edge
    left = Math.max(8, left);

    setPos({ top: r.bottom + 6, left });
  }, []);

  const toggle = () => {
    if (!open) reposition();
    setOpen((o) => !o);
  };

  const pick = (field: SortField) => {
    // Re-picking the current field flips direction; a new field starts at its
    // natural direction. Relevance is the exception: flipping it means
    // least-relevant first, which is coherent and never what anybody wants.
    const natural = DEFAULT_DIRECTION[field] ?? 'asc';
    const flipped = sort.direction === 'asc' ? 'desc' : 'asc';
    setSort({
      field,
      direction: sort.field === field && field !== 'relevance' ? flipped : natural,
    });
    setOpen(false);
  };

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (
        panelRef.current &&
        !panelRef.current.contains(e.target as Node) &&
        triggerRef.current &&
        !triggerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [open]);

  // Reposition on scroll/resize
  useEffect(() => {
    if (!open) return;
    window.addEventListener('scroll', reposition, true);
    window.addEventListener('resize', reposition);
    return () => {
      window.removeEventListener('scroll', reposition, true);
      window.removeEventListener('resize', reposition);
    };
  }, [open, reposition]);

  return (
    <>
      <button
        ref={triggerRef}
        onClick={toggle}
        className="flex h-10 cursor-pointer items-center gap-2 whitespace-nowrap rounded-lg border border-gray-600 bg-transparent pl-3 pr-2.5 text-xs font-medium text-gray-300 transition-colors hover:border-gray-500 hover:bg-gray-800 hover:text-stack-white md:h-8"
        aria-expanded={open}
        aria-haspopup="true"
      >
        {currentLabel}
        <ArrowSwapVertical size={13} color="currentColor" variant="Linear" />
      </button>

      {open && createPortal(
        <div
          ref={panelRef}
          style={{ top: pos.top, left: pos.left, minWidth: 180 }}
          className="fixed z-50 rounded-xl border border-gray-700 bg-gray-900 shadow-2xl shadow-black/60"
        >
          <div className="py-1">
            {fields.map((f) => (
              <button
                key={f.field}
                onClick={() => pick(f.field)}
                className={`flex w-full items-center px-4 py-2.5 text-sm transition-colors ${
                  sort.field === f.field
                    ? 'bg-stack-fire/10 text-stack-fire'
                    : 'text-gray-300 hover:bg-gray-800'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>,
        document.body
      )}
    </>
  );
}
