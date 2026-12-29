import { create } from 'zustand';
import type { AssetFilters, AssetType, KeyScale, SortOptions } from '../types';
import { DEFAULT_FILTERS, DEFAULT_SORT } from '../types';

interface FilterStore {
  filters: AssetFilters;
  sort: SortOptions;
  /**
   * The sort that was in force before a search took over with relevance, so
   * clearing the box puts the list back the way the user left it. Not
   * persisted: it only has a meaning for as long as the search does.
   */
  sortBeforeSearch: SortOptions | null;
  setQuery: (query: string) => void;
  setBpmRange: (min: number | null, max: number | null) => void;
  toggleType: (type: AssetType) => void;
  setTypes: (types: AssetType[]) => void;
  togglePack: (id: string) => void;
  setPackIds: (ids: string[]) => void;
  toggleKey: (key: string) => void;
  toggleScale: (scale: KeyScale) => void;
  clearKeys: () => void;
  clearScales: () => void;
  clearInstruments: () => void;
  toggleInstrument: (instrument: string) => void;
  toggleSubtype: (subtype: string) => void;
  setSubtypes: (subtypes: string[]) => void;
  setLoopTypes: (loopTypes: string[]) => void;
  toggleGenre: (genre: string) => void;
  clearGenres: () => void;
  toggleFavoritesOnly: () => void;
  toggleTag: (tag: string) => void;
  clearTags: () => void;
  setPathPrefix: (prefix: string | null) => void;
  setPathPrefixes: (prefixes: string[]) => void;
  setSort: (sort: SortOptions) => void;
  resetFilters: () => void;
  // Smart tag toggles
  toggleEnergyLevel: (level: string) => void;
  toggleTexture: (texture: string) => void;
  toggleSpace: (space: string) => void;
  toggleRole: (role: string) => void;
  // Smart combo presets
  applySmartCombo: (combo: SmartCombo) => void;
}

export type SmartCombo =
  | 'global_tech'
  | 'aggressive_color'
  | 'retro_tape'
  | 'transitional_impact'
  | 'rhythm_construction';

function toggle<T>(list: T[], item: T): T[] {
  return list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
}

const SORT_KEY = 'stack:sort';

function loadSort(): SortOptions {
  try {
    const raw = localStorage.getItem(SORT_KEY);
    if (!raw) return DEFAULT_SORT;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed.field === 'string' &&
      (parsed.direction === 'asc' || parsed.direction === 'desc')
    ) {
      // Never resurrect shuffle across launches — it's a one-shot gesture.
      // Relevance is the same kind of thing: the app always starts with an
      // empty box, and a relevance sort with no query ranks nothing.
      // 'modified' belongs to the project views, not to the page the app opens on.
      if (parsed.field === 'modified') return DEFAULT_SORT;
      if (parsed.field === 'random' || parsed.field === 'relevance') return DEFAULT_SORT;
      return parsed as SortOptions;
    }
  } catch {}
  return DEFAULT_SORT;
}

function saveSort(sort: SortOptions) {
  try {
    localStorage.setItem(SORT_KEY, JSON.stringify(sort));
  } catch {}
}

const RELEVANCE_SORT: SortOptions = { field: 'relevance', direction: 'desc' };

