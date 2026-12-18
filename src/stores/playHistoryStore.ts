import { create } from 'zustand';
import { usePlayerStore } from './playerStore';

/**
 * How far through each sample you actually got, for this session.
 *
 * The waveform already paints the played portion in the accent colour, but
 * only while the playhead is live: `stop()` sends `currentTime` back to 0 on
 * purpose (issue #12), so the fill vanished the moment a sample ended and
 * there was nothing left on screen saying you had heard it. This remembers
 * the last position so the fill can stay.
 *
 * **The fill is history, not a resume point.** Pressing play starts from the
 * beginning, because that is what `stop()` means here. The mark says "you
 * have heard this, and you got about this far" — it does not promise the
 * sample will pick up there.
 *
 * Deliberately not persisted. A mark is useful while working through a folder
 * in one sitting; carrying it across restarts would need either a capped
 * store or a schema change, and a rule for when a mark goes stale.
 *
 * ## Why a Map behind a counter rather than state
 *
 * The playhead updates 20x a second. Putting the fraction itself in a store
 * would re-render every subscriber at that rate, which is the exact cost the
 * waveform and column-width work exists to avoid. So the fractions live in a
 * plain Map that React never watches, and `epoch` is bumped only when a mark
 * is actually committed — once per sample you stop, not once per tick.
 */

/** Marks past this are dropped oldest-first. A long session should not grow without bound. */
const MAX_MARKS = 5000;

const marks = new Map<string, number>();

interface PlayHistoryStore {
  /** Bumped when any sample's mark changes. Subscribe to this, then read `heardProgress`. */
  epoch: number;
}

export const usePlayHistoryStore = create<PlayHistoryStore>(() => ({ epoch: 0 }));

/** The 0–1 position this sample was last left at, or 0 if it has not been played. */
export function heardProgress(assetId: string): number {
  return marks.get(assetId) ?? 0;
}

function commit(assetId: string | null, fraction: number): void {
  if (!assetId) return;
  const clamped = Math.min(1, Math.max(0, fraction));
  // Rounded so a mark that moved by a thousandth does not wake every reader.
  const next = Math.round(clamped * 1000) / 1000;
  if (next <= 0 || marks.get(assetId) === next) return;

  // Re-inserting moves the key to the end of the iteration order, which is
  // what makes the eviction below oldest-first.
  marks.delete(assetId);
  marks.set(assetId, next);
  if (marks.size > MAX_MARKS) {
    const oldest = marks.keys().next();
    if (!oldest.done) marks.delete(oldest.value);
  }

  usePlayHistoryStore.setState((s) => ({ epoch: s.epoch + 1 }));
}

// The last position seen while a sample was actually running. It has to be
// tracked here rather than read at commit time because `stop()` zeroes
// `currentTime` in the same update that clears `isPlaying` — by the time we
// are told playback ended, the position it ended at is already gone.
let liveId: string | null = null;
let liveFraction = 0;

usePlayerStore.subscribe((s, prev) => {
  const id = s.currentAsset?.id ?? null;
  const fraction = s.duration > 0 ? s.currentTime / s.duration : 0;

  // Moving to another sample is the commonest way one is left behind —
  // arrowing down a list never stops anything, it just replaces it.
  if (id !== liveId) {
    commit(liveId, liveFraction);
    liveId = id;
    liveFraction = fraction;
    return;
  }

  if (fraction > 0) liveFraction = fraction;

  // Stop, pause and running off the end all land here.
  if (prev.isPlaying && !s.isPlaying) commit(id, liveFraction);
});
