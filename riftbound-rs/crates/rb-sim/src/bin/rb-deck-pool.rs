//! Writes `decks/pool/manifest.json` (plan/PLAN.md B1) from the real lists in the
//! repository, and prints what it left out and why.
//!
//! ```text
//! cargo run -p rb-sim --bin rb-deck-pool --config 'profile.obs.inherits="dev"' --profile obs -- <repository root>
//! ```
//!
//! Train pool: `decks/tournament` (Radiance-format tournament lists, duplicates
//! kept: they are the field), then `decks/tournament/community` and
//! `decks/tournament/pre-radiance` for Legends the tournaments miss, and
//! `decks/tournament/repaired`, the lists a ban made illegal, repaired by rule. Held out of it:
//! about one list in eight, spread across Legends, never a Legend's only list.
//! Archive, which nothing samples: `decks/meta`, the proper decks and the Piltover
//! Archive lists in `decks/yasuo` (`pa-*`), all from before Radiance. Not anywhere:
//! `decks/evolved` (grown from starter decks), the rest of `decks/yasuo` (tuned by
//! LLM players, not tournament lists), `decks/custom` (a sideboard, not a deck).
//! Exam: exactly `decks/exam`. Illegal lists go under `illegal`, with `validate_spec`'s
//! errors.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use rb_sim::deck::DeckSpec;
use rb_sim::deck_pool::{same_list, DeckPool, IllegalDeck, PoolDeck, Skipped, MANIFEST_FORMAT};
use rb_sim::{validate_spec, Pool};
use serde::Deserialize;

/// Fixes which lists are held out. Changing it changes what "never trained on" means
/// for every network trained so far.
const HELDOUT_SEED: u64 = 20261031;
/// One list in this many goes to `heldout`.
const HELDOUT_EVERY: usize = 8;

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

/// What a `decks/tournament` file says about itself beyond the deck.
#[derive(Deserialize)]
struct Provenance {
    tier: i64,
    #[serde(default)]
    field: bool,
}

