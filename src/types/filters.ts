import type { AssetType, KeyScale } from './asset';

export interface AssetFilters {
  query: string;
  types: AssetType[];
  packIds: string[];
  instruments: string[];
  subtypes: string[];
  /** 'loop' | 'oneshot' — its own dimension, not a subtype. */
  loopTypes: string[];
  genres: string[];
  bpmMin: number | null;
  bpmMax: number | null;
  keys: string[];
  scales: KeyScale[];
  favoritesOnly: boolean;
  tags: string[];
  pathPrefix: string | null;
  /** Several roots OR'd together (the Splice library is one folder per account). */
  pathPrefixes: string[];
  /** Smart tag filters */
  energyLevels: string[];
  textures: string[];
  spaces: string[];
  roles: string[];
}

/**
 * 'modified' is when a DAW project file was last saved; other types fall back
 * to when their row last changed.
 *
 * 'relevance' is bm25 over the FTS index, so it only means anything while
 * there is a query to rank against. It is derived from the search box, never
 * persisted as the resting default.
 */
export type SortField = 'filename' | 'bpm' | 'key' | 'duration' | 'pack' | 'added' | 'mostUsed' | 'mostRecent' | 'modified' | 'random' | 'relevance';
export type SortDirection = 'asc' | 'desc';

export interface SortOptions {
  field: SortField;
  direction: SortDirection;
}

export const DEFAULT_FILTERS: AssetFilters = {
  query: '',
  types: ['sample'],
  packIds: [],
  instruments: [],
  subtypes: [],
  loopTypes: [],
  genres: [],
  bpmMin: null,
  bpmMax: null,
  keys: [],
  scales: [],
  favoritesOnly: false,
  tags: [],
  pathPrefix: null,
  pathPrefixes: [],
  energyLevels: [],
  textures: [],
  spaces: [],
  roles: [],
};

export const DEFAULT_SORT: SortOptions = {
  field: 'mostRecent',
  direction: 'desc',
};
