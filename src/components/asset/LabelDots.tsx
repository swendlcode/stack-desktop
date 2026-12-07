import { memo } from 'react';
import type { Label } from '../../utils/labels';

const MAX_DOTS = 3;

/**
 * The row's label indicator: pure CSS colour, no measurement and no fetch.
 * It sits on the category line so the row's height is unchanged — the
 * keep-on-screen arithmetic in `AssetGrid` is derived from a fixed row height
 * and must not start depending on what a row contains.
 */
export const LabelDots = memo(function LabelDots({ labels }: { labels: Label[] }) {
  if (labels.length === 0) return null;
  const shown = labels.slice(0, MAX_DOTS);
  const extra = labels.length - shown.length;

  return (
    <span
      className="flex shrink-0 items-center gap-1"
      title={labels.map((l) => l.name).join(', ')}
    >
      {shown.map((l) => (
        <span
          key={l.name}
          className="h-1.5 w-1.5 rounded-full"
          style={{ backgroundColor: l.color }}
        />
      ))}
      {extra > 0 && <span className="text-[10px] leading-none text-gray-500">+{extra}</span>}
    </span>
  );
});
