import { useCallback, useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Asset } from '../types';
import { assetService } from '../services/assetService';
import { assetQueryKeys } from './useAssets';
import { useLabelStore } from '../stores/labelStore';
import { visibleTags, type Label } from '../utils/labels';

/**
 * The labels an asset carries, and a toggle that writes one through the
 * existing `add_tag` / `remove_tag` commands.
 *
 * A label is a plain user tag, so an asset can carry a tag with no label
 * defined for it (typed by hand in the bulk panel, or left behind by a label
 * that was deleted). Only the known ones are shown as labels.
 */
export function useAssetLabels(asset: Asset) {
  const qc = useQueryClient();
  const labels = useLabelStore((s) => s.labels);

  const applied = useMemo(() => {
    if (labels.length === 0) return [] as Label[];
    const tags = new Set(visibleTags(asset.userTags));
    return labels.filter((l) => tags.has(l.name));
  }, [labels, asset.userTags]);

  const toggle = useCallback(
    async (name: string) => {
      const has = (asset.userTags ?? []).includes(name);
      const nextTags = has
        ? (asset.userTags ?? []).filter((t) => t !== name)
        : [...(asset.userTags ?? []), name];

      // Patch every cached list rather than refetching them. The default sort
      // is "Recently played" and `increment_play_count` rewrites that column
      // on every audition, so a refetch comes back in a different order and
      // the row under the cursor moves — the same trap `toggleFav` documents.
      qc.setQueriesData<{ assets: Asset[]; total: number } | undefined>(
        { queryKey: assetQueryKeys.all },
        (result) => {
          if (!result || !Array.isArray(result.assets)) return result;
          if (!result.assets.some((a) => a.id === asset.id)) return result;
          return {
            ...result,
            assets: result.assets.map((a) =>
              a.id === asset.id ? { ...a, userTags: nextTags } : a,
            ),
          };
        },
      );

      try {
        if (has) await assetService.removeTag(asset.id, name);
        else await assetService.addTag(asset.id, name);
      } finally {
        // Only this asset's own detail row genuinely needs the server.
        qc.invalidateQueries({ queryKey: assetQueryKeys.byId(asset.id) });
      }
    },
    [asset.id, asset.userTags, qc],
  );

  return { labels, applied, toggle };
}
