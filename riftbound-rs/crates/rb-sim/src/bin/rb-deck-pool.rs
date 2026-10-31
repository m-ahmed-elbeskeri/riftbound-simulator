//! Writes `decks/pool/manifest.json` (plan/PLAN.md B1) from the real lists in the
//! repository, and prints what it left out and why.
//!
//! ```text
//! cargo run -p rb-sim --bin rb-deck-pool --config 'profile.obs.inherits="dev"' --profile obs -- <repository root>
//! ```
//!
//! Train pool: `decks/meta` (tournament lists), the proper decks, and the
//! Piltover Archive lists in `decks/yasuo` (`pa-*`). Not in it: `decks/evolved`
//! (grown from starter decks), the rest of `decks/yasuo` (tuned by LLM players,
//! not tournament lists), `decks/custom` (a sideboard, not a deck). Exam: exactly
//! `decks/exam`. Illegal lists go under `illegal`, with `validate_spec`'s errors.

use std::path::{Path, PathBuf};

use rb_sim::deck::DeckSpec;
use rb_sim::deck_pool::{same_list, DeckPool, IllegalDeck, PoolDeck, Skipped, MANIFEST_FORMAT};
use rb_sim::{validate_spec, Pool};

fn deck_files(root: &Path, folder: &str, keep: impl Fn(&str) -> bool) -> Vec<(String, PathBuf)> {
    let mut rows: Vec<(String, PathBuf)> = std::fs::read_dir(root.join(folder))
        .unwrap_or_else(|e| panic!("{folder}: {e}"))
        .filter_map(|entry| {
            let path = entry.expect("a folder entry reads").path();
            let name = path.file_name()?.to_str()?.to_owned();
            if name.ends_with(".json") && keep(&name) {
                Some((format!("{folder}/{name}"), path))
            } else {
                None
            }
        })
        .collect();
    rows.sort();
    rows
}

fn stem(source: &str) -> String {
    let name = source.rsplit('/').next().unwrap_or(source);
    name.strip_suffix(".json").unwrap_or(name).to_owned()
}

struct Builder<'a> {
    pool: &'a Pool,
    out: DeckPool,
}

impl Builder<'_> {
    fn read(&mut self, source: &str, path: &Path) -> Option<DeckSpec> {
        match DeckSpec::load(path) {
            Ok(spec) => Some(spec),
            Err(e) => {
                self.out.illegal.push(IllegalDeck { source: source.to_owned(), errors: vec![format!("unreadable: {e}")] });
                None
            }
        }
    }

    /// Legal lists come back; the rest are written down as illegal.
    fn legal(&mut self, source: &str, spec: DeckSpec) -> Option<DeckSpec> {
        let errors = validate_spec(self.pool, &spec);
        if errors.is_empty() {
            Some(spec)
        } else {
            self.out.illegal.push(IllegalDeck { source: source.to_owned(), errors });
            None
        }
    }

    fn add_train(&mut self, id: String, source: &str, spec: DeckSpec) {
        if let Some(at) = self.out.train.iter().position(|d| same_list(&d.deck, &spec)) {
            let has_side = spec.sideboard.as_ref().is_some_and(|s| !s.is_empty());
            if has_side && !self.out.train[at].has_sideboard {
                // The same list with a sideboard is worth more (B8).
                let replaced = self.out.train[at].source.clone();
                self.out.skipped.push(Skipped { source: replaced, reason: format!("same list as {source}, which has a sideboard") });
                let keep_id = self.out.train[at].id.clone();
                self.out.train[at] = PoolDeck::new(keep_id, source.to_owned(), spec);
            } else {
                let other = self.out.train[at].source.clone();
                self.out.skipped.push(Skipped { source: source.to_owned(), reason: format!("same list as {other}") });
            }
            return;
        }
        self.out.train.push(PoolDeck::new(id, source.to_owned(), spec));
    }
}

