export interface Label {
  name: string;
  color: string;
}

const LABELS_KEY = 'stack:labels';

/**
 * A label is nothing but a user tag plus a colour. The tag lives in the
 * database (`assets.user_tags`); the colour and the fact that this particular
 * tag is offered as a label are presentation, so they sit next to the other
 * UI preferences rather than in the library.
 */
export function loadLabels(): Label[] {
  try {
    const raw = localStorage.getItem(LABELS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (v): v is Label =>
        !!v && typeof v.name === 'string' && typeof v.color === 'string' && v.name !== '',
    );
  } catch {
    return [];
  }
}

export function saveLabels(labels: Label[]) {
  try {
    localStorage.setItem(LABELS_KEY, JSON.stringify(labels));
  } catch {
    // localStorage unavailable — labels just won't persist.
  }
}

/**
 * Trim and collapse inner whitespace, and refuse the `__` prefix.
 *
 * `bulkSetType` stores an asset's instrument and subtype as `__instrument:` /
 * `__subtype:` tags in the same column, and every tag surface already strips
 * them from display. A label named `__instrument:kick` would therefore be
 * invisible everywhere else while silently rewriting the facet of every asset
 * it was applied to.
 */
export function normalizeLabelName(raw: string): string | null {
  const name = raw.trim().replace(/\s+/g, ' ');
  if (!name) return null;
  if (name.startsWith('__')) return null;
  return name;
}

/** Tags that are a user's own words, not the internal type convention. */
export function visibleTags(tags: string[] | undefined): string[] {
  return (tags ?? []).filter((t) => !t.startsWith('__'));
}