/// FNV-1a over the seed and the id: stable across platforms and Rust versions.
fn seeded_hash(id: &str) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in HELDOUT_SEED.to_le_bytes().iter().chain(id.as_bytes()) {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

/// One list in [`HELDOUT_EVERY`], taken a Legend at a time so they spread across
/// Legends. Never a Legend's only list, and never one with a twin in `train`:
/// a held-out list is one the network never saw.
fn hold_out(train: Vec<PoolDeck>) -> (Vec<PoolDeck>, Vec<PoolDeck>) {
    let want = (train.len() + HELDOUT_EVERY / 2) / HELDOUT_EVERY;
    let mut by_legend: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    for (at, deck) in train.iter().enumerate() {
        by_legend.entry(deck.legend.clone()).or_default().push(at);
    }
    // Per Legend, the lists that may go, in a seeded order, and how many may:
    // never more than half, so a Legend keeps most of what it has (and one list keeps its one).
    let mut queues: Vec<(u64, Vec<usize>, usize)> = by_legend
        .iter()
        .map(|(legend, lists)| {
            let mut eligible: Vec<usize> = lists.iter().copied().filter(|&at| !train.iter().enumerate().any(|(other, d)| other != at && same_list(&d.deck, &train[at].deck))).collect();
            eligible.sort_by_key(|&at| seeded_hash(&train[at].id));
            (seeded_hash(legend), eligible, lists.len() / 2)
        })
        .collect();
    queues.sort_by_key(|(hash, _, _)| *hash);

    let mut held: Vec<usize> = Vec::new();
    let mut round = 0;
    while held.len() < want {
        let before = held.len();
        for (_, eligible, may_go) in &queues {
            if held.len() < want && round < *may_go {
                if let Some(&at) = eligible.get(round) {
                    held.push(at);
                }
            }
        }
        if held.len() == before {
            break;
        }
        round += 1;
    }
    let (mut kept, mut out) = (Vec::new(), Vec::new());
    for (at, deck) in train.into_iter().enumerate() {
        if held.contains(&at) {
            out.push(deck);
        } else {
            kept.push(deck);
        }
    }
    (kept, out)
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

    /// Every legal list of a tournament folder into `train`, as it stands.
    fn add_tournament(&mut self, root: &Path, folder: &str, id_prefix: &str) {
        if !root.join(folder).is_dir() {
            return;
        }
        for (source, path) in deck_files(root, folder, |_| true) {
            let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{source}: {e}"));
            let Ok(provenance) = serde_json::from_str::<Provenance>(&text) else {
                self.out.illegal.push(IllegalDeck { source, errors: vec!["no tier in the file".to_owned()] });
                continue;
            };
            if let Some(spec) = self.read(&source, &path).and_then(|spec| self.legal(&source, spec)) {
                let mut deck = PoolDeck::new(format!("{id_prefix}{}", stem(&source)), source, spec);
                deck.tier = Some(provenance.tier);
                deck.field = provenance.field;
                self.out.train.push(deck);
            }
        }
    }

    /// Into `archive`, one copy of each list. The same list with a sideboard is worth more (B8).
    fn add_archive(&mut self, id: String, source: &str, spec: DeckSpec) {
        if let Some(at) = self.out.archive.iter().position(|d| same_list(&d.deck, &spec)) {
            let has_side = spec.sideboard.as_ref().is_some_and(|s| !s.is_empty());
            if has_side && !self.out.archive[at].has_sideboard {
                let replaced = self.out.archive[at].source.clone();
                self.out.skipped.push(Skipped { source: replaced, reason: format!("same list as {source}, which has a sideboard") });
                let keep_id = self.out.archive[at].id.clone();
                self.out.archive[at] = PoolDeck::new(keep_id, source.to_owned(), spec);
            } else {
                let other = self.out.archive[at].source.clone();
                self.out.skipped.push(Skipped { source: source.to_owned(), reason: format!("same list as {other}") });
            }
            return;
        }
        self.out.archive.push(PoolDeck::new(id, source.to_owned(), spec));
    }
}

fn main() {
    let root = PathBuf::from(std::env::args().nth(1).expect("usage: rb-deck-pool <repository root>"));
    let pool = Pool::standard();
    let mut b = Builder {
        pool,
        out: DeckPool {
            format: MANIFEST_FORMAT.to_owned(),
            train: Vec::new(),
            exam: Vec::new(),
            heldout: Vec::new(),
            archive: Vec::new(),
            illegal: Vec::new(),
            skipped: Vec::new(),
            legends_missing: Vec::new(),
        },
    };

    b.add_tournament(&root, "decks/tournament", "");
    b.add_tournament(&root, "decks/tournament/community", "community-");
    b.add_tournament(&root, "decks/tournament/pre-radiance", "pre-radiance-");
    // Stand-ins for the lists a ban made illegal, repaired by rule (`python -m rift.repair_pool`).
    b.add_tournament(&root, "decks/tournament/repaired", "");

    // A proper deck is in `train` only if its own list placed; it stays available by name.
    for (alias, spec) in pool.proper_decks() {
        if let Some(found) = b.out.train.iter().find(|d| same_list(&d.deck, spec)) {
            println!("proper deck {alias} is the same list as {}", found.source);
        }
    }
    for (alias, spec) in pool.proper_decks() {
        let source = format!("proper:{alias}");
        if let Some(spec) = b.legal(&source, spec.clone()) {
            b.add_archive(format!("proper-{alias}"), &source, spec);
        }
    }
    for (source, path) in deck_files(&root, "decks/proper", |_| true) {
        if let Some(spec) = b.read(&source, &path).and_then(|spec| b.legal(&source, spec)) {
            b.add_archive(format!("proper-{}", stem(&source)), &source, spec);
        }
    }
    for (source, path) in deck_files(&root, "decks/meta", |_| true) {
        if let Some(spec) = b.read(&source, &path).and_then(|spec| b.legal(&source, spec)) {
            b.add_archive(format!("meta-{}", stem(&source)), &source, spec);
        }
    }
    for (source, path) in deck_files(&root, "decks/yasuo", |name| name.starts_with("pa-")) {
        if let Some(spec) = b.read(&source, &path).and_then(|spec| b.legal(&source, spec)) {
            b.add_archive(format!("yasuo-{}", stem(&source)), &source, spec);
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

    let (mut train, heldout) = hold_out(std::mem::take(&mut b.out.train));
    let mut per_legend: BTreeMap<String, i64> = BTreeMap::new();
    for deck in &train {
        *per_legend.entry(deck.legend.clone()).or_default() += 1;
    }
    for deck in &mut train {
        deck.legend_lists = Some(per_legend[&deck.legend]);
    }
    b.out.train = train;
    b.out.heldout = heldout;
    b.out.legends_missing = pool.legends().iter().map(|l| l.id.to_string()).filter(|id| !per_legend.contains_key(id)).collect();
    b.out.legends_missing.sort();

    let text = serde_json::to_string_pretty(&b.out).expect("the manifest serializes") + "\n";
    let target = root.join("decks/pool/manifest.json");
    std::fs::write(&target, text).unwrap_or_else(|e| panic!("{}: {e}", target.display()));

    let sided = b.out.train.iter().filter(|d| d.has_sideboard).count();
    let of_tier = |tier: i64| b.out.train.iter().filter(|d| d.tier == Some(tier)).count();
    println!("train: {} lists, {} with a sideboard; tier 1: {}, of which field: {}; tier 2: {}; tier 3: {}", b.out.train.len(), sided, of_tier(1), b.out.train.iter().filter(|d| d.field).count(), of_tier(2), of_tier(3));
    println!("heldout: {} lists", b.out.heldout.len());
    println!("exam: {} lists", b.out.exam.len());
    println!("archive: {} lists", b.out.archive.len());
    println!("illegal: {}", b.out.illegal.len());
    for bad in &b.out.illegal {
        println!("  {}: {}", bad.source, bad.errors.join(", "));
    }
    println!("skipped: {}", b.out.skipped.len());
    for s in &b.out.skipped {
        println!("  {}: {}", s.source, s.reason);
    }
    println!("Legends with no list in train: {}", if b.out.legends_missing.is_empty() { "none".to_owned() } else { b.out.legends_missing.join(", ") });
    println!("per Legend (train lists):");
    for (legend, n) in &per_legend {
        let heldout = b.out.heldout.iter().filter(|d| &d.legend == legend).count();
        println!("  {legend}: {n}{}", if heldout > 0 { format!(", held out {heldout}") } else { String::new() });
    }
}
