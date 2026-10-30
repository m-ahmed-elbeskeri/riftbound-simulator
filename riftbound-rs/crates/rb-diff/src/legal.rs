//! Legal-option summaries: `engine/referee/legal.ts` (`port/REFEREE.md`
//! section 3). `h` hashes the options sorted (the same set); `o` hashes them
//! as generated (the same list, which a seeded agent's pick depends on).

use rb_core::{canon, hash_lines};
use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LegalSummary {
    pub n: usize,
    pub h: String,
    pub o: String,
}

pub fn summarize_options<T: Serialize>(options: &[T]) -> (LegalSummary, Vec<String>) {
    let items: Vec<String> = options.iter().map(|a| canon(a)).collect();
    let mut sorted = items.clone();
    // JS sorts strings by UTF-16 code unit; canonical JSON of the engine's
    // ASCII ids and keys sorts the same as bytes.
    sorted.sort();
    (LegalSummary { n: items.len(), h: hash_lines(&sorted), o: hash_lines(&items) }, items)
}
