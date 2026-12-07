use rusqlite::Connection;

use crate::error::Result;

const MIGRATIONS: &[(&str, &str)] = &[
(
    "001_initial",
    r#"
CREATE TABLE IF NOT EXISTS packs (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  root_path    TEXT NOT NULL UNIQUE,
  vendor       TEXT,
  genre        TEXT,
  color        TEXT,
  asset_count  INTEGER DEFAULT 0,
  added_at     INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS assets (
  id            TEXT PRIMARY KEY,
  path          TEXT NOT NULL UNIQUE,
  filename      TEXT NOT NULL,
  extension     TEXT NOT NULL,
  type          TEXT NOT NULL,
  pack_id       TEXT REFERENCES packs(id) ON DELETE SET NULL,

  bpm           REAL,
  key_note      TEXT,
  key_scale     TEXT,
  duration_ms   INTEGER,
  sample_rate   INTEGER,
  channels      INTEGER,
  bit_depth     INTEGER,

  instrument    TEXT,
  subtype       TEXT,
  pack_name     TEXT,

  is_favorite   INTEGER DEFAULT 0,
  user_tags     TEXT DEFAULT '[]',
  play_count    INTEGER DEFAULT 0,
  last_played   INTEGER,
  rating        INTEGER,

  meta          TEXT DEFAULT '{}',

  index_status  TEXT DEFAULT 'pending',
  bpm_source    TEXT,
  key_source    TEXT,

  waveform_data TEXT,

  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  last_seen_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS stacks (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  color      TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS stack_assets (
  stack_id   TEXT REFERENCES stacks(id) ON DELETE CASCADE,
  asset_id   TEXT REFERENCES assets(id) ON DELETE CASCADE,
  position   INTEGER NOT NULL,
  added_at   INTEGER NOT NULL,
  PRIMARY KEY (stack_id, asset_id)
);

CREATE TABLE IF NOT EXISTS watched_folders (
  id         TEXT PRIMARY KEY,
  path       TEXT NOT NULL UNIQUE,
  is_active  INTEGER DEFAULT 1,
  added_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_assets_pack_id    ON assets(pack_id);
CREATE INDEX IF NOT EXISTS idx_assets_type       ON assets(type);
CREATE INDEX IF NOT EXISTS idx_assets_bpm        ON assets(bpm);
CREATE INDEX IF NOT EXISTS idx_assets_key        ON assets(key_note, key_scale);
CREATE INDEX IF NOT EXISTS idx_assets_instrument ON assets(instrument);
CREATE INDEX IF NOT EXISTS idx_assets_favorite   ON assets(is_favorite);
CREATE INDEX IF NOT EXISTS idx_assets_status     ON assets(index_status);
CREATE INDEX IF NOT EXISTS idx_assets_last_seen  ON assets(last_seen_at);

CREATE VIRTUAL TABLE IF NOT EXISTS assets_fts USING fts5(
  id UNINDEXED,
  filename,
  pack_name,
  instrument,
  user_tags
);
"#,
),
(
    "002_clear_empty_waveforms",
    // Clear waveform_data that is NULL, empty array '[]', or empty string so
    // that previously-failed analyses (wrong sample format) are retried.
    "UPDATE assets SET waveform_data = NULL WHERE waveform_data IS NULL OR waveform_data = '[]' OR waveform_data = '';",
),
(
    "003_clear_json_waveforms",
    // Waveform storage migrated from JSON text to base64 binary (6x smaller).
    // Clear all JSON-format waveforms so they are re-generated in the new format
    // on next scan or first view.
    "UPDATE assets SET waveform_data = NULL WHERE waveform_data LIKE '[%';",
),
(
    "004_smart_tags",
    // Add smart tag columns for energy level, texture, space, and role.
    // These are derived from filename analysis during indexing and enable
    // the Smart Filter combinations (Global Tech, Aggressive Color, etc.).
    r#"
ALTER TABLE assets ADD COLUMN energy_level TEXT;
ALTER TABLE assets ADD COLUMN texture      TEXT;
ALTER TABLE assets ADD COLUMN space        TEXT;
ALTER TABLE assets ADD COLUMN role         TEXT;

CREATE INDEX IF NOT EXISTS idx_assets_energy  ON assets(energy_level);
CREATE INDEX IF NOT EXISTS idx_assets_texture ON assets(texture);
CREATE INDEX IF NOT EXISTS idx_assets_space   ON assets(space);
CREATE INDEX IF NOT EXISTS idx_assets_role    ON assets(role);
"#,
),
(
    "005_project_kind",
    // Distinguish sample-pack folders from DAW-project folders. New folders
    // added via add_project_folder write 'project'; existing rows keep 'pack'.
    // packs.project_meta holds JSON parsed from the folder name (title/key/bpm/deadline).
    r#"
ALTER TABLE watched_folders ADD COLUMN kind TEXT NOT NULL DEFAULT 'pack';
ALTER TABLE packs ADD COLUMN kind TEXT NOT NULL DEFAULT 'pack';
ALTER TABLE packs ADD COLUMN project_meta TEXT;

CREATE INDEX IF NOT EXISTS idx_packs_kind   ON packs(kind);
CREATE INDEX IF NOT EXISTS idx_watched_kind ON watched_folders(kind);
"#,
),
(
    "006_assets_path_index",
    // The UNIQUE constraint on assets.path implicitly creates a covering index,
    // but making it explicit guarantees the planner uses it for the hot
    // `path_exists` lookup in indexer.rs (one call per scanned file).
    "CREATE INDEX IF NOT EXISTS idx_assets_path ON assets(path);",
),
(
    "007_clear_lowres_waveforms",
    // Waveform resolution bumped from 200 → 1024 bars. Old cached previews
    // looked pixelated at typical row widths. Clearing forces a re-render
    // on first preview.
    "UPDATE assets SET waveform_data = NULL WHERE waveform_data IS NOT NULL;",
),
(
    "008_content_hash_column",
    // Asset identity moved from content hash to per-path hash: byte-identical
    // files at different paths used to collapse into one row (last writer
    // stole the row's path), and every reconcile re-enqueued the losing copies
    // — a permanent re-index loop on duplicate-heavy libraries. The content
    // hash is kept here as a plain column for duplicate detection.
    r#"
ALTER TABLE assets ADD COLUMN content_hash TEXT;
CREATE INDEX IF NOT EXISTS idx_assets_content_hash ON assets(content_hash);
"#,
),
(
    "009_filename_sort_index",
    // Default browse sort is `filename COLLATE NOCASE`. Without a matching
    // index every page load sorts the whole table through a temp B-tree that
    // carries all 32 projected columns — ~300MB of sorter traffic at 164k
    // rows, growing linearly with library size. With it, ORDER BY walks the
    // index and only the 100 emitted rows are materialized.
    "CREATE INDEX IF NOT EXISTS idx_assets_filename ON assets(filename COLLATE NOCASE);",
),
(
    "010_asset_genre_and_fts",
    // `genre` was detected by path_parser from the first release but never
    // stored, so it could not be filtered or searched. Add the column, and
    // rebuild the FTS index with `subtype` and `genre` so terms like "kick"
    // or "amapiano" are searchable and show up in the fts5vocab term list
    // that powers search suggestions. The rebuild leaves the table empty;
    // `core::genre_backfill` repopulates it (and fills genre) on next launch.
    r#"
ALTER TABLE assets ADD COLUMN genre TEXT;
CREATE INDEX IF NOT EXISTS idx_assets_genre ON assets(genre);

DROP TABLE IF EXISTS assets_fts;
CREATE VIRTUAL TABLE assets_fts USING fts5(
  id UNINDEXED,
  filename,
  pack_name,
  instrument,
  user_tags,
  subtype,
  genre
);
"#,
),
(
    "011_search_vocab",
    // Term list behind search suggestions: every token in the index with the
    // number of rows containing it. Drives autocomplete, "did you mean" and
    // the popular-term chips without a second bookkeeping table. Kept out of
    // 010 so databases that already applied 010 still pick it up.
    "CREATE VIRTUAL TABLE IF NOT EXISTS assets_vocab USING fts5vocab(assets_fts, row);",
),
(
    "012_facet_partial_indexes",
    // The facet counts run one GROUP BY per dimension, each filtered by
    // `index_status != 'missing'`. The plain single-column indexes matched
    // the GROUP BY but not that predicate, so every branch fell back to
    // fetching all 164k table rows to re-check it. Partial indexes carrying
    // the same predicate make each branch covering.
    r#"
CREATE INDEX IF NOT EXISTS idx_assets_live_instrument ON assets(instrument)   WHERE index_status != 'missing';
CREATE INDEX IF NOT EXISTS idx_assets_live_subtype    ON assets(subtype)      WHERE index_status != 'missing';
CREATE INDEX IF NOT EXISTS idx_assets_live_genre      ON assets(genre)        WHERE index_status != 'missing';
CREATE INDEX IF NOT EXISTS idx_assets_live_energy     ON assets(energy_level) WHERE index_status != 'missing';
CREATE INDEX IF NOT EXISTS idx_assets_live_texture    ON assets(texture)      WHERE index_status != 'missing';
CREATE INDEX IF NOT EXISTS idx_assets_live_space      ON assets(space)        WHERE index_status != 'missing';
CREATE INDEX IF NOT EXISTS idx_assets_live_role       ON assets(role)         WHERE index_status != 'missing';
"#,
),
(
    "013_loop_type_column",
    // `subtype` was carrying two unrelated ideas: whether a sample is a loop
    // or a one-shot, and what the sound is (kick, snare, riser). The token
    // scan is first-match-wins, so `KICK_loop_128.wav` resolved to "kick" and
    // the loop signal was thrown away — only 17% of a real 90k library ever
    // got a loop/oneshot value, which made the One-Shots & Loops filter look
    // broken. `loop_type` holds that one distinction on its own.
    r#"
ALTER TABLE assets ADD COLUMN loop_type TEXT;
CREATE INDEX IF NOT EXISTS idx_assets_live_loop_type ON assets(loop_type) WHERE index_status != 'missing';

-- Migration 012's partial indexes are keyed on the facet column alone, so as
-- soon as a type tab is selected (the normal case) the planner preferred
-- idx_assets_type and fell back to a temp B-tree for the GROUP BY: ~35ms per
-- facet branch, and there are eight of them. Leading with `type` lets each
-- branch seek instead -- the instrument branch drops from 34ms to 0.07ms.
CREATE INDEX IF NOT EXISTS idx_facet_type_instrument ON assets(type, instrument)   WHERE index_status != 'missing';
CREATE INDEX IF NOT EXISTS idx_facet_type_subtype    ON assets(type, subtype)      WHERE index_status != 'missing';
CREATE INDEX IF NOT EXISTS idx_facet_type_loop_type  ON assets(type, loop_type)    WHERE index_status != 'missing';
CREATE INDEX IF NOT EXISTS idx_facet_type_genre      ON assets(type, genre)        WHERE index_status != 'missing';
CREATE INDEX IF NOT EXISTS idx_facet_type_energy     ON assets(type, energy_level) WHERE index_status != 'missing';
CREATE INDEX IF NOT EXISTS idx_facet_type_texture    ON assets(type, texture)      WHERE index_status != 'missing';
CREATE INDEX IF NOT EXISTS idx_facet_type_space      ON assets(type, space)        WHERE index_status != 'missing';
CREATE INDEX IF NOT EXISTS idx_facet_type_role       ON assets(type, role)         WHERE index_status != 'missing';
"#,
),
(
    "014_label_indexes",
    // Filtering by label is an EXISTS over json_each(user_tags), and without
    // an index SQLite has to parse the JSON of every candidate row to answer
    // it. Measured on a copy of a 168,887-asset library with 2,800 tagged
    // rows: a type-scoped count under a label filter cost 45ms and an
    // unscoped one 95ms; with the first index below, 4ms and 5ms.
    //
    // The composites are migration 013's lesson again. `build_where` feeds
    // all nine branches of the facet query, and with only the single-column
    // index the planner kept `idx_facet_type_instrument` and went on parsing
    // JSON per candidate: one branch stayed at 40ms, so nine of them is
    // roughly a third of a second every time a label is ticked. Leading with
    // the tagged predicate takes that branch to 2ms. Each index builds in
    // under 100ms on that library.
    //
    // The predicate is spelled exactly as `build_where` emits it, including
    // the `user_tags IS NOT NULL AND user_tags != '[]'` pair, which is there
    // to be matched rather than to be true.
    r#"
CREATE INDEX IF NOT EXISTS idx_assets_tagged ON assets(type) WHERE user_tags IS NOT NULL AND user_tags != '[]' AND index_status != 'missing';

CREATE INDEX IF NOT EXISTS idx_facet_tagged_instrument ON assets(type, instrument)   WHERE user_tags IS NOT NULL AND user_tags != '[]' AND index_status != 'missing';
CREATE INDEX IF NOT EXISTS idx_facet_tagged_subtype    ON assets(type, subtype)      WHERE user_tags IS NOT NULL AND user_tags != '[]' AND index_status != 'missing';
CREATE INDEX IF NOT EXISTS idx_facet_tagged_loop_type  ON assets(type, loop_type)    WHERE user_tags IS NOT NULL AND user_tags != '[]' AND index_status != 'missing';
CREATE INDEX IF NOT EXISTS idx_facet_tagged_genre      ON assets(type, genre)        WHERE user_tags IS NOT NULL AND user_tags != '[]' AND index_status != 'missing';
CREATE INDEX IF NOT EXISTS idx_facet_tagged_energy     ON assets(type, energy_level) WHERE user_tags IS NOT NULL AND user_tags != '[]' AND index_status != 'missing';
CREATE INDEX IF NOT EXISTS idx_facet_tagged_texture    ON assets(type, texture)      WHERE user_tags IS NOT NULL AND user_tags != '[]' AND index_status != 'missing';
CREATE INDEX IF NOT EXISTS idx_facet_tagged_space      ON assets(type, space)        WHERE user_tags IS NOT NULL AND user_tags != '[]' AND index_status != 'missing';
CREATE INDEX IF NOT EXISTS idx_facet_tagged_role       ON assets(type, role)         WHERE user_tags IS NOT NULL AND user_tags != '[]' AND index_status != 'missing';
"#,
),
];

pub fn run(conn: &mut Connection) -> Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            name TEXT PRIMARY KEY,
            applied_at INTEGER NOT NULL
        );",
    )?;

    for (name, sql) in MIGRATIONS {
        let already_applied: bool = conn
            .query_row(
                "SELECT 1 FROM schema_migrations WHERE name = ?1",
                [name],
                |_| Ok(true),
            )
            .unwrap_or(false);

        if already_applied {
            continue;
        }

        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.execute(
            "INSERT INTO schema_migrations (name, applied_at) VALUES (?1, strftime('%s','now'))",
            [name],
        )?;
        tx.commit()?;
        tracing::info!("applied migration: {}", name);
    }

    Ok(())
}
