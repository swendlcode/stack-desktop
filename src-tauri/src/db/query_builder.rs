use rusqlite::types::Value;
use std::sync::Mutex;

use super::fts_match;
use crate::models::{AssetFilters, SortOptions};
use crate::search::QueryProcessor;

pub struct AssetQuery {
    pub sql: String,
    pub params: Vec<Value>,
}

// Global query processor instance (thread-safe)
lazy_static::lazy_static! {
    static ref QUERY_PROCESSOR: Mutex<QueryProcessor> = Mutex::new(QueryProcessor::new());
}

/// Build a parameterized SELECT for the assets table based on filters + sort + pagination.
pub fn build_search(filters: &AssetFilters, sort: &SortOptions, limit: i64, offset: i64) -> AssetQuery {
    // Relevance is the one sort that cannot be a column. `bm25()` is callable
    // only inside the FTS query itself, and the text predicate `build_where`
    // writes is a subquery, which an outer ORDER BY cannot reach into. So a
    // ranked search carries the score out through a CTE and joins it, and
    // `build_where` drops its text clause — the join does that work instead.
    let ranked = if sort.field == "relevance" {
        match_expression(filters)
    } else {
        None
    };

    let (where_sql, where_params) = build_where_with(
        filters,
        if ranked.is_some() { TextMode::Ranked } else { TextMode::Subquery },
    );

    let mut sql = String::new();
    let mut params: Vec<Value> = Vec::new();
    if let Some(expr) = &ranked {
        sql.push_str(&ranking_cte());
        // The CTE's placeholder comes first in the statement, so its value has
        // to be bound ahead of anything build_where produced. The other order
        // does not fail loudly — it binds a BPM or a path prefix into the
        // MATCH slot and quietly returns the wrong rows.
        params.push(Value::Text(expr.clone()));
    }
    params.extend(where_params);

    sql.push_str(&select_clause(ranked.is_some(), &where_sql));
    sql.push_str(&order_clause(sort, ranked.is_some()));
    params.push(Value::Integer(limit));
    params.push(Value::Integer(offset));

    AssetQuery { sql, params }
}

/// The CTE that carries a bm25 score out of the FTS query so the outer
/// ORDER BY can reach it.
///
/// It projects only `id` and `fts_rank`. Joining `assets_fts` directly would
/// be shorter and wrong: that also exposes filename, pack_name, instrument,
/// user_tags, subtype and genre, every one of which `build_where` names
/// unqualified, and each collision is an "ambiguous column name" at runtime
/// rather than a compile error.
fn ranking_cte() -> String {
    format!(
        "WITH matches AS (SELECT id, bm25(assets_fts, {}) AS fts_rank \
         FROM assets_fts WHERE assets_fts MATCH ?) ",
        fts_match::BM25_WEIGHTS
    )
}

/// The projection and FROM. `waveform_data` is intentionally projected as
/// NULL — it's a large base64 blob the grid never reads. The detail view
/// fetches it lazily via get_waveform / useWaveformData (cached client-side
/// with staleTime: Infinity). Keeping the slot as NULL preserves column
/// indices for row_to_asset.
///
/// `id` is the only name the ranking CTE makes ambiguous, so it is the only
/// one qualified.
fn select_clause(ranked: bool, where_sql: &str) -> String {
    format!(
        "SELECT {}, path, filename, extension, type, pack_id, pack_name, \
         bpm, key_note, key_scale, duration_ms, sample_rate, channels, bit_depth, \
         instrument, subtype, loop_type, is_favorite, user_tags, play_count, last_played, rating, \
         meta, index_status, bpm_source, key_source, NULL AS waveform_data, \
         energy_level, texture, space, role, \
         created_at, updated_at, genre \
         {} WHERE 1=1{}",
        if ranked { "assets.id" } else { "id" },
        if ranked {
            "FROM assets JOIN matches ON matches.id = assets.id"
        } else {
            "FROM assets"
        },
        where_sql
    )
}

