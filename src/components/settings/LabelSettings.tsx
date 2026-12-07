import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '../ui/Button';
import { Add, Trash } from '../ui/icons';
import { FolderColorPicker } from '../favorites/FolderColorPicker';
import { useLabelStore } from '../../stores/labelStore';
import { normalizeLabelName } from '../../utils/labels';
import { assetService } from '../../services/assetService';
import { assetQueryKeys } from '../../hooks/useAssets';
import { PALETTE } from '../../utils/colorUtils';

/**
 * A label is a user tag plus a colour. The colour lives here (localStorage);
 * the tag lives on the assets, so renaming and deleting have to reach them —
 * otherwise the tag is orphaned on every sample that carries it.
 */
export function LabelSettings() {
  const { labels, add, rename, remove, setColor } = useLabelStore();
  const qc = useQueryClient();
  const [openColor, setOpenColor] = useState<string | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  // Tags changed library-wide: nothing cached locally can be patched into
  // agreement, so this is the one label path that does refetch.
  const refresh = () => qc.invalidateQueries({ queryKey: assetQueryKeys.all });

  const addLabel = () => {
    const base = 'New label';
    let name = base;
    let n = 2;
    while (labels.some((l) => l.name === name)) name = `${base} ${n++}`;
    add({ name, color: PALETTE[labels.length % PALETTE.length] });
  };

  const commitRename = async (oldName: string) => {
    const next = normalizeLabelName(draft[oldName] ?? '');
    setDraft((d) => {
      const { [oldName]: _unused, ...rest } = d;
      return rest;
    });
    if (!next || next === oldName) return;
    if (labels.some((l) => l.name === next)) return;
    setBusy(true);
    try {
      await assetService.renameTagEverywhere(oldName, next);
      rename(oldName, next);
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const removeLabel = async (name: string) => {
    const ok = window.confirm(
      `Delete the label "${name}"?\n\nIt is removed from every sample that carries it. Nothing else about those samples changes.`,
    );
    if (!ok) return;
    setBusy(true);
    try {
      await assetService.removeTagEverywhere(name);
      remove(name);
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-2 px-3 py-2">
      {labels.length === 0 ? (
        <div className="rounded-md border border-dashed border-gray-700 p-4 text-center text-xs text-gray-500">
          No labels yet. Add one here, or create it from a sample's right-click menu.
        </div>
      ) : (
        labels.map((label) => (
          <div
            key={label.name}
            className="flex flex-col gap-2 rounded-md border border-gray-700 bg-gray-800 px-3 py-2"
          >
            <div className="flex items-center gap-2">
              <button
                onClick={() => setOpenColor(openColor === label.name ? null : label.name)}
                className="h-4 w-4 shrink-0 rounded-full ring-offset-2 ring-offset-gray-800 transition-transform hover:scale-110"
                style={{ backgroundColor: label.color }}
                aria-label={`Change colour of ${label.name}`}
                title="Change colour"
              />
              <input
                type="text"
                value={draft[label.name] ?? label.name}
                disabled={busy}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, [label.name]: e.target.value }))
                }
                onBlur={() => commitRename(label.name)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                  if (e.key === 'Escape') {
                    setDraft((d) => {
                      const { [label.name]: _unused, ...rest } = d;
                      return rest;
                    });
                  }
                }}
                className="min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-2 py-1 text-sm text-stack-white focus:border-gray-600 focus:outline-none"
                aria-label="Label name"
              />
              <button
                onClick={() => removeLabel(label.name)}
                disabled={busy}
                className="flex shrink-0 items-center gap-1.5 rounded-md border border-transparent px-2 py-1 text-xs text-gray-400 transition-colors hover:border-red-500/50 hover:bg-red-500/10 hover:text-red-300 disabled:opacity-40"
              >
                <Trash size={14} color="currentColor" variant="Linear" />
                Remove
              </button>
            </div>
            {openColor === label.name && (
              <div className="pb-1 pl-6">
                <FolderColorPicker
                  color={label.color}
                  onChange={(c) => setColor(label.name, c)}
                />
              </div>
            )}
          </div>
        ))
      )}
      <div>
        <Button
          variant="ghost"
          size="sm"
          icon={<Add size={14} color="currentColor" variant="Linear" />}
          onClick={addLabel}
        >
          Add label
        </Button>
      </div>
    </div>
  );
}
