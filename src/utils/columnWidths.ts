/**
 * Column widths for the asset list.
 *
 * The widths live in CSS custom properties on the root element, not in React
 * state, and that is the whole design. A width passed to `AssetRow` as a prop
 * would re-render every mounted row on every frame of a drag — the one cost
 * the virtualized list is built to avoid, since the only expensive thing in a
 * scroll or a drag is a row mounting or reconciling. One
 * `setProperty` per frame restyles the rows without React hearing about it,
 * and `contain: layout paint style` on the row wrappers does not block custom
 * properties from inheriting, so the rows still see the new value.
 *
 * Persisted in localStorage rather than in the settings row, for the same
 * reason the interface scale is: a width describes this display. A column
 * dragged wide on a 32" monitor is wrong on the laptop the database is
 * carried over to.
 *
 * Note for anyone converting coordinates here: this is the one drag in the app
 * that must NOT divide by `currentZoom()`. `dragService` does because it mixes
 * OS screen coordinates with rects; here `clientX` and `getBoundingClientRect`
 * are both zoomed CSS pixels already, so dividing would make the edge drift
 * away from the pointer at any zoom but 100%.
 */

const WIDTHS_KEY = 'stack:columns';

export type ColumnId = 'name' | 'time' | 'key' | 'bpm' | 'folder' | 'date';

export interface ColumnDef {
  id: ColumnId;
  label: string;
  /** The custom property both the header cell and the row cell read. */
  cssVar: string;
  /**
   * The width that renders with nothing stored. `null` for Filename: it is a
   * flex column at rest, so its default is the 0.85/1.15 ratio the list has
   * always had and not a pixel number anyone picked.
   */
  def: number | null;
  min: number;
  max: number;
}

function def(
  id: ColumnId,
  label: string,
  defaultWidth: number | null,
  min: number,
  max: number,
): ColumnDef {
  return { id, label, cssVar: `--stack-col-${id}-w`, def: defaultWidth, min, max };
}

/**
 * Defaults are the values that actually render today, so an existing install
 * sees nothing move on upgrade.
 */
export const COLUMN_DEFS: Record<ColumnId, ColumnDef> = {
  name: def('name', 'Filename', null, 200, 900),
  time: def('time', 'Time', 40, 36, 140),
  key: def('key', 'Key', 50, 40, 160),
  bpm: def('bpm', 'BPM', 45, 40, 140),
  folder: def('folder', 'Folder', 160, 80, 480),
  date: def('date', 'Date', 112, 70, 220),
};

/** The Filename column's grow factor at rest, matching the old `flex-[0.85]`. */
const NAME_GROW = 0.85;

/** The waveform must still read as a picture after Filename has taken its room. */
export const WAVE_MIN_W = 120;

type Widths = Partial<Record<ColumnId, number>>;

let current: Widths = {};

export function clampWidth(id: ColumnId, px: number): number {
  const d = COLUMN_DEFS[id];
  if (!Number.isFinite(px)) return d.def ?? d.min;
  return Math.round(Math.min(d.max, Math.max(d.min, px)));
}

function readStored(): Widths {
  try {
    const raw = localStorage.getItem(WIDTHS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Widths = {};
    for (const id of Object.keys(COLUMN_DEFS) as ColumnId[]) {
      const value = parsed[id];
      if (typeof value === 'number' && Number.isFinite(value)) {
        out[id] = clampWidth(id, value);
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** The widths in force right now. Synchronous — a drag needs its start value. */
export function currentWidth(id: ColumnId): number | null {
  return current[id] ?? null;
}

export function hasCustomWidths(): boolean {
  return Object.keys(current).length > 0;
}

function write(id: ColumnId, px: number | null): void {
  const root = document.documentElement;
  const d = COLUMN_DEFS[id];
  if (px == null) {
    root.style.removeProperty(d.cssVar);
    if (id === 'name') root.style.removeProperty('--stack-col-name-grow');
    return;
  }
  root.style.setProperty(d.cssVar, `${px}px`);
  // Filename is a flex column until someone sizes it. The moment it has a
  // width, it has to stop growing or the basis is only a starting point and
  // the drag reads as having moved the wrong distance.
  if (id === 'name') root.style.setProperty('--stack-col-name-grow', '0');
}

/**
 * Put a width in force. Called once per animation frame during a drag, so it
 * deliberately does not touch localStorage — `saveColumnWidths` does that once
 * the pointer is released.
 */
export function applyWidth(id: ColumnId, px: number): number {
  const next = clampWidth(id, px);
  current = { ...current, [id]: next };
  write(id, next);
  return next;
}

export function saveColumnWidths(): void {
  try {
    if (!hasCustomWidths()) localStorage.removeItem(WIDTHS_KEY);
    else localStorage.setItem(WIDTHS_KEY, JSON.stringify(current));
  } catch {
    /* private mode — the widths still apply, they just won't be remembered */
  }
  window.dispatchEvent(new CustomEvent('stack:columns-changed'));
}

/** Back to the width this column renders at with nothing stored. */
export function resetColumnWidth(id: ColumnId): void {
  const next = { ...current };
  delete next[id];
  current = next;
  write(id, null);
  saveColumnWidths();
}

export function resetColumnWidths(): void {
  for (const id of Object.keys(COLUMN_DEFS) as ColumnId[]) write(id, null);
  current = {};
  saveColumnWidths();
}

/** Restore the saved widths. Called once, at startup, before the first paint. */
export function initColumnWidths(): void {
  current = readStored();
  for (const id of Object.keys(COLUMN_DEFS) as ColumnId[]) {
    write(id, current[id] ?? null);
  }
}

/**
 * The inline style for the Filename cell, in the header and in every row.
 * `flex-[0.85]` was shorthand for grow 0.85 / shrink 1 / basis 0%, so the
 * unset fallbacks have to spell that out or the default layout shifts.
 */
export const nameCellStyle = {
  flexGrow: `var(--stack-col-name-grow, ${NAME_GROW})`,
  flexShrink: 1,
  flexBasis: 'var(--stack-col-name-w, 0%)',
} as const;

/** The inline width for one of the fixed columns, honouring a stored value. */
export function cellWidthStyle(id: ColumnId): { width: string } {
  const d = COLUMN_DEFS[id];
  return { width: `var(${d.cssVar}, ${d.def ?? d.min}px)` };
}