fn order_clause(sort: &SortOptions, ranked: bool) -> String {
    if sort.field == "random" {
        return " ORDER BY RANDOM() LIMIT ? OFFSET ?".to_string();
    }

    if ranked {
        // bm25 scores are negative and smallest-is-best, so "most relevant
        // first" — the direction the UI calls desc — is ASC on the rank.
        let direction = if sort.direction.eq_ignore_ascii_case("desc") { "ASC" } else { "DESC" };
        return format!(
            " ORDER BY matches.fts_rank {}, assets.id ASC LIMIT ? OFFSET ?",
            direction
        );
    }

    let order_col = match sort.field.as_str() {
        "filename" => "filename COLLATE NOCASE",
        "bpm" => "bpm",
        "key" => "key_note",
        "duration" => "duration_ms",
        "pack" => "pack_name COLLATE NOCASE",
        "added" => "created_at",
        // When a project was last saved lives in its metadata; `updated_at` is
        // only when Stack last wrote the row.
        "modified" => {
            "COALESCE(CASE WHEN json_valid(meta) THEN json_extract(meta, '$.lastModified') END, updated_at)"
        }
        "mostUsed" => "play_count",
        "mostRecent" => "last_played",
        // A relevance sort that reached here has no MATCH expression to rank
        // by — an empty box, or a query that was all punctuation. Falling back
        // to the ordinary default beats ordering by nothing: the sort is
        // chosen by the presence of a query, and a stale one outlives it by a
        // debounce tick every time the box is cleared.
        "relevance" => "last_played",
        _ => "filename COLLATE NOCASE",
    };
    let direction = if sort.direction.eq_ignore_ascii_case("desc") { "DESC" } else { "ASC" };
    // `id` is the tiebreaker, and it is not decoration. Every sort column
    // here has ties, and the default one is the worst of them: ordering by
    // `last_played` leaves every sample that has never been played in a
    // single NULL group — most of the library. Without a second term
    // SQLite is free to return a tied group in whatever order the scan
    // happens to produce, and that order changes whenever a row is
    // rewritten. Favouriting a sample is such a rewrite, so the list came
    // back reshuffled and the row the user had just clicked was somewhere
    // else, or on another page entirely: "I clicked Favorite and it
    // disappeared".
    //
    // It costs nothing to prevent. SQLite satisfies the leading term from
    // its index and only sorts within each tied block, so the paging stays
    // on the same indexes it used before.
    format!(" ORDER BY {} {}, id ASC LIMIT ? OFFSET ?", order_col, direction)
}

/// Build a COUNT(*) query with the same filters (no sort/pagination).
pub fn build_count(filters: &AssetFilters) -> AssetQuery {
    let (where_sql, params) = build_where(filters);
    let sql = format!("SELECT COUNT(*) FROM assets WHERE 1=1{}", where_sql);
    AssetQuery { sql, params }
}

/// Build a single UNION ALL query that returns counts for all six facets in one round-trip.
/// Each branch ignores its own filter so all options remain visible while other
/// active filters (query, type, pack, BPM, key…) still narrow the counts.
///
/// Result rows: (facet TEXT, value TEXT, count INTEGER), where `facet` is one of
/// "instrument" | "subtype" | "energy" | "texture" | "space" | "role".
/// The repository demultiplexes on `facet` to populate FacetCounts.
/// Subtype values that name a *sound* and so belong in the flat Instrument
/// list, as opposed to those naming an arrangement role (`hook`, `drop`,
/// `fill`, `melody`) or a character (`wet`, `punchy`, `tight`), which would
/// turn the Instrument list back into the junk drawer issue #11 reported.
///
/// These are compile-time literals, never user input, so they are inlined
/// into the SQL rather than bound — it keeps the facet query's parameter
/// ordering readable.
const SOUND_SUBTYPES: &[&str] = &[
    "kick", "snare", "hihat", "clap", "tom", "percussion", "crash", "ride",
    "cymbal", "shaker", "tambourine", "rimshot", "snap", "808", "sub_bass",
    "riser", "downlifter", "uplifter", "impact", "sweep", "noise", "foley",
    "texture", "ambience", "glitch", "stab", "chord", "lead", "pluck", "arp",
    "pad", "male_vocal", "female_vocal", "chant", "shout", "adlib", "tops",
];

