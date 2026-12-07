/**
 * The items in the column header's right-click menu. Lifted out of
 * `AssetColumnHeader` so that file stays under the 200-line cap once the
 * resize handles are in it.
 */
import type { ContextMenuItem } from '../ui/ContextMenu';
import { hasCustomWidths, resetColumnWidths } from '../../utils/columnWidths';
import type { Settings } from '../../types';

type ColumnKey =
  | 'showWaveform'
  | 'showTimeBadge'
  | 'showKeyBadge'
  | 'showBpmBadge'
  | 'showFolderColumn'
  | 'compactList';

/** A tick, or the space one would occupy, so the labels stay in a column. */
const mark = (on: boolean) => (on ? '✓  ' : '   ');

export function buildColumnMenu(
  settings: Settings,
  toggle: (key: ColumnKey) => void,
): ContextMenuItem[] {
  const item = (key: ColumnKey, label: string): ContextMenuItem => ({
    label: `${mark(Boolean(settings[key]))}${label}`,
    onSelect: () => toggle(key),
  });

  return [
    item('showWaveform', 'Waveform'),
    item('showTimeBadge', 'Time'),
    item('showKeyBadge', 'Key'),
    item('showBpmBadge', 'BPM'),
    item('showFolderColumn', 'Folder'),
    { label: '—', onSelect: () => {} },
    item('compactList', 'Compact rows'),
    { label: '—', onSelect: () => {} },
    {
      label: 'Reset column widths',
      onSelect: resetColumnWidths,
      disabled: !hasCustomWidths(),
    },
  ];
}
