import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Tag } from '../ui/icons';
import { FolderColorPicker } from '../favorites/FolderColorPicker';
import { PALETTE } from '../../utils/colorUtils';
import { useLabelStore } from '../../stores/labelStore';
import { normalizeLabelName } from '../../utils/labels';

interface LabelCreateModalProps {
  /** Called with the normalised name once the label exists. */
  onCreated: (name: string) => void;
  onClose: () => void;
}

export function LabelCreateModal({ onCreated, onClose }: LabelCreateModalProps) {
  const labels = useLabelStore((s) => s.labels);
  const add = useLabelStore((s) => s.add);
  const [name, setName] = useState('');
  const [color, setColor] = useState(PALETTE[0]);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    setTimeout(() => inputRef.current?.focus(), 50);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const normalized = normalizeLabelName(name);
  const taken = !!normalized && labels.some((l) => l.name === normalized);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!normalized || taken) return;
    add({ name: normalized, color });
    onCreated(normalized);
    onClose();
  };

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label="New label"
    >
      <div
        className="w-[min(420px,94vw)] overflow-hidden rounded-xl border border-gray-700 bg-stack-black shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header className="flex items-center gap-2.5 border-b border-gray-700/70 px-5 py-3.5">
          <Tag size={16} color="var(--color-accent)" variant="Bulk" />
          <h2 className="text-sm font-semibold text-stack-white">New label</h2>
        </header>

        <form onSubmit={submit} className="flex flex-col gap-4 px-5 py-4">
          <div className="flex flex-col gap-2">
            <label className="text-[10px] uppercase tracking-widest text-gray-500">
              Label name
            </label>
            <input
              ref={inputRef}
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. to chop, favourites of the week…"
              className="w-full rounded-md border border-gray-700 bg-gray-900 px-3 py-2 text-sm text-stack-white placeholder:text-gray-600 focus:border-stack-fire focus:outline-none"
            />
            {taken && (
              <p className="text-[11px] text-gray-500">That label already exists.</p>
            )}
          </div>

          <div className="flex flex-col gap-2">
            <label className="text-[10px] uppercase tracking-widest text-gray-500">
              Colour
            </label>
            <FolderColorPicker color={color} onChange={setColor} />
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-gray-700 px-4 py-2 text-xs text-gray-300 hover:border-gray-500 hover:text-stack-white"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!normalized || taken}
              className="rounded-md bg-stack-fire px-4 py-2 text-xs font-semibold text-stack-black hover:bg-stack-fire/90 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Create and apply
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}