fn sound_subtype_list() -> String {
    SOUND_SUBTYPES
        .iter()
        .map(|s| format!("'{}'", s))
        .collect::<Vec<_>>()
        .join(",")
}

pub fn build_facet_counts(filters: &AssetFilters) -> AssetQuery {
    // Each branch needs the where-clause built with its own filter excluded.
    let (w_inst, p_inst) = build_where(&AssetFilters { instruments: vec![], ..filters.clone() });
    // The flattened half of the Instrument facet is filtered by the same
    // exclusion as the first half — both are the Instrument dimension.
    let (w_inst_sub, p_inst_sub) = build_where(&AssetFilters { instruments: vec![], ..filters.clone() });
    let (w_sub, p_sub) = build_where(&AssetFilters { subtypes: vec![], ..filters.clone() });
    let (w_genre, p_genre) = build_where(&AssetFilters { genres: vec![], ..filters.clone() });
    let (w_energy, p_energy) = build_where(&AssetFilters { energy_levels: vec![], ..filters.clone() });
    let (w_texture, p_texture) = build_where(&AssetFilters { textures: vec![], ..filters.clone() });
    let (w_space, p_space) = build_where(&AssetFilters { spaces: vec![], ..filters.clone() });
    let (w_role, p_role) = build_where(&AssetFilters { roles: vec![], ..filters.clone() });
    let (w_loop, p_loop) = build_where(&AssetFilters { loop_types: vec![], ..filters.clone() });

    let sounds = sound_subtype_list();
    let sql = format!(
        "SELECT 'instrument' AS facet, instrument AS value, COUNT(*) AS cnt FROM assets \
         WHERE 1=1{} AND instrument IS NOT NULL AND instrument != '' GROUP BY instrument \
         UNION ALL \
         SELECT 'instrument', subtype, COUNT(*) FROM assets \
         WHERE 1=1{} AND subtype IN ({sounds}) GROUP BY subtype \
         UNION ALL \
         SELECT 'subtype', subtype, COUNT(*) FROM assets \
         WHERE 1=1{} AND subtype IS NOT NULL AND subtype != '' GROUP BY subtype \
         UNION ALL \
         SELECT 'genre', genre, COUNT(*) FROM assets \
         WHERE 1=1{} AND genre IS NOT NULL AND genre != '' GROUP BY genre \
         UNION ALL \
         SELECT 'energy', energy_level, COUNT(*) FROM assets \
         WHERE 1=1{} AND energy_level IS NOT NULL AND energy_level != '' GROUP BY energy_level \
         UNION ALL \
         SELECT 'texture', texture, COUNT(*) FROM assets \
         WHERE 1=1{} AND texture IS NOT NULL AND texture != '' GROUP BY texture \
         UNION ALL \
         SELECT 'space', space, COUNT(*) FROM assets \
         WHERE 1=1{} AND space IS NOT NULL AND space != '' GROUP BY space \
         UNION ALL \
         SELECT 'role', role, COUNT(*) FROM assets \
         WHERE 1=1{} AND role IS NOT NULL AND role != '' GROUP BY role \
         UNION ALL \
         SELECT 'loop_type', loop_type, COUNT(*) FROM assets \
         WHERE 1=1{} AND loop_type IS NOT NULL AND loop_type != '' GROUP BY loop_type",
        w_inst, w_inst_sub, w_sub, w_genre, w_energy, w_texture, w_space, w_role, w_loop
    );

    // Concatenate params in the same order the WHERE clauses appear in the SQL.
    let mut params = Vec::with_capacity(
        p_inst.len()
            + p_inst_sub.len()
            + p_sub.len()
            + p_genre.len()
            + p_energy.len()
            + p_texture.len()
            + p_space.len()
            + p_role.len()
            + p_loop.len(),
    );
    params.extend(p_inst);
    params.extend(p_inst_sub);
    params.extend(p_sub);
    params.extend(p_genre);
    params.extend(p_energy);
    params.extend(p_texture);
    params.extend(p_space);
    params.extend(p_role);
    params.extend(p_loop);

    AssetQuery { sql, params }
}