fn main() {
    let root = PathBuf::from(std::env::args().nth(1).expect("usage: rb-deck-pool <repository root>"));
    let pool = Pool::standard();
    let mut b = Builder {
        pool,
        out: DeckPool { format: MANIFEST_FORMAT.to_owned(), train: Vec::new(), exam: Vec::new(), illegal: Vec::new(), skipped: Vec::new(), legends_missing: Vec::new() },
    };

    // The proper decks first, so a meta list equal to one is reported against it.
    for (alias, spec) in pool.proper_decks() {
        let source = format!("proper:{alias}");
        if let Some(spec) = b.legal(&source, spec.clone()) {
            b.add_train(format!("proper-{alias}"), &source, spec);
        }
    }
    for (source, path) in deck_files(&root, "decks/proper", |_| true) {
        if let Some(spec) = b.read(&source, &path).and_then(|spec| b.legal(&source, spec)) {
            b.add_train(format!("proper-{}", stem(&source)), &source, spec);
        }
    }
    for (source, path) in deck_files(&root, "decks/meta", |_| true) {
        if let Some(spec) = b.read(&source, &path).and_then(|spec| b.legal(&source, spec)) {
            b.add_train(format!("meta-{}", stem(&source)), &source, spec);
        }
    }
    for (source, path) in deck_files(&root, "decks/yasuo", |name| name.starts_with("pa-")) {
        if let Some(spec) = b.read(&source, &path).and_then(|spec| b.legal(&source, spec)) {
            b.add_train(format!("yasuo-{}", stem(&source)), &source, spec);
        }
    }
    // Exam: every file, as it stands, in name order.
    for (source, path) in deck_files(&root, "decks/exam", |_| true) {
        if let Some(spec) = b.read(&source, &path).and_then(|spec| b.legal(&source, spec)) {
            if let Some(same) = b.out.train.iter().find(|d| same_list(&d.deck, &spec)) {
                b.out.skipped.push(Skipped { source: same.source.clone(), reason: format!("kept in train, though {source} is the same list") });
            }
            b.out.exam.push(PoolDeck::new(stem(&source), source, spec));
        }
    }
    for (folder, reason) in [
        ("decks/evolved", "grown from starter decks, not a real list"),
        ("decks/custom", "not a whole deck, or not a tournament list"),
    ] {
        for (source, _) in deck_files(&root, folder, |_| true) {
            b.out.skipped.push(Skipped { source, reason: reason.to_owned() });
        }
    }
    for (source, _) in deck_files(&root, "decks/yasuo", |name| !name.starts_with("pa-")) {
        b.out.skipped.push(Skipped { source, reason: "tuned by LLM players, not a tournament list".to_owned() });
    }
    let played: Vec<&str> = b.out.train.iter().map(|d| d.legend.as_str()).collect();
    b.out.legends_missing = pool.legends().iter().map(|l| l.id.to_string()).filter(|id| !played.contains(&id.as_str())).collect();
    b.out.legends_missing.sort();

    let text = serde_json::to_string_pretty(&b.out).expect("the manifest serializes") + "\n";
    let target = root.join("decks/pool/manifest.json");
    std::fs::write(&target, text).unwrap_or_else(|e| panic!("{}: {e}", target.display()));

    let sided = b.out.train.iter().filter(|d| d.has_sideboard).count();
    println!("train: {} lists, {} with a sideboard", b.out.train.len(), sided);
    println!("exam: {} lists", b.out.exam.len());
    println!("illegal: {}", b.out.illegal.len());
    for bad in &b.out.illegal {
        println!("  {}: {}", bad.source, bad.errors.join(", "));
    }
    println!("skipped: {}", b.out.skipped.len());
    for s in &b.out.skipped {
        println!("  {}: {}", s.source, s.reason);
    }
    println!("Legends with no list in train: {}", if b.out.legends_missing.is_empty() { "none".to_owned() } else { b.out.legends_missing.join(", ") });
}
