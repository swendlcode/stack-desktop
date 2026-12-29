import { useEffect, useRef } from 'react';
import { listen } from '@tauri-apps/api/event';
import { useQueryClient } from '@tanstack/react-query';
import { useLibraryStore } from '../stores/libraryStore';
import { assetQueryKeys } from './useAssets';
import { packQueryKeys } from './usePacks';
import { libraryTreeKey } from './useLibraryTree';
import type { ScanProgress } from '../types';
import type { Pack, TreeNode } from '../types';

/** While deletions keep coming, refresh at most this often. */
const DELETE_REFRESH_INTERVAL_MS = 1_000;

/**
 * Listen for backend events and invalidate queries / update stores.
 * Asset-indexed events are debounced so we don't hammer the DB with
 * re-queries on every single file during a large scan.
 */
export function useLibrarySync() {
  const setProgress = useLibraryStore((s) => s.setScanProgress);
  const setExternalDeleteNotice = useLibraryStore((s) => s.setExternalDeleteNotice);
  const queryClient = useQueryClient();
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastStructureInvalidateAtRef = useRef(0);
  const deleteBatchRef = useRef(0);
  const deleteBatchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deleteNoticeClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deleteRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastDeleteRefreshAtRef = useRef(0);

  useEffect(() => {
    const unsubs: Array<Promise<() => void>> = [];

    // Moving or deleting a folder sends one event per file. Refreshing on each
    // refetches the list and the tree every time, and with waveforms still
    // included 1,335 deletions made ~40,000 backend calls and took the webview
    // past 3GB. So the first deletion refreshes at once, and the ones that follow
    // share a refresh per interval. The last one is always covered.
    const refreshAfterDelete = () => {
      if (deleteRefreshTimerRef.current) return; // already due, will include this one
      const refresh = () => {
        deleteRefreshTimerRef.current = null;
        lastDeleteRefreshAtRef.current = Date.now();
        queryClient.invalidateQueries({ queryKey: assetQueryKeys.all });
        queryClient.invalidateQueries({ queryKey: packQueryKeys.all });
        queryClient.invalidateQueries({ queryKey: libraryTreeKey });
      };
      const wait = lastDeleteRefreshAtRef.current + DELETE_REFRESH_INTERVAL_MS - Date.now();
      if (wait <= 0) refresh();
      else deleteRefreshTimerRef.current = setTimeout(refresh, wait);
    };

    // List refreshes leave waveforms alone, so one that failed or came back
    // empty (a file read while it was still being copied, or gone and since
    // restored) needs its own second chance once the library has settled.
    // Reset rather than invalidate: `retryOnMount: false` would keep an
    // off-screen failure from ever being tried again.
    const retryUnreadWaveforms = () => {
      const unread = queryClient.getQueryCache().findAll({
        queryKey: assetQueryKeys.waveforms,
        predicate: ({ state }) =>
          state.status === 'error' ||
          (state.status === 'success' && !(state.data as number[] | undefined)?.length),
      });
      // One by one: resetQueries applies its filter again to pick what to
      // refetch, and by then a reset query no longer matches that predicate.
      for (const { queryKey } of unread) {
        queryClient.resetQueries({ queryKey, exact: true });
      }
    };

    unsubs.push(
      listen<ScanProgress>('stack://scan-progress', (e) => {
        setProgress(e.payload);

        // During active scans, refresh packs/tree on a slower cadence so
        // the Packs page still updates without hammering huge tree queries.
        if (e.payload.isScanning) {
          const now = Date.now();
          if (now - lastStructureInvalidateAtRef.current > 10_000) {
            lastStructureInvalidateAtRef.current = now;
            queryClient.invalidateQueries({ queryKey: packQueryKeys.all });
            queryClient.invalidateQueries({ queryKey: libraryTreeKey });
          }
        }

        // When scanning finishes, do a final full invalidation
        if (!e.payload.isScanning && e.payload.queued === 0 && e.payload.total > 0) {
          if (debounceRef.current) clearTimeout(debounceRef.current);
          queryClient.invalidateQueries({ queryKey: assetQueryKeys.all });
          queryClient.invalidateQueries({ queryKey: packQueryKeys.all });
          queryClient.invalidateQueries({ queryKey: libraryTreeKey });
          retryUnreadWaveforms();
        }
      })
    );

    unsubs.push(
      listen('stack://asset-indexed', () => {
        // Debounce asset list updates; keep structure updates on scan-progress cadence.
        if (debounceRef.current) clearTimeout(debounceRef.current);
        debounceRef.current = setTimeout(() => {
          queryClient.invalidateQueries({ queryKey: assetQueryKeys.all });
          // Pack rows carry asset_count, which climbs as indexing proceeds.
          // Without this the counts stay at whatever they were when the pack
          // row was created — freshly imported packs all read "0 files" until
          // something else happened to invalidate them.
          queryClient.invalidateQueries({ queryKey: packQueryKeys.all });
        }, 2000);
      })
    );

    unsubs.push(
      listen('stack://reconcile-complete', () => {
        if (debounceRef.current) clearTimeout(debounceRef.current);
        queryClient.invalidateQueries({ queryKey: assetQueryKeys.all });
        queryClient.invalidateQueries({ queryKey: packQueryKeys.all });
        queryClient.invalidateQueries({ queryKey: libraryTreeKey });
        retryUnreadWaveforms();
      })
    );

    unsubs.push(
      listen<{ id: string; data: number[] }>('stack://waveform-ready', (e) => {
        // Directly update the waveform cache so the canvas redraws immediately
        queryClient.setQueryData(assetQueryKeys.waveform(e.payload.id), e.payload.data);
      })
    );

    unsubs.push(
      listen<{ id: string; rootPath: string }>('stack://pack-deleted', (e) => {
        // Remove the deleted pack from the packs cache without triggering a refetch
        queryClient.setQueryData<import('../types').Pack[]>(
          packQueryKeys.all,
          (old) => (old ?? []).filter((p) => p.rootPath !== e.payload.rootPath)
        );
        // Remove the corresponding tree node so the sidebar empties immediately
        queryClient.setQueryData<import('../types').TreeNode[]>(
          libraryTreeKey,
          (old) => (old ?? []).filter(
            (node) => !node.path.startsWith(e.payload.rootPath)
          )
        );
        queryClient.invalidateQueries({ queryKey: assetQueryKeys.all });
        queryClient.invalidateQueries({ queryKey: libraryTreeKey });
      })
    );

    unsubs.push(
      listen<{ id: string; path: string; count?: number }>('stack://asset-missing', (e) => {
        const raw = e.payload?.path ?? '';
        const affected = raw.replace(/\\/g, '/').replace(/\/+$/, '');
        if (affected) {
          // Apply immediate optimistic pruning so UI reacts instantly to external deletes.
          // Only what was deleted, never its parents: they still exist, and would
          // stay missing until the batched refresh brings them back.
          queryClient.setQueryData<TreeNode[]>(libraryTreeKey, (old) =>
            (old ?? []).filter((node) => {
              const nodePath = node.path.replace(/\\/g, '/').replace(/\/+$/, '');
              return !(nodePath === affected || nodePath.startsWith(`${affected}/`));
            })
          );
          queryClient.setQueryData<Pack[]>(packQueryKeys.all, (old) =>
            (old ?? []).filter((pack) => {
              const rootPath = pack.rootPath.replace(/\\/g, '/').replace(/\/+$/, '');
              return !(rootPath === affected || rootPath.startsWith(`${affected}/`));
            })
          );
        }

        // Deletions can happen outside the app; refresh quickly so UI stays live.
        refreshAfterDelete();

        deleteBatchRef.current += Math.max(1, Number(e.payload?.count ?? 1));
        if (deleteBatchTimerRef.current) clearTimeout(deleteBatchTimerRef.current);
        deleteBatchTimerRef.current = setTimeout(() => {
          const count = deleteBatchRef.current;
          deleteBatchRef.current = 0;
          setExternalDeleteNotice(
            count === 1 ? '1 file removed externally' : `${count.toLocaleString()} files removed externally`
          );
          if (deleteNoticeClearTimerRef.current) clearTimeout(deleteNoticeClearTimerRef.current);
          deleteNoticeClearTimerRef.current = setTimeout(() => {
            setExternalDeleteNotice(null);
          }, 4500);
        }, 1200);
      })
    );

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      if (deleteBatchTimerRef.current) clearTimeout(deleteBatchTimerRef.current);
      if (deleteNoticeClearTimerRef.current) clearTimeout(deleteNoticeClearTimerRef.current);
      if (deleteRefreshTimerRef.current) clearTimeout(deleteRefreshTimerRef.current);
      deleteRefreshTimerRef.current = null;
      Promise.all(unsubs).then((fns) => fns.forEach((fn) => fn()));
    };
  }, [queryClient, setProgress, setExternalDeleteNotice]);
}