/// The query variants a filter set searches on: the normalised query plus its
/// synonyms, with any quoted phrases lifted out first.
///
/// Normalisation + synonyms only. Fuzzy variants used to be folded in here,
/// matched against a hardcoded 28-word list, and they rewrote the user's query
/// into other words: "crowd" became `(chord*) OR (cold*) OR (crowd*)` — 1,212
/// rows instead of 119, most of them chords. A single character was worse: "c"
/// expanded to nine terms including `c*` and scanned 41k rows in 245ms, on
/// every keystroke. Typo tolerance belongs in `search::suggestions`, which
/// offers corrections from `assets_vocab` — words that are actually in this
/// library — rather than silently answering a different question.
///
/// Phrases skip the processor entirely, so `"vocal chop"` does not also match
/// vox. Asking for the exact words is the point of quoting them.
fn query_variants(bare: &str) -> Vec<String> {
    if bare.trim().is_empty() {
        return Vec::new();
    }
    let processed = {
        let mut processor = QUERY_PROCESSOR.lock().unwrap();
        processor.process_query(bare, &[])
    };

    let mut variants = vec![processed.normalized.clone()];
    variants.extend(processed.expanded_terms);
    variants.sort();
    variants.dedup();
    variants.retain(|q| !q.trim().is_empty());
    if variants.is_empty() {
        variants.push(bare.to_string());
    }
    variants
}

/// The FTS5 MATCH expression for a filter set, or None when the query has no
/// indexable tokens at all. Both the subquery predicate and the ranking CTE
/// derive it here, so a phrase can never make the header count disagree with
/// the rows underneath it.
fn match_expression(filters: &AssetFilters) -> Option<String> {
    if filters.query.trim().is_empty() {
        return None;
    }
    let (phrases, bare) = fts_match::split_phrases(&filters.query);
    fts_match::build_match_expression(&phrases, &query_variants(&bare))
}

/// Whether the text part of the query is a predicate on `assets` or has
/// already been answered by a join.
#[derive(Clone, Copy, PartialEq)]
enum TextMode {
    /// `AND id IN (SELECT id FROM assets_fts WHERE … MATCH ?)` — the shape
    /// every count and facet branch uses.
    Subquery,
    /// Nothing: `build_search`'s ranked path has the MATCH in a CTE joined to
    /// `assets`, which restricts the rows already. Emitting the predicate here
    /// as well would bind the same expression twice and gain nothing.
    Ranked,
}

fn build_where(filters: &AssetFilters) -> (String, Vec<Value>) {
    build_where_with(filters, TextMode::Subquery)
}

