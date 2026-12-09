import { usePlayerStore } from '../../stores/playerStore';
import { useStackDropZoneStore } from '../../stores/stackDropZoneStore';
import { dragService } from '../../services/dragService';
import { PackCover } from '../asset/PackCover';

/**
 * The sample you are auditioning, in the title bar, as a drag handle and
 * nothing else.
 *
 * The asset row and the player bar are both drag sources already, and neither
 * is always reachable. The list is virtualized, so the row stops existing the
 * moment you scroll away from what you are hearing; the player bar is at the
 * far bottom of the window, under the editor dock when that is open. The
 * title bar is the one strip on screen in every view, on every page, at every
 * window size.
 *
 * It carries no buttons on purpose. Copying a path is already one click away
 * in the player bar and in the details panel; what is missing here is the
 * gesture, not another control.
 */
export function NowPlayingChip() {
  const currentAsset = usePlayerStore((s) => s.currentAsset);
  if (!currentAsset) return null;

  // Same derivation as the player bar: the pack root is the containing
  // folder, which is what the drag icon is resolved from.
  const parts = currentAsset.path.replace(/\\/g, '/').split('/');
  parts.pop();
  const packRoot = parts.join('/') || null;

  const label =
    currentAsset.type === 'preset'
      ? currentAsset.filename.replace(/\.[^.]+$/, '')
      : currentAsset.filename;

  return (
    <div
      draggable
      onDragStart={(e) => {
        // Hand the drag to the OS instead of the webview — the same path the
        // rows take, so a DAW receives a real file reference rather than a
        // string it cannot open.
        e.preventDefault();
        useStackDropZoneStore.getState().setDraggingAssets([currentAsset]);
        dragService
          .startFileDrag([currentAsset.path], { packRoot })
          .catch((err) => console.error('drag-out failed', err));
      }}
      title={`${label} — drag to your DAW`}
      aria-label={`${label} — drag to your DAW`}
      className="no-drag pointer-events-auto hidden min-w-0 max-w-[15rem] cursor-grab select-none items-center gap-2 rounded-md border border-gray-700 bg-gray-800/60 py-1 pl-1 pr-2.5 transition-colors hover:border-stack-fire/50 active:cursor-grabbing md:flex"
    >
      <div className="shrink-0">
        <PackCover
          packRoot={packRoot}
          packName={currentAsset.packName ?? null}
          size={22}
        />
      </div>
      <span className="truncate text-xs text-gray-300">{label}</span>
    </div>
  );
}