export const useFilterStore = create<FilterStore>((set) => ({
  filters: DEFAULT_FILTERS,
  sort: loadSort(),
  sortBeforeSearch: null,

  // A new search starts from a clean slate. Leaving BPM, key, instrument and
  // the rest in place meant a search silently ran inside whatever was set
  // before, and returned nothing with no visible reason why. The view's own
  // context survives: which tab you are on (`types`), where you are scoped
  // (`pathPrefix`/`pathPrefixes`) and which pack you picked.
  // Relevance rides on the same branch, for the same reason: with a query in
  // the box, "most relevant" is what the list is for, and `last_played` is
  // NULL for most of the library, so the old default left every result in one
  // tied block ordered by id. Emptying the box hands the list back to whatever
  // sort was in force before.
  setQuery: (query) =>
    set((s) => {
      const next = query.trim();
      if (next === '') {
        const restored =
          s.sort.field === 'relevance' ? s.sortBeforeSearch ?? DEFAULT_SORT : s.sort;
        return {
          filters: { ...s.filters, query },
          sort: restored,
          sortBeforeSearch: null,
        };
      }
      if (next === s.filters.query.trim()) {
        return { filters: { ...s.filters, query } };
      }
      return {
        filters: {
          ...DEFAULT_FILTERS,
          query,
          types: s.filters.types,
          packIds: s.filters.packIds,
          pathPrefix: s.filters.pathPrefix,
          pathPrefixes: s.filters.pathPrefixes,
        },
        sort: RELEVANCE_SORT,
        sortBeforeSearch: s.sort.field === 'relevance' ? s.sortBeforeSearch : s.sort,
      };
    }),

  setBpmRange: (bpmMin, bpmMax) =>
    set((s) => ({ filters: { ...s.filters, bpmMin, bpmMax } })),

  toggleType: (type) =>
    set((s) => ({ filters: { ...s.filters, types: toggle(s.filters.types, type) } })),

  setTypes: (types) =>
    set((s) => ({ filters: { ...s.filters, types } })),

  togglePack: (id) =>
    set((s) => ({
      filters: { ...s.filters, packIds: toggle(s.filters.packIds, id) },
    })),

  setPackIds: (packIds) => set((s) => ({ filters: { ...s.filters, packIds } })),

  toggleKey: (key) =>
    set((s) => ({ filters: { ...s.filters, keys: toggle(s.filters.keys, key) } })),

  toggleScale: (scale) =>
    set((s) => ({
      filters: { ...s.filters, scales: toggle(s.filters.scales, scale) },
    })),

  clearKeys: () => set((s) => ({ filters: { ...s.filters, keys: [] } })),
  clearScales: () => set((s) => ({ filters: { ...s.filters, scales: [] } })),
  clearInstruments: () => set((s) => ({ filters: { ...s.filters, instruments: [] } })),

  toggleGenre: (genre) =>
    set((s) => ({ filters: { ...s.filters, genres: toggle(s.filters.genres, genre) } })),

  clearGenres: () => set((s) => ({ filters: { ...s.filters, genres: [] } })),

  toggleInstrument: (instrument) =>
    set((s) => ({
      filters: {
        ...s.filters,
        instruments: toggle(s.filters.instruments, instrument),
      },
    })),

  setSubtypes: (subtypes) => set((s) => ({ filters: { ...s.filters, subtypes } })),

  setLoopTypes: (loopTypes) => set((s) => ({ filters: { ...s.filters, loopTypes } })),

  toggleSubtype: (subtype) =>
    set((s) => ({
      filters: {
        ...s.filters,
        subtypes: toggle(s.filters.subtypes, subtype),
      },
    })),

  toggleFavoritesOnly: () =>
    set((s) => ({
      filters: { ...s.filters, favoritesOnly: !s.filters.favoritesOnly },
    })),

  toggleTag: (tag) =>
    set((s) => ({ filters: { ...s.filters, tags: toggle(s.filters.tags, tag) } })),

  clearTags: () => set((s) => ({ filters: { ...s.filters, tags: [] } })),

  setPathPrefix: (pathPrefix) =>
    set((s) => ({ filters: { ...s.filters, pathPrefix } })),

  setPathPrefixes: (pathPrefixes) =>
    set((s) => ({ filters: { ...s.filters, pathPrefixes } })),

  setSort: (sort) => {
    saveSort(sort);
    set({ sort });
  },
  // `pathPrefixes` is the page's scope, not one of the user's filters — the
  // Splice view would fall back to the whole library on "Clear all" if this
  // dropped it. The page that set it clears it when it unmounts.
  resetFilters: () =>
    set((s) => ({
      filters: { ...DEFAULT_FILTERS, pathPrefixes: s.filters.pathPrefixes },
      // Clearing the filters clears the query with them, so a relevance sort
      // would be left ranking against nothing.
      sort: s.sort.field === 'relevance' ? s.sortBeforeSearch ?? DEFAULT_SORT : s.sort,
      sortBeforeSearch: null,
    })),

  toggleEnergyLevel: (level) =>
    set((s) => ({
      filters: { ...s.filters, energyLevels: toggle(s.filters.energyLevels, level) },
    })),

  toggleTexture: (texture) =>
    set((s) => ({
      filters: { ...s.filters, textures: toggle(s.filters.textures, texture) },
    })),

  toggleSpace: (space) =>
    set((s) => ({
      filters: { ...s.filters, spaces: toggle(s.filters.spaces, space) },
    })),

  toggleRole: (role) =>
    set((s) => ({
      filters: { ...s.filters, roles: toggle(s.filters.roles, role) },
    })),

  applySmartCombo: (combo) =>
    set(() => {
      const base = { ...DEFAULT_FILTERS };
      switch (combo) {
        case 'global_tech':
          // World melodies + House groove: ethnic instruments, 122–126 BPM
          return { filters: { ...base, bpmMin: 122, bpmMax: 126, instruments: ['ethnic', 'drum'], textures: ['organic'] } };
        case 'aggressive_color':
          // Future Bass + Dubstep Glitch: high energy, synthetic, glitch/bass subtypes
          return { filters: { ...base, energyLevels: ['high'], textures: ['synthetic'], subtypes: ['glitch', 'wobble', 'bass'] } };
        case 'retro_tape':
          // Warm/nostalgic: organic texture, wet space, vocal/keys instruments
          return { filters: { ...base, textures: ['organic'], spaces: ['wet'], instruments: ['vocal', 'keys', 'piano'] } };
        case 'transitional_impact':
          // Risers + tonal downlifters: FX instrument, riser/downlifter subtypes
          return { filters: { ...base, instruments: ['fx'], subtypes: ['riser', 'downlifter', 'uplifter', 'sweep', 'transition'] } };
        case 'rhythm_construction':
          // Build-up kit: drum fills + buildups at 128 or 150 BPM
          return { filters: { ...base, instruments: ['drum'], subtypes: ['fill', 'buildup', 'riser'], bpmMin: 125, bpmMax: 152 } };
        default:
          return { filters: base };
      }
    }),
}));