fn build_where_with(filters: &AssetFilters, text: TextMode) -> (String, Vec<Value>) {
    let mut sql = String::new();
    let mut params: Vec<Value> = Vec::new();

    if !filters.query.trim().is_empty() && text == TextMode::Subquery {
        // Preferred path: the FTS5 index (filename/pack_name/instrument/
        // user_tags). Prefix-matching per token, synonym variants OR'd.
        // A `%term%` LIKE chain cannot use any index and full-scans the
        // assets table once per variant — measured 30-200x slower than
        // MATCH on a 133k-row library.
        if let Some(match_expr) = match_expression(filters) {
            sql.push_str(" AND id IN (SELECT id FROM assets_fts WHERE assets_fts MATCH ?)");
            params.push(Value::Text(match_expr));
        } else {
            // Fallback (query had no indexable tokens, e.g. all punctuation):
            // the original LIKE scan.
            let (_, bare) = fts_match::split_phrases(&filters.query);
            let mut all_queries = query_variants(&bare);
            if all_queries.is_empty() {
                all_queries.push(filters.query.clone());
            }

            let mut search_conditions = Vec::new();
            for query in all_queries {
                search_conditions.push(
                    "(filename LIKE ? OR pack_name LIKE ? OR instrument LIKE ?)".to_string(),
                );
                let pattern = format!("%{}%", query);
                params.push(Value::Text(pattern.clone()));
                params.push(Value::Text(pattern.clone()));
                params.push(Value::Text(pattern));
            }

            if !search_conditions.is_empty() {
                sql.push_str(&format!(" AND ({})", search_conditions.join(" OR ")));
            }
        }
    }

    if !filters.types.is_empty() {
        let placeholders = vec!["?"; filters.types.len()].join(",");
        sql.push_str(&format!(" AND type IN ({})", placeholders));
        for t in &filters.types {
            params.push(Value::Text(t.clone()));
        }
    }

    if !filters.pack_ids.is_empty() {
        let placeholders = vec!["?"; filters.pack_ids.len()].join(",");
        sql.push_str(&format!(" AND pack_id IN ({})", placeholders));
        for p in &filters.pack_ids {
            params.push(Value::Text(p.clone()));
        }
    }

    if !filters.instruments.is_empty() {
        // The Instrument list is flat: it offers both the broad families
        // (drum, bass, vocal) and the specific sounds under them (kick, snare,
        // hihat), because a list that only said "drum" gave no way to ask for
        // kicks. The columns stay hierarchical, so picking "Drums" still
        // includes every kick — only the facet is flattened.
        let placeholders = vec!["?"; filters.instruments.len()].join(",");
        sql.push_str(&format!(
            " AND (instrument IN ({0}) OR subtype IN ({0}))",
            placeholders
        ));
        for _ in 0..2 {
            for v in &filters.instruments {
                params.push(Value::Text(v.clone()));
            }
        }
    }

    if !filters.genres.is_empty() {
        let placeholders = vec!["?"; filters.genres.len()].join(",");
        sql.push_str(&format!(" AND genre IN ({})", placeholders));
        for g in &filters.genres {
            params.push(Value::Text(g.clone()));
        }
    }

    if !filters.loop_types.is_empty() {
        let placeholders = vec!["?"; filters.loop_types.len()].join(",");
        sql.push_str(&format!(" AND loop_type IN ({})", placeholders));
        for t in &filters.loop_types {
            params.push(Value::Text(t.clone()));
        }
    }

    if !filters.subtypes.is_empty() {
        let placeholders = vec!["?"; filters.subtypes.len()].join(",");
        sql.push_str(&format!(" AND subtype IN ({})", placeholders));
        for s in &filters.subtypes {
            params.push(Value::Text(s.clone()));
        }
    }

    if let Some(min) = filters.bpm_min {
        sql.push_str(" AND bpm >= ?");
        params.push(Value::Real(min as f64));
    }

    if let Some(max) = filters.bpm_max {
        sql.push_str(" AND bpm <= ?");
        params.push(Value::Real(max as f64));
    }

    if !filters.keys.is_empty() {
        // Match enharmonic spellings too: a file tagged "Db" is the same note
        // as one tagged "C#", and which spelling a pack uses is arbitrary.
        let mut wanted: Vec<String> = Vec::new();
        for k in &filters.keys {
            for variant in enharmonic_variants(k) {
                if !wanted.contains(&variant) {
                    wanted.push(variant);
                }
            }
        }
        let placeholders = vec!["?"; wanted.len()].join(",");
        sql.push_str(&format!(" AND key_note IN ({})", placeholders));
        for k in wanted {
            params.push(Value::Text(k));
        }
    }

    if !filters.scales.is_empty() {
        let placeholders = vec!["?"; filters.scales.len()].join(",");
        sql.push_str(&format!(" AND key_scale IN ({})", placeholders));
        for s in &filters.scales {
            params.push(Value::Text(s.clone()));
        }
    }

    if filters.favorites_only {
        sql.push_str(" AND is_favorite = 1");
    }

    if !filters.tags.is_empty() {
        // Labels are plain user tags, so membership is a JSON question, never
        // an FTS one: `assets_fts` is only written by the indexer's batched
        // upsert, so a tag applied a moment ago is not in it yet and a MATCH
        // would answer with stale membership.
        //
        // Two things here look redundant and are not. `user_tags IS NOT NULL
        // AND user_tags != '[]'` is what `idx_assets_tagged` is keyed on, so
        // dropping it loses the index. And `json_each('')` raises "malformed
        // JSON", which aborts the whole statement rather than skipping the
        // row — one bad value anywhere in the table would take the browser
        // down — while `json_each(NULL)` is harmlessly zero rows, so the
        // CASE is the guard.
        let placeholders = vec!["?"; filters.tags.len()].join(",");
        sql.push_str(&format!(
            " AND user_tags IS NOT NULL AND user_tags != '[]' AND EXISTS \
             (SELECT 1 FROM json_each(CASE WHEN json_valid(user_tags) THEN user_tags ELSE '[]' END) \
             WHERE value IN ({}))",
            placeholders
        ));
        for t in &filters.tags {
            params.push(Value::Text(t.clone()));
        }
    }

    if let Some(prefix) = filters.path_prefix.as_ref().filter(|p| !p.is_empty()) {
        // A range scan, not LIKE: SQLite's LIKE is case-insensitive by
        // default, which disables the prefix optimisation and turns this into
        // a full table scan. `idx_assets_path` is BINARY, so comparing
        // against an upper bound uses the index instead.
        sql.push_str(" AND path >= ? AND path < ?");
        params.push(Value::Text(prefix.to_string()));
        params.push(Value::Text(path_upper_bound(prefix)));
    }

    // Several roots at once (the Splice library is one folder per account).
    // Same range form as above, OR'd — SQLite can satisfy each branch from
    // `idx_assets_path` instead of falling back to a scan.
    let prefixes: Vec<&String> = filters
        .path_prefixes
        .iter()
        .filter(|p| !p.is_empty())
        .collect();
    if !prefixes.is_empty() {
        let clause = vec!["(path >= ? AND path < ?)"; prefixes.len()].join(" OR ");
        sql.push_str(&format!(" AND ({})", clause));
        for prefix in prefixes {
            params.push(Value::Text(prefix.to_string()));
            params.push(Value::Text(path_upper_bound(prefix)));
        }
    }

    if !filters.energy_levels.is_empty() {
        let placeholders = vec!["?"; filters.energy_levels.len()].join(",");
        sql.push_str(&format!(" AND energy_level IN ({})", placeholders));
        for e in &filters.energy_levels {
            params.push(Value::Text(e.clone()));
        }
    }

    if !filters.textures.is_empty() {
        let placeholders = vec!["?"; filters.textures.len()].join(",");
        sql.push_str(&format!(" AND texture IN ({})", placeholders));
        for t in &filters.textures {
            params.push(Value::Text(t.clone()));
        }
    }

    if !filters.spaces.is_empty() {
        let placeholders = vec!["?"; filters.spaces.len()].join(",");
        sql.push_str(&format!(" AND space IN ({})", placeholders));
        for s in &filters.spaces {
            params.push(Value::Text(s.clone()));
        }
    }

    if !filters.roles.is_empty() {
        let placeholders = vec!["?"; filters.roles.len()].join(",");
        sql.push_str(&format!(" AND role IN ({})", placeholders));
        for r in &filters.roles {
            params.push(Value::Text(r.clone()));
        }
    }

    sql.push_str(" AND index_status != 'missing'");

    (sql, params)
}

