import { useState } from 'react';
import { ArrowUp2, Refresh, TickCircle, Warning2 } from '../ui/icons';
import { useAppUpdate } from '../../hooks/useAppUpdate';
import { UpdateModal } from './UpdateModal';

/**
 * In-app update control. Downloads in the background while the app stays
 * usable, and only restarts when the user chooses to.
 *
 * The pill is deliberately a fixed, short label — never the version number.
 * It shares the title bar's right-hand cell with the folder picker, the theme
 * flip and settings, and "Update to v1.0.35" wrapped onto a second line
 * inside a 48px bar as soon as the window narrowed. Everything the update has
 * to say lives in the modal now, which also has room for the release notes.
 */
export function UpdateBadge() {
  const {
    stage,
    version,
    currentVersion,
    notes,
    progress,
    error,
    install,
    restart,
  } = useAppUpdate();
  const [dismissed, setDismissed] = useState(false);
  const [open, setOpen] = useState(false);

  if (stage === 'idle' || dismissed) return null;

  const pct = progress === null ? null : Math.round(progress * 100);

  // `whitespace-nowrap` and `shrink-0` are the whole point: this control may
  // be narrowed by its neighbours but must never reflow.
  const shell =
    'no-drag flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-2 py-1 text-xs font-medium transition-colors';
  const fire = `${shell} border-stack-fire/30 bg-stack-fire/10 text-stack-fire hover:bg-stack-fire/20`;
  const red = `${shell} border-red-500/40 bg-red-500/10 text-red-300 hover:bg-red-500/20`;

  const { className, icon, label, hint } =
    stage === 'downloading'
      ? {
          className: fire,
          icon: (
            <Refresh
              size={11}
              color="currentColor"
              variant="Linear"
              className="animate-spin"
            />
          ),
          label: pct === null ? 'Updating' : `${pct}%`,
          hint: `Downloading Stack ${version ?? ''}`.trim(),
        }
      : stage === 'ready'
        ? {
            className: fire,
            icon: <TickCircle size={11} color="currentColor" variant="Bold" />,
            label: 'Restart',
            hint: `Stack ${version ?? ''} is installed — restart to finish`.trim(),
          }
        : stage === 'error'
          ? {
              className: red,
              icon: <Warning2 size={11} color="currentColor" variant="Bulk" />,
              label: 'Failed',
              hint: error ?? 'The update did not install',
            }
          : {
              className: fire,
              icon: <ArrowUp2 size={11} color="currentColor" variant="Bold" />,
              label: 'Update',
              hint: `Stack ${version ?? ''} is available`.trim(),
            };

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className={className}
        title={hint}
        aria-label={hint}
      >
        {icon}
        <span className="mono">{label}</span>
      </button>

      {open && (
        <UpdateModal
          stage={stage}
          version={version}
          currentVersion={currentVersion}
          notes={notes}
          progress={progress}
          error={error}
          onInstall={install}
          onRestart={restart}
          onDismiss={() => {
            setDismissed(true);
            setOpen(false);
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
