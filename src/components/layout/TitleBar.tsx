import { useUiStore } from '../../stores/uiStore';
import { useFilterStore } from '../../stores/filterStore';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Setting2, Sun, Moon, HamburgerMenu } from '../ui/icons';
import { FolderPicker } from '../library/FolderPicker';
import { UpdateBadge } from './UpdateBadge';
import { isMacDesktop, MAC_TRAFFIC_LIGHTS_END } from '../../utils/platform';
import { SmartSearch } from '../browser/SmartSearch';
import { useSearch } from '../../hooks/useSearch';
import { settingsService } from '../../services/settingsService';
import { applyTheme, patchCachedSettings } from '../../hooks/useTheme';
import type { Settings } from '../../types';

// The bar pads itself by 16px at `md` and up (px-4). The left cell starts
// there, so it only has to make up the rest of the distance to the far edge
// of the traffic lights, plus a little air. Below `md` the bar pads by 8
// (px-2), so the drawer toggle clears them by that much less.
const MAC_LEFT_INSET = MAC_TRAFFIC_LIGHTS_END - 16 + 8;

export function TitleBar() {
  const activePage = useUiStore((s) => s.activePage);
  const setActivePage = useUiStore((s) => s.setActivePage);
  const toggleMobileNav = useUiStore((s) => s.toggleMobileNav);
  const setPathPrefix = useFilterStore((s) => s.setPathPrefix);
  const [draft, setDraft] = useSearch();
  const qc = useQueryClient();
  const { data: settings } = useQuery<Settings>({
    queryKey: ['settings'],
    queryFn: () => settingsService.getSettings(),
  });
  const theme = settings?.theme === 'light' ? 'light' : 'dark';

  const settingsActive = activePage === 'settings';
  const startWindowDrag = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    // `getCurrentWindow()` throws synchronously outside a Tauri webview, so
    // the promise catch alone does not cover browser mode.
    try {
      getCurrentWindow().startDragging().catch(() => {});
    } catch {
      /* browser mode — the OS window is not ours to move */
    }
  };

  // Optimistic flip: paint instantly via DOM + cache, then persist.
  // The loud caveat is that if persist fails, the next settings refetch will
  // overwrite the cache and revert the toggle — but that's the right outcome
  // (user sees what's actually saved).
  const toggleTheme = () => {
    if (!settings) return;
    const next = theme === 'dark' ? 'light' : 'dark';
    applyTheme(next, settings.accentColor);
    patchCachedSettings(qc, { theme: next });
    settingsService
      .updateSettings({ ...settings, theme: next })
      .then((updated) => qc.setQueryData(['settings'], updated))
      .catch(() => {
        qc.invalidateQueries({ queryKey: ['settings'] });
      });
  };

  return (
    <div className="relative flex h-12 shrink-0 items-center gap-2 border-b border-gray-700 bg-gray-900 px-2 md:grid md:grid-cols-[1fr_auto_1fr] md:gap-3 md:px-4">
      {/* Full-width drag layer under controls (Chrome-style pattern) */}
      <div
        data-tauri-drag-region
        onMouseDown={startWindowDrag}
        className="absolute inset-0 z-0 cursor-default"
      />

      {/* Foreground content sits above drag layer.
          Below `md` this cell carries the drawer toggle; at `md` and up it is
          empty. Either way it is the left column of the grid that centres the
          search box. */}
      <div
        className="pointer-events-none z-10 flex h-full min-w-0 shrink-0 items-center gap-2"
        // On macOS the native window buttons are painted over this cell, so
        // nothing of ours may be drawn before their far edge. Only the drawer
        // toggle is affected now, since the cell is empty at `md` and up — but
        // that toggle sits exactly under them without this, and a click there
        // goes to the window button rather than to us.
        style={isMacDesktop ? { paddingLeft: MAC_LEFT_INSET } : undefined}
      >
        <button
          onClick={toggleMobileNav}
          className="no-drag pointer-events-auto flex h-10 w-10 items-center justify-center rounded-lg text-gray-300 transition-colors hover:bg-gray-800 hover:text-stack-white md:hidden"
          aria-label="Open navigation"
        >
          <HamburgerMenu size={20} color="currentColor" variant="Linear" />
        </button>
      </div>

      {/* Search — fills the row on phones, centred on desktop */}
      <div className="pointer-events-none z-10 flex min-w-0 flex-1 justify-center md:flex-none">
        <SmartSearch
          id="global-search"
          className="no-drag pointer-events-auto w-full md:w-[min(640px,52vw)]"
          value={draft}
          onChange={(next) => {
            setDraft(next);
            setPathPrefix(null);
            if (activePage !== 'browser') setActivePage('browser');
          }}
        />
      </div>

      {/* Add folder + Theme + Settings — right */}
      <div className="pointer-events-none z-10 flex shrink-0 items-center justify-end">
        <div className="no-drag pointer-events-auto flex items-center gap-1 md:gap-3">
          {/* Updates, folder picking and the theme flip all need room the
              phone layout does not have. The first two are desktop-only
              anyway (native dialog / updater plugin), and the theme lives in
              Settings → Appearance, so none of them is lost. */}
          <div className="hidden md:flex md:items-center md:gap-3">
            <UpdateBadge />
            <FolderPicker />
          </div>
          <button
            onClick={toggleTheme}
            disabled={!settings}
            className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-lg text-gray-400 transition-colors hover:bg-gray-800 hover:text-stack-white disabled:opacity-40 md:flex"
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          >
            {theme === 'dark' ? (
              <Sun size={18} color="currentColor" variant="Linear" />
            ) : (
              <Moon size={18} color="currentColor" variant="Linear" />
            )}
          </button>
          <button
            onClick={() =>
              setActivePage(settingsActive ? 'browser' : 'settings')
            }
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg transition-colors md:h-8 md:w-8 ${
              settingsActive
                ? 'bg-stack-fire/10 text-stack-fire'
                : 'text-gray-400 hover:bg-gray-800 hover:text-stack-white'
            }`}
            aria-label="Settings"
            title="Settings"
          >
            <Setting2
              size={18}
              color="currentColor"
              variant={settingsActive ? 'Bulk' : 'Linear'}
            />
          </button>
        </div>
      </div>
    </div>
  );
}