/// Both spellings of an accidental note, so key filtering is independent of
/// how a given pack happened to spell it. Naturals map to themselves.
fn enharmonic_variants(key: &str) -> Vec<String> {
    let pairs = [
        ("C#", "Db"),
        ("D#", "Eb"),
        ("F#", "Gb"),
        ("G#", "Ab"),
        ("A#", "Bb"),
    ];
    for (sharp, flat) in pairs {
        if key.eq_ignore_ascii_case(sharp) || key.eq_ignore_ascii_case(flat) {
            return vec![sharp.to_string(), flat.to_string()];
        }
    }
    vec![key.to_string()]
}

/// Exclusive upper bound for a path prefix range scan: the prefix with its
/// last byte incremented, so everything starting with `prefix` sorts below it.
pub fn path_upper_bound(prefix: &str) -> String {
    let mut bytes = prefix.as_bytes().to_vec();
    // Walk back over any 0xFF bytes, which cannot be incremented in place.
    while let Some(last) = bytes.pop() {
        if last < 0xFF {
            bytes.push(last + 1);
            return String::from_utf8_lossy(&bytes).into_owned();
        }
    }
    // An all-0xFF prefix has no finite upper bound; fall back to the max char.
    format!("{}\u{10FFFF}", prefix)
}

#[cfg(test)]
mod search_expression_tests {
    use super::*;

