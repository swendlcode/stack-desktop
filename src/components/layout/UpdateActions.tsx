import { ArrowUp2, Refresh, TickCircle } from '../ui/icons';
import type { UpdateStage } from '../../hooks/useAppUpdate';

const PRIMARY =
  'flex items-center gap-1.5 rounded-md border border-stack-fire/40 bg-stack-fire/10 px-3 py-1.5 text-xs font-medium text-stack-fire transition-colors hover:bg-stack-fire/20';
const GHOST =
  'rounded-md px-3 py-1.5 text-xs text-gray-400 transition-colors hover:text-stack-white';

/** The modal's footer: one row of buttons, different per stage. */
export function UpdateActions({
  stage,
  onInstall,
  onRestart,
  onDismiss,
  onClose,
}: {
  stage: UpdateStage;
  onInstall: () => void;
  onRestart: () => void;
  onDismiss: () => void;
  onClose: () => void;
}) {
  return (
    <div className="flex items-center justify-end gap-2 pt-1">
      {stage === 'available' && (
        <>
          <button onClick={onDismiss} className={GHOST}>
            Not now
          </button>
          <button onClick={onInstall} className={PRIMARY}>
            <ArrowUp2 size={14} color="currentColor" variant="Bold" />
            Download and install
          </button>
        </>
      )}

      {stage === 'downloading' && (
        <button
          disabled
          className="flex items-center gap-1.5 rounded-md border border-gray-700 px-3 py-1.5 text-xs font-medium text-gray-500"
        >
          <Refresh
            size={14}
            color="currentColor"
            variant="Linear"
            className="animate-spin"
          />
          Downloading…
        </button>
      )}

      {stage === 'ready' && (
        <>
          <button onClick={onClose} className={GHOST}>
            Later
          </button>
          <button onClick={onRestart} className={PRIMARY}>
            <TickCircle size={14} color="currentColor" variant="Bold" />
            Restart now
          </button>
        </>
      )}

      {stage === 'error' && (
        <>
          <button onClick={onDismiss} className={GHOST}>
            Dismiss
          </button>
          <button onClick={onInstall} className={PRIMARY}>
            <Refresh size={14} color="currentColor" variant="Linear" />
            Try again
          </button>
        </>
      )}
    </div>
  );
}
