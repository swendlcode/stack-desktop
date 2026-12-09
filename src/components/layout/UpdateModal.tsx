import { createPortal } from 'react-dom';
import { ArrowUp2, CloseCircle, TickCircle, Warning2 } from '../ui/icons';
import { UpdateActions } from './UpdateActions';
import type { UpdateStage } from '../../hooks/useAppUpdate';

interface UpdateModalProps {
  stage: UpdateStage;
  version: string | null;
  currentVersion: string | null;
  notes: string | null;
  progress: number | null;
  error: string | null;
  onInstall: () => void;
  onRestart: () => void;
  onDismiss: () => void;
  onClose: () => void;
}

/**
 * The update, with room to read it.
 *
 * It used to be one pill in the title bar reading "Update to v1.0.35", which
 * is a line of text whose width is set by a version number nobody controls,
 * sitting in the cell that also holds the folder picker, the theme flip and
 * settings. Narrow the window and it wrapped onto a second line inside a
 * 48px-tall bar. The pill is now a fixed, short control and everything the
 * update has to say happens here instead — including the release notes,
 * which there was never anywhere to show.
 */
export function UpdateModal({
  stage,
  version,
  currentVersion,
  notes,
  progress,
  error,
  onInstall,
  onRestart,
  onDismiss,
  onClose,
}: UpdateModalProps) {
  const pct = progress === null ? null : Math.round(progress * 100);

  const subtitle =
    stage === 'ready'
      ? `Version ${version} is installed`
      : currentVersion && version
        ? `${currentVersion} → ${version}`
        : version
          ? `Version ${version}`
          : 'Stack update';

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Update Stack"
    >
      <div
        className="w-[min(480px,94vw)] overflow-hidden rounded-xl border border-gray-700 bg-stack-black shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header className="flex items-center justify-between border-b border-gray-700/70 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            {stage === 'error' ? (
              <Warning2 size={16} color="var(--color-stack-fire)" variant="Bulk" />
            ) : stage === 'ready' ? (
              <TickCircle size={16} color="var(--color-stack-fire)" variant="Bulk" />
            ) : (
              <ArrowUp2 size={16} color="var(--color-stack-fire)" variant="Bold" />
            )}
            <div>
              <h2 className="text-sm font-semibold text-stack-white">Update Stack</h2>
              <p className="mono text-[11px] text-gray-500">{subtitle}</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded p-1 text-gray-400 hover:bg-gray-800 hover:text-stack-white"
            aria-label="Close"
          >
            <CloseCircle size={18} color="currentColor" variant="Linear" />
          </button>
        </header>

        <div className="flex flex-col gap-4 p-5">
          {stage === 'error' && (
            <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2.5">
              <p className="text-xs font-medium text-red-300">The update did not install.</p>
              {error && (
                <p className="mono mt-1 break-all text-[11px] leading-relaxed text-red-300/70">
                  {error}
                </p>
              )}
            </div>
          )}

          {stage === 'downloading' && (
            <div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-gray-800">
                <div
                  className="h-full rounded-full bg-stack-fire transition-[width] duration-200"
                  // An unknown content length is the manifest not declaring a
                  // size; show the bar part-filled rather than empty, since an
                  // empty bar reads as a stall.
                  style={{ width: pct === null ? '35%' : `${pct}%` }}
                />
              </div>
              <p className="mono mt-2 text-[11px] text-gray-500">
                {pct === null ? 'Downloading…' : `Downloading — ${pct}%`}
              </p>
            </div>
          )}

          {stage === 'ready' && (
            <p className="text-xs leading-relaxed text-gray-400">
              Stack will close and reopen. Anything playing stops; your library and
              settings are untouched.
            </p>
          )}

          {notes && stage !== 'error' && (
            <div className="min-w-0">
              <p className="mb-1.5 text-[10px] uppercase tracking-widest text-gray-500">
                What's new
              </p>
              <div className="max-h-56 overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-gray-700/70 bg-gray-900/60 px-3 py-2.5 text-xs leading-relaxed text-gray-300">
                {notes}
              </div>
            </div>
          )}

          <UpdateActions
            stage={stage}
            onInstall={onInstall}
            onRestart={onRestart}
            onDismiss={onDismiss}
            onClose={onClose}
          />
        </div>
      </div>
    </div>,
    document.body
  );
}