    fn match_expr_for(query: &str) -> String {
        let mut f = AssetFilters::default();
        f.query = query.to_string();
        let (_, params) = build_where(&f);
        match params.first() {
            Some(Value::Text(t)) => t.clone(),
            other => panic!("expected a MATCH expression, got {:?}", other),
        }
    }

    #[test]
    fn a_word_is_not_rewritten_into_other_words() {
        // Regression: fuzzy expansion against a hardcoded term list turned this
        // into `(chord*) OR (cold*) OR (crowd*)` and returned 10x the rows,
        // nearly all of them chords.
        assert_eq!(match_expr_for("crowd"), "(crowd*)");
    }

    #[test]
    fn a_single_character_stays_one_prefix() {
        // Was nine terms including `c*` — 41k rows scanned per keystroke.
        assert_eq!(match_expr_for("c"), "(c*)");
    }

    #[test]
    fn synonyms_are_still_expanded() {
        // Synonyms are deliberate and stay: "vocal" should also find "vox".
        let expr = match_expr_for("vocal");
        assert!(expr.contains("(vocal*)"), "{expr}");
        assert!(expr.contains("vox*"), "{expr}");
    }

    #[test]
    fn a_quoted_phrase_reaches_the_expression_unstarred() {
        // The star is what makes a prefix match, and a phrase is the one thing
        // the user asked not to be widened.
        assert_eq!(match_expr_for("\"vocal chop\""), "(\"vocal chop\")");
    }

    #[test]
    fn a_quoted_phrase_does_not_pick_up_synonyms() {
        // Unquoted, "vocal" also finds vox. Quoted, it must not: asking for
        // these exact words in this order is the point of the quotes.
        let expr = match_expr_for("\"vocal\"");
        assert_eq!(expr, "(\"vocal\")");
        assert!(!expr.contains("vox"), "{expr}");
    }

    fn ranked_query(query: &str, filters: AssetFilters) -> AssetQuery {
        let mut f = filters;
        f.query = query.to_string();
        let sort = SortOptions { field: "relevance".into(), direction: "desc".into() };
        build_search(&f, &sort, 100, 200)
    }

    #[test]
    fn the_ranked_path_binds_the_match_expression_first() {
        // The CTE's placeholder is the first in the statement, so its value
        // has to be the first param. Getting this wrong binds the BPM into
        // the MATCH slot and returns the wrong rows without erroring.
        let q = ranked_query(
            "kick",
            AssetFilters { bpm_min: Some(120.0), ..AssetFilters::default() },
        );
        assert!(q.sql.starts_with("WITH matches AS (SELECT id, bm25(assets_fts,"), "{}", q.sql);
        assert_eq!(
            q.params,
            vec![
                Value::Text("(kick*)".into()),
                Value::Real(120.0),
                Value::Integer(100),
                Value::Integer(200),
            ]
        );
    }

    #[test]
    fn the_ranked_path_qualifies_every_ambiguous_column() {
        // `matches` exposes `id`, so a bare `id` in the projection or the
        // tiebreaker is an "ambiguous column name" at runtime.
        let q = ranked_query("kick", AssetFilters::default());
        assert!(q.sql.contains("SELECT assets.id, path,"), "{}", q.sql);
        assert!(q.sql.contains("FROM assets JOIN matches ON matches.id = assets.id"), "{}", q.sql);
        assert!(q.sql.contains("ORDER BY matches.fts_rank ASC, assets.id ASC"), "{}", q.sql);
        // The MATCH lives in the CTE now; emitting it again would bind twice.
        assert!(!q.sql.contains("id IN (SELECT id FROM assets_fts"), "{}", q.sql);
    }

