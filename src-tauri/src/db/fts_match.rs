//! Everything about turning a user's query into FTS5 syntax.
//!
//! This lives apart from `query_builder` because the two jobs are different:
//! one decides which rows a filter set selects, the other decides what the
//! text in a search box means. Keeping the expression here is also what lets
//! `build_count` and `build_search` ask the same question — a phrase that
//! narrowed the list but not the header count would read as a bug.

/// bm25 weights, one per `assets_fts` column in the order migration 010
/// declares them: id UNINDEXED, filename, pack_name, instrument, user_tags,
/// subtype, genre. The id weight is inert — the column is unindexed — but the
/// argument count is not optional: bm25 fails the whole statement if it does
/// not match the table's column count, so this constant and that migration
/// have to move together.
///
/// Only the ratios matter. The filename is what a producer actually typed
/// when they saved the sample, so it outranks the folder it ended up in;
/// genre is inferred from the path and is the weakest signal of the seven.
pub const BM25_WEIGHTS: &str = "0.0, 10.0, 4.0, 3.0, 3.0, 2.0, 1.0";

/// Split a raw query into its quoted phrases and the bare text left over.
///
/// This has to run *before* `QueryProcessor::process_query`, because
/// `normalize_query` maps every non-alphanumeric character to a space and
/// would eat the quotes along with the punctuation.
///
/// An unbalanced trailing quote is not an error: the query runs on every
/// debounce tick, so `"voc` is a normal intermediate state on the way to
/// `"vocal chop"`. The open phrase degrades to bare tokens instead.
pub fn split_phrases(raw: &str) -> (Vec<String>, String) {
    let mut phrases: Vec<String> = Vec::new();
    let mut bare = String::new();
    let mut open: Option<String> = None;

    for c in raw.chars() {
        // Typographic quotes count: macOS substitutes them as you type, and a
        // user who gets `“vocal chop”` from the keyboard meant the same thing.
        if c == '"' || c == '\u{201C}' || c == '\u{201D}' {
            match open.take() {
                Some(text) => {
                    let phrase = sanitise_phrase(&text);
                    if !phrase.is_empty() {
                        phrases.push(phrase);
                    }
                }
                None => open = Some(String::new()),
            }
            continue;
        }
        match open.as_mut() {
            Some(text) => text.push(c),
            None => bare.push(c),
        }
    }

    if let Some(unterminated) = open {
        bare.push(' ');
        bare.push_str(&unterminated);
    }

    (phrases, bare)
}

/// Phrase contents reach FTS5 inside double quotes, so they are stripped to
/// alphanumerics and single spaces: no user input can arrive there as syntax.
fn sanitise_phrase(raw: &str) -> String {
    raw.chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Build the FTS5 MATCH expression from the quoted phrases and the query
/// variants (the normalised query plus its synonyms).
///
/// Each variant becomes an implicit-AND group of prefix tokens (`kick* drum*`)
/// with every phrase prepended verbatim; variants are OR'd. Phrases are *not*
/// starred — FTS5 handles adjacency natively, and a star on the last word of a
/// phrase would quietly widen the thing the user quoted to narrow.
///
/// `None` means "no usable query": every token was punctuation, and the caller
/// falls back to LIKE.
pub fn build_match_expression(phrases: &[String], variants: &[String]) -> Option<String> {
    let quoted: Vec<String> = phrases
        .iter()
        .filter(|p| !p.trim().is_empty())
        .map(|p| format!("\"{}\"", p))
        .collect();

    let mut groups: Vec<String> = Vec::new();
    for variant in variants {
        let tokens = prefix_tokens(variant);
        if tokens.is_empty() {
            continue;
        }
        let mut parts = quoted.clone();
        parts.extend(tokens);
        groups.push(format!("({})", parts.join(" ")));
    }

    // A query that is nothing but a phrase still has to match something.
    if groups.is_empty() && !quoted.is_empty() {
        groups.push(format!("({})", quoted.join(" ")));
    }

    groups.sort();
    groups.dedup();
    if groups.is_empty() {
        None
    } else {
        Some(groups.join(" OR "))
    }
}

/// Tokens stripped to alphanumerics and prefix-matched, so the expression can
/// never hit an FTS5 syntax error.
fn prefix_tokens(variant: &str) -> Vec<String> {
    variant
        .split_whitespace()
        .map(|w| w.chars().filter(|c| c.is_alphanumeric()).collect::<String>())
        .filter(|t| !t.is_empty())
        .map(|t| format!("{}*", t))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_phrase_is_not_starred() {
        let (phrases, bare) = split_phrases("\"vocal chop\"");
        assert_eq!(phrases, vec!["vocal chop".to_string()]);
        assert!(bare.trim().is_empty());
        let expr = build_match_expression(&phrases, &[]).unwrap();
        assert_eq!(expr, "(\"vocal chop\")");
    }

    #[test]
    fn a_phrase_rides_along_with_every_variant() {
        // Synonyms still fan out; the phrase is repeated into each group so
        // both halves of the query are required in all of them.
        let expr = build_match_expression(
            &["vocal chop".to_string()],
            &["dark".to_string(), "moody".to_string()],
        )
        .unwrap();
        assert_eq!(expr, "(\"vocal chop\" dark*) OR (\"vocal chop\" moody*)");
    }

    #[test]
    fn an_unbalanced_quote_degrades_to_bare_tokens() {
        // Half a phrase is what every keystroke between the two quotes looks
        // like, so it must not blow up or return nothing.
        let (phrases, bare) = split_phrases("\"voc");
        assert!(phrases.is_empty());
        assert_eq!(bare.trim(), "voc");
        assert_eq!(build_match_expression(&phrases, &["voc".into()]).unwrap(), "(voc*)");
    }

    #[test]
    fn punctuation_only_input_has_no_expression() {
        let (phrases, bare) = split_phrases("@#$");
        assert!(phrases.is_empty());
        assert_eq!(bare, "@#$");
        assert!(build_match_expression(&phrases, &["".into()]).is_none());
    }

    #[test]
    fn phrase_contents_cannot_carry_fts_syntax() {
        let (phrases, _) = split_phrases("\"vocal* OR chop-\"");
        assert_eq!(phrases, vec!["vocal OR chop".to_string()]);
    }

    #[test]
    fn a_phrase_and_a_bare_word_live_in_one_group() {
        let (phrases, bare) = split_phrases("\"vocal chop\" dark");
        assert_eq!(phrases, vec!["vocal chop".to_string()]);
        assert_eq!(bare.trim(), "dark");
        let expr = build_match_expression(&phrases, &[bare.trim().to_string()]).unwrap();
        assert_eq!(expr, "(\"vocal chop\" dark*)");
    }

    #[test]
    fn typographic_quotes_are_quotes_too() {
        let (phrases, _) = split_phrases("\u{201C}vocal chop\u{201D}");
        assert_eq!(phrases, vec!["vocal chop".to_string()]);
    }
}
