/**
 * Sticky column header that mirrors AssetRow's layout. Per-type column sets
 * (samples/midi keep waveform/time/key/bpm; presets show only Plugin; projects
 * show DAW + Time + Key + BPM + Date) are driven by the `viewType` prop. Right-click opens a menu
 * that toggles column visibility and row density (persisted in Settings).
 *
 * This is also the only place a column can be resized: the handles live on the
 * header cells and write CSS custom properties that the rows read, so a drag
 * never touches a row's props. See `utils/columnWidths.ts`.
 */
import { useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useSelectionStore } from '../../stores/selectionStore';
import { useColumnPrefs } from '../../hooks/useColumnPrefs';
import { Checkbox } from '../ui/Checkbox';
import { ContextMenu } from '../ui/ContextMenu';
import { ColumnResizeHandle } from './ColumnResizeHandle';
import { buildColumnMenu } from './assetColumnMenu';
import { cellWidthStyle, nameCellStyle } from '../../utils/columnWidths';

export type AssetViewType = 'sample' | 'midi' | 'preset' | 'project' | 'favorites';

const LABEL_CLS = 'text-xs font-medium uppercase tracking-widest text-gray-500';
const MONO_CLS = 'mono text-xs font-medium uppercase tracking-widest text-gray-500';

export function AssetColumnHeader({
  viewType = 'sample',
  pageAssetIds = [],
  showWaveform = true,
  showBpmBadge = true,
  showKeyBadge = true,
  showTimeBadge = true,
  showFolderColumn = false,
  compact = false,
}: {
  viewType?: AssetViewType;
  pageAssetIds?: string[];
  showWaveform?: boolean;
  showBpmBadge?: boolean;
  showKeyBadge?: boolean;
  showTimeBadge?: boolean;
  showFolderColumn?: boolean;
  compact?: boolean;
}) {
  const { selectedIds, setSelection, clearSelection } = useSelectionStore(
    useShallow((s) => ({
      selectedIds: s.selectedIds,
      setSelection: s.setSelection,
      clearSelection: s.clearSelection,
    })),
  );
  const { settings, toggle } = useColumnPrefs();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  const selectedCount = pageAssetIds.filter((id) => selectedIds.has(id)).length;
  const allSelected = pageAssetIds.length > 0 && selectedCount === pageAssetIds.length;
  const someSelected = selectedCount > 0 && !allSelected;

  const handleSelectAll = (checked: boolean) => {
    if (checked) {
      setSelection(pageAssetIds);
    } else {
      clearSelection();
    }
  };

  return (
    <div
      // Pinned over the top of the scrolled list, so it hides whatever is
      // behind it. AssetGrid reads this attribute to know how much of the
      // view is covered before deciding a row is on screen — without it, a
      // row scrolled "to the top" lands underneath this bar.
      data-sticky-overlay=""
      // The handles measure the band through this attribute to work out how
      // much room the waveform can still give up.
      data-column-header=""
      className="sticky top-0 z-10 flex shrink-0 items-center border-b border-gray-700 bg-gray-900 px-2 sm:px-3"
      style={{ height: 32 }}
      onContextMenu={(e) => {
        e.preventDefault();
        setMenu({ x: e.clientX, y: e.clientY });
      }}
      title="Drag an edge to resize, right-click to choose columns"
    >
      {/* ── CHECKBOX: select-all ── */}
      <div
        className="mr-1 flex w-7 shrink-0 items-center justify-center sm:mr-2 sm:w-10"
      >
        <Checkbox
          checked={allSelected}
          indeterminate={someSelected}
          onChange={handleSelectAll}
          aria-label={allSelected ? 'Deselect all on page' : 'Select all on page'}
        />
      </div>

      {/* ── LEFT: Filename ── */}
      <div
        className="relative flex min-w-[120px] items-center sm:min-w-[200px]"
        style={nameCellStyle}
      >
        {/* Spacer for artwork + play + gaps — must track AssetRow's geometry */}
        <div style={{ width: compact ? 28 + 24 + 20 : 42 + 32 + 20 }} className="shrink-0" />
        <span className={LABEL_CLS}>Filename</span>
        <ColumnResizeHandle col="name" />
      </div>

      {/* ── CENTRE: type-specific columns ── */}
      <div
        // The centre absorbs whatever Filename takes, so this is where the
        // handle looks for the room left to give.
        data-column-absorb=""
        className="flex min-w-0 flex-[1.15] items-center justify-center gap-1 px-1 max-sm:flex-none sm:gap-3 sm:px-4"
      >
        {(viewType === 'sample' || viewType === 'midi' || viewType === 'favorites') && (
          <>
            {showWaveform && (
              <div
                data-column-wave=""
                className="hidden lg:flex flex-1 min-w-0 overflow-hidden items-center justify-center"
              >
                <span className={LABEL_CLS}>
                  {viewType === 'midi' ? 'MIDI' : viewType === 'favorites' ? 'Preview' : 'Waveform'}
                </span>
              </div>
            )}
            {showTimeBadge && (
              <div
                className="relative hidden shrink-0 text-right sm:block"
                style={cellWidthStyle('time')}
              >
                <span className={MONO_CLS}>Time</span>
                <ColumnResizeHandle col="time" />
              </div>
            )}
            {showKeyBadge && (
              <div className="relative shrink-0 text-center" style={cellWidthStyle('key')}>
                <span className={MONO_CLS}>Key</span>
                <ColumnResizeHandle col="key" />
              </div>
            )}
            {showBpmBadge && (
              <div className="relative shrink-0 text-center" style={cellWidthStyle('bpm')}>
                <span className={MONO_CLS}>BPM</span>
                <ColumnResizeHandle col="bpm" />
              </div>
            )}
          </>
        )}

        {viewType === 'preset' && (
          <div className="flex flex-1 items-center justify-end pr-2">
            <span className={LABEL_CLS}>Plugin</span>
          </div>
        )}

        {viewType === 'project' && (
          <>
            <div className="flex flex-1 items-center justify-center">
              <span className={LABEL_CLS}>DAW</span>
            </div>
            {showTimeBadge && (
              <div
                className="relative hidden shrink-0 text-right sm:block"
                style={cellWidthStyle('time')}
              >
                <span className={MONO_CLS}>Time</span>
                <ColumnResizeHandle col="time" />
              </div>
            )}
            {showKeyBadge && (
              <div className="relative shrink-0 text-center" style={cellWidthStyle('key')}>
                <span className={MONO_CLS}>Key</span>
                <ColumnResizeHandle col="key" />
              </div>
            )}
            {showBpmBadge && (
              <div className="relative shrink-0 text-center" style={cellWidthStyle('bpm')}>
                <span className={MONO_CLS}>BPM</span>
                <ColumnResizeHandle col="bpm" />
              </div>
            )}
            <div className="relative shrink-0 text-right" style={cellWidthStyle('date')}>
              <span className={MONO_CLS}>Date</span>
              <ColumnResizeHandle col="date" />
            </div>
          </>
        )}
      </div>

      {/* ── FOLDER: optional path column ── */}
      {showFolderColumn && (
        <div className="relative hidden shrink-0 xl:block" style={cellWidthStyle('folder')}>
          <span className={LABEL_CLS}>Folder</span>
          <ColumnResizeHandle col="folder" />
        </div>
      )}

      {/* ── RIGHT: spacer for fav + more ── */}
      <div className="min-w-[44px] shrink-0 sm:min-w-[50px]" />

      {menu && settings && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={buildColumnMenu(settings, toggle)}
        />
      )}
    </div>
  );
}