    #[test]
    fn the_ranked_path_keeps_the_partial_index_predicate_verbatim() {
        // Every facet index carries `WHERE index_status != 'missing'`; spelled
        // any other way SQLite re-checks it against all 164k rows.
        let q = ranked_query("kick", AssetFilters::default());
        assert!(q.sql.contains(" AND index_status != 'missing'"), "{}", q.sql);
    }

    #[test]
    fn a_label_filter_asks_json_each_and_keeps_the_index_predicate() {
        // The two guards this clause cannot do without: the pair the partial
        // index is keyed on, and the json_valid wrapper that stops one
        // malformed row aborting the statement.
        let f = AssetFilters {
            tags: vec!["to chop".into(), "warm".into()],
            ..AssetFilters::default()
        };
        let (sql, params) = build_where(&f);
        assert!(
            sql.contains(" AND user_tags IS NOT NULL AND user_tags != '[]' "),
            "{sql}"
        );
        assert!(
            sql.contains(
                "AND EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(user_tags) \
                 THEN user_tags ELSE '[]' END) WHERE value IN (?,?))"
            ),
            "{sql}"
        );
        // Multiple labels OR together, like every other facet here.
        assert_eq!(
            params,
            vec![Value::Text("to chop".into()), Value::Text("warm".into())]
        );
        assert!(sql.contains(" AND index_status != 'missing'"), "{sql}");
    }

    #[test]
    fn no_labels_means_no_tag_clause() {
        let (sql, _) = build_where(&AssetFilters::default());
        assert!(!sql.contains("user_tags"), "{sql}");
    }

    #[test]
    fn a_relevance_sort_with_no_query_falls_back_to_last_played() {
        // Reachable through a persisted sort or an in-flight clear. Ranking by
        // a MATCH that does not exist has to degrade, not produce nonsense.
        let sort = SortOptions { field: "relevance".into(), direction: "desc".into() };
        let q = build_search(&AssetFilters::default(), &sort, 100, 0);
        assert!(!q.sql.contains("matches"), "{}", q.sql);
        assert!(q.sql.contains("ORDER BY last_played DESC, id ASC"), "{}", q.sql);
    }

    #[test]
    fn modified_sorts_by_the_saved_date_and_survives_missing_metadata() {
        let sort = SortOptions { field: "modified".into(), direction: "desc".into() };
        let q = build_search(&AssetFilters::default(), &sort, 100, 0);
        let order = q.sql.split(" ORDER BY ").nth(1).unwrap().split(" LIMIT").next().unwrap();

        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE assets (id TEXT, meta TEXT, updated_at INTEGER);
             INSERT INTO assets VALUES
               ('old', '{\"lastModified\":100}', 999),
               ('new', '{\"lastModified\":300}', 1),
               ('no_date', '{}', 200),
               ('broken', 'not json', 50);",
        )
        .unwrap();
        let mut stmt = conn.prepare(&format!("SELECT id FROM assets ORDER BY {order}")).unwrap();
        let ids: Vec<String> =
            stmt.query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect();
        assert_eq!(ids, ["new", "no_date", "old", "broken"]);
    }

    #[test]
    fn counts_and_ranked_rows_agree_on_the_expression() {
        // build_count keeps the subquery form, so the two shapes only line up
        // while both derive the expression from the same helper.
        let f = AssetFilters {
            query: "\"vocal chop\" dark".to_string(),
            ..AssetFilters::default()
        };
        let count = build_count(&f);
        let sort = SortOptions { field: "relevance".into(), direction: "desc".into() };
        let search = build_search(&f, &sort, 100, 0);
        assert_eq!(count.params.first(), search.params.first());
    }
}
