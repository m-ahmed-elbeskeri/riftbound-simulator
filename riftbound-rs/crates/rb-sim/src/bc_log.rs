//! Games played by a Rust bot with every decision written down, for behaviour cloning
//! (plan/PLAN.md B4). `port/BC.md` is the format, for whoever reads the shards.
//!
//! A shard holds whole games, so a validation split by shard is a split by game. An
//! observation's tables fill from the top with no holes (`port/OBS.md`), so a table is
//! its rows in use, end to end, and a count per decision. Everything is zlib, which
//! Python's standard library reads. `bc-log` games are `VecEnv`'s games: the same seed
//! and decks at the same slot and episode 0 (`crates/rb-py/bc_log_test.py` holds them
//! to that, array by array).

use std::collections::{BTreeMap, HashSet};
use std::io::{Read as _, Write as _};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Instant;

use flate2::write::ZlibEncoder;
use flate2::Compression;
use rb_core::{mix, Rng};
use rb_data::PlayerId;
use serde_json::{json, Value};

use crate::agents::make_agent;
use crate::deck::DeckSpec;
use crate::game::{panic_text, EndReason, Game, MAX_STEPS};
use crate::obs::{encode_with, ObsCards, ObsMemory, OwnedObs, ABILITY_EFFECT_LEN, EVENT_NAMES, T_ABILITY, T_GAINED, TABLES};
use crate::pool::Pool;
use crate::setup::deal;
use crate::BIG_STACK;

const MAGIC: &[u8] = b"RBBC1\n";
/// `rb-py`'s salts: a logged game is the game `VecEnv` deals at that slot.
pub const GAME_SALT: i64 = 0x9a3e;
pub const DECK_SALT: i64 = 0xd3c;
/// Salt for the off-policy moves' stream, apart from the agents' own.
const NOISE_SALT: i64 = 0xbc01;

/// `VecEnv`'s seed for a slot's episode.
pub fn game_seed(base_seed: i64, slot: usize, episode: i64) -> i64 {
    i64::from(mix(base_seed, &[GAME_SALT, slot as i64, episode]))
}

/// `VecEnv`'s draw of two decks from a list.
pub fn draw_pair(list: &[DeckSpec], seed: i64) -> [DeckSpec; 2] {
    let mut r = Rng::new(i64::from(mix(seed, &[DECK_SALT])));
    let a = list[r.below(list.len())].clone();
    let b = list[r.below(list.len())].clone();
    [a, b]
}

/// What a shard's numbers mean: the tables and columns, the card table and the effect
/// vocabulary, hashed. A shard holds card rows and token ids, so when a card changes, one from
/// before reads as the wrong cards with no error. `rift.bc` refuses a shard that differs.
pub fn obs_fingerprint() -> String {
    let cards = ObsCards::standard();
    let mut hash: u64 = 0xcbf29ce484222325;
    let mut eat = |bytes: &[u8]| {
        for b in bytes {
            hash = (hash ^ u64::from(*b)).wrapping_mul(0x100000001b3);
        }
        hash = (hash ^ 0xff).wrapping_mul(0x100000001b3);
    };
    for table in TABLES {
        eat(table.name.as_bytes());
        eat(&(table.capacity as u64).to_le_bytes());
        for column in table.columns {
            eat(column.as_bytes());
        }
    }
    for text in cards.ids.iter().chain(&cards.vocab).chain(&cards.tag_vocab) {
        eat(text.as_bytes());
    }
    // An event kind is a number in the arrays, and a new one means the game changed.
    for text in EVENT_NAMES {
        eat(text.as_bytes());
    }
    for numbers in [&cards.stats, &cards.effects, &cards.card_tags] {
        eat(&as_bytes_i16(numbers));
    }
    format!("{hash:016x}")
}

/// One value per decision, then the tables' rows in use.
#[derive(Debug, Clone, Default)]
pub struct Columns {
    /// Which game of the shard.
    pub game: Vec<u32>,
    /// Which decision of that game, from 0. Expert logs skip some.
    pub step: Vec<u16>,
    /// The seat deciding: 0 or 1.
    pub actor: Vec<i8>,
    /// How many legal moves there were, past `ACTION_CAP` included.
    pub legal: Vec<u16>,
    /// The move played: what reproduces the game.
    pub pick: Vec<u16>,
    /// The move the bot chose: differs from `pick` only for an off-policy move.
    pub label: Vec<u16>,
    /// 1 if the seat deciding won, 0 if it lost, -1 if nobody did.
    pub result: Vec<i8>,
    /// `[decisions, tables]`: rows in use.
    pub counts: Vec<u8>,
    pub tables: Vec<Vec<i16>>,
    pub ability_effect: Vec<i16>,
    pub gained_effect: Vec<i16>,
}

impl Columns {
    pub fn new() -> Columns {
        Columns { tables: vec![Vec::new(); TABLES.len()], ..Columns::default() }
    }

    pub fn len(&self) -> usize {
        self.game.len()
    }

    pub fn is_empty(&self) -> bool {
        self.game.is_empty()
    }

    /// One decision. Panics if a table has a hole or anything written past its rows
    /// in use: the format could not give it back, so such a game has to be seen.
    pub fn push(&mut self, obs: &OwnedObs, step: usize, actor: PlayerId, legal: usize, pick: usize, label: usize) {
        self.game.push(0);
        self.step.push(step as u16);
        self.actor.push(i8::from(actor != PlayerId::P1));
        self.legal.push(legal as u16);
        self.pick.push(pick as u16);
        self.label.push(label as u16);
        self.result.push(-1);
        for (t, table) in TABLES.iter().enumerate() {
            let used = obs.masks[t].iter().take_while(|m| **m != 0).count();
            assert!(obs.masks[t][used..].iter().all(|m| *m == 0), "table {} has a hole in its rows", table.name);
            let width = table.columns.len();
            assert!(obs.tables[t][used * width..].iter().all(|v| *v == 0), "table {} has values past its rows in use", table.name);
            self.counts.push(used as u8);
            self.tables[t].extend_from_slice(&obs.tables[t][..used * width]);
            if t == T_ABILITY {
                self.ability_effect.extend_from_slice(&obs.ability_effect[..used * ABILITY_EFFECT_LEN]);
                assert!(obs.ability_effect[used * ABILITY_EFFECT_LEN..].iter().all(|v| *v == 0), "ability_effect past its rows in use");
            } else if t == T_GAINED {
                self.gained_effect.extend_from_slice(&obs.gained_effect[..used * ABILITY_EFFECT_LEN]);
                assert!(obs.gained_effect[used * ABILITY_EFFECT_LEN..].iter().all(|v| *v == 0), "gained_effect past its rows in use");
            }
        }
    }

    /// Say who won, for every decision so far.
    pub fn set_results(&mut self, winner: Option<usize>) {
        for (result, actor) in self.result.iter_mut().zip(&self.actor) {
            *result = winner.map_or(-1, |w| i8::from(w == *actor as usize));
        }
    }

    fn append(&mut self, other: &Columns, game: u32) {
        self.game.extend(std::iter::repeat_n(game, other.len()));
        self.step.extend_from_slice(&other.step);
        self.actor.extend_from_slice(&other.actor);
        self.legal.extend_from_slice(&other.legal);
        self.pick.extend_from_slice(&other.pick);
        self.label.extend_from_slice(&other.label);
        self.result.extend_from_slice(&other.result);
        self.counts.extend_from_slice(&other.counts);
        for (mine, theirs) in self.tables.iter_mut().zip(&other.tables) {
            mine.extend_from_slice(theirs);
        }
        self.ability_effect.extend_from_slice(&other.ability_effect);
        self.gained_effect.extend_from_slice(&other.gained_effect);
    }

    /// Back to padded arrays: decision `at`, where `offsets` is each table's rows before it.
    pub fn restore(&self, at: usize, offsets: &[usize], out: &mut OwnedObs) {
        *out = OwnedObs::default();
        let counts = &self.counts[at * TABLES.len()..(at + 1) * TABLES.len()];
        for (t, table) in TABLES.iter().enumerate() {
            let used = counts[t] as usize;
            let width = table.columns.len();
            out.tables[t][..used * width].copy_from_slice(&self.tables[t][offsets[t] * width..(offsets[t] + used) * width]);
            out.masks[t][..used].fill(1);
            if t == T_ABILITY {
                out.ability_effect[..used * ABILITY_EFFECT_LEN].copy_from_slice(&self.ability_effect[offsets[t] * ABILITY_EFFECT_LEN..(offsets[t] + used) * ABILITY_EFFECT_LEN]);
            } else if t == T_GAINED {
                out.gained_effect[..used * ABILITY_EFFECT_LEN].copy_from_slice(&self.gained_effect[offsets[t] * ABILITY_EFFECT_LEN..(offsets[t] + used) * ABILITY_EFFECT_LEN]);
            }
        }
    }
}

/// What a shard says about a game.
#[derive(Debug, Clone)]
pub struct GameLog {
    /// The slot it was dealt at, which with the base seed names it.
    pub index: usize,
    pub seed: i64,
    pub decks: [String; 2],
    /// The seat that won.
    pub winner: Option<usize>,
    pub reason: String,
    pub error: Option<String>,
    pub steps: usize,
    pub turn: i64,
    pub points: Vec<i64>,
    pub ms: u128,
    pub note: Option<String>,
    pub columns: Columns,
}

/// How to play the games.
#[derive(Debug, Clone)]
pub struct LogConfig {
    pub out: PathBuf,
    /// What the shards call these games: `policy`, `gumbel`, `expert`.
    pub source: String,
    pub spec: String,
    pub base_seed: i64,
    /// Slots `first..first + games`.
    pub first: usize,
    pub games: usize,
    pub threads: usize,
    /// Games in a shard.
    pub shard_games: usize,
    pub max_steps: usize,
    /// Chance per real decision of playing a uniformly random move instead of the bot's,
    /// which is still what `label` says it chose.
    pub noise: f64,
    /// Start no game after this long.
    pub max_seconds: Option<f64>,
    /// Write the position each move leads to as well (`obs/after.rs`). A shard says which.
    pub after: bool,
}

/// One game with `spec` in both seats. A throw anywhere ends it as `error`, kept in the
/// shard's `dropped` list with no decisions.
pub fn play_logged(pool: &Pool, config: &LogConfig, index: usize, decks: &[DeckSpec; 2]) -> GameLog {
    let t0 = Instant::now();
    let seed = game_seed(config.base_seed, index, 0);
    let deck_text = [0, 1].map(|i| serde_json::to_string(&decks[i]).expect("a deck serializes"));
    let mut log = GameLog { index, seed, decks: deck_text, winner: None, reason: EndReason::Error.as_str().to_owned(), error: None, steps: 0, turn: 0, points: Vec::new(), ms: 0, note: None, columns: Columns::new() };
    let played = catch_unwind(AssertUnwindSafe(|| play_into(pool, config, seed, decks, &mut log)));
    match played {
        Ok(Ok(())) => {}
        Ok(Err(e)) => log.error = Some(e),
        Err(payload) => log.error = Some(panic_text(&*payload)),
    }
    if log.error.is_some() {
        log.reason = EndReason::Error.as_str().to_owned();
        log.columns = Columns::new();
    }
    log.ms = t0.elapsed().as_millis();
    log
}

fn play_into(pool: &Pool, config: &LogConfig, seed: i64, decks: &[DeckSpec; 2], log: &mut GameLog) -> Result<(), String> {
    let cards = ObsCards::standard();
    let mut agents = [make_agent(&config.spec, None)?, make_agent(&config.spec, None)?];
    let state = deal(pool, &decks[0], &decks[1], seed, [None, None])?;
    let mut game = Game::new(state, config.max_steps);
    let mut memory = ObsMemory::new(cards, &game.state);
    let mut r = Game::agent_rng(seed);
    let mut noise = Rng::new(i64::from(mix(seed, &[NOISE_SALT])));
    let mut obs = OwnedObs::default();
    while let Some(decision) = game.decision.as_ref() {
        let actor = decision.actor;
        let legal = decision.moves.len();
        encode_with(cards, &game.state, actor, &decision.moves, &memory, None, config.after, &mut obs.view());
        let seat = usize::from(actor != PlayerId::P1);
        let chosen = agents[seat].choose(&game.state, actor, &decision.moves, &mut r);
        let label = if chosen < legal { chosen } else { 0 };
        let pick = if config.noise > 0.0 && legal > 1 && noise.next_f64() < config.noise { noise.below(legal) } else { label };
        log.columns.push(&obs, game.steps, actor, legal, pick, label);
        let prev = game.state.clone();
        game.apply(pick);
        let events = std::mem::take(&mut game.last_events);
        memory.record(cards, &prev, &events, &game.state);
    }
    let end = game.end.clone().ok_or("a game stopped with no end")?;
    log.reason = end.reason.as_str().to_owned();
    log.error = end.error;
    log.winner = game.state.winner.map(|p| usize::from(p != PlayerId::P1));
    log.steps = game.steps;
    log.turn = game.state.turn.number;
    log.points = game.points();
    log.columns.set_results(log.winner);
    Ok(())
}

fn as_bytes_i16(values: &[i16]) -> Vec<u8> {
    values.iter().flat_map(|v| v.to_le_bytes()).collect()
}

/// The shards of one directory, one at a time.
pub struct ShardWriter {
    dir: PathBuf,
    meta: Value,
    next_shard: usize,
    games: Vec<Value>,
    dropped: Vec<Value>,
    decks: Vec<String>,
    columns: Columns,
    /// What a shard of these columns is, uncompressed and on disk, written so far.
    pub raw_bytes: u64,
    pub disk_bytes: u64,
    pub decisions: u64,
    pub written_games: u64,
}

impl ShardWriter {
    /// `meta` goes in every shard's header. Numbering goes on after what is already there.
    pub fn new(dir: &Path, meta: Value) -> Result<ShardWriter, String> {
        std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
        let next_shard = shard_paths(dir)?.iter().filter_map(|p| p.file_stem()?.to_str()?.strip_prefix("shard-")?.parse::<usize>().ok()).max().map_or(0, |n| n + 1);
        Ok(ShardWriter { dir: dir.to_owned(), meta, next_shard, games: Vec::new(), dropped: Vec::new(), decks: Vec::new(), columns: Columns::new(), raw_bytes: 0, disk_bytes: 0, decisions: 0, written_games: 0 })
    }

    fn deck_index(&mut self, text: &str) -> usize {
        match self.decks.iter().position(|d| d == text) {
            Some(i) => i,
            None => {
                self.decks.push(text.to_owned());
                self.decks.len() - 1
            }
        }
    }

    pub fn add(&mut self, log: &GameLog) {
        let row = json!({
            "index": log.index,
            "seed": log.seed,
            "decks": [self.deck_index(&log.decks[0]), self.deck_index(&log.decks[1])],
            "winner": log.winner,
            "reason": log.reason,
            "error": log.error,
            "steps": log.steps,
            "turn": log.turn,
            "points": log.points,
            "ms": log.ms as u64,
            "note": log.note,
            "first": self.columns.len(),
            "decisions": log.columns.len(),
        });
        if log.error.is_some() {
            self.dropped.push(row);
            return;
        }
        let at = self.games.len() as u32;
        self.games.push(row);
        self.columns.append(&log.columns, at);
    }

    pub fn pending_games(&self) -> usize {
        self.games.len() + self.dropped.len()
    }

    /// Write what is held, if anything. A crash leaves whole shards only.
    pub fn flush(&mut self) -> Result<(), String> {
        if self.pending_games() == 0 {
            return Ok(());
        }
        let n = self.columns.len();
        let t = TABLES.len();
        let mut arrays: Vec<(String, &'static str, Vec<usize>, Vec<u8>)> = vec![
            ("game_index".into(), "<u4", vec![n], self.columns.game.iter().flat_map(|v| v.to_le_bytes()).collect()),
            ("step".into(), "<u2", vec![n], self.columns.step.iter().flat_map(|v| v.to_le_bytes()).collect()),
            ("actor".into(), "<i1", vec![n], self.columns.actor.iter().map(|v| *v as u8).collect()),
            ("legal".into(), "<u2", vec![n], self.columns.legal.iter().flat_map(|v| v.to_le_bytes()).collect()),
            ("pick".into(), "<u2", vec![n], self.columns.pick.iter().flat_map(|v| v.to_le_bytes()).collect()),
            ("label".into(), "<u2", vec![n], self.columns.label.iter().flat_map(|v| v.to_le_bytes()).collect()),
            ("result".into(), "<i1", vec![n], self.columns.result.iter().map(|v| *v as u8).collect()),
            ("counts".into(), "<u1", vec![n, t], self.columns.counts.clone()),
        ];
        for (i, table) in TABLES.iter().enumerate() {
            let width = table.columns.len();
            arrays.push((table.name.to_owned(), "<i2", vec![self.columns.tables[i].len() / width, width], as_bytes_i16(&self.columns.tables[i])));
        }
        arrays.push(("ability_effect".into(), "<i2", vec![self.columns.ability_effect.len() / ABILITY_EFFECT_LEN, ABILITY_EFFECT_LEN], as_bytes_i16(&self.columns.ability_effect)));
        arrays.push(("gained_effect".into(), "<i2", vec![self.columns.gained_effect.len() / ABILITY_EFFECT_LEN, ABILITY_EFFECT_LEN], as_bytes_i16(&self.columns.gained_effect)));

        let mut blobs: Vec<u8> = Vec::new();
        let mut listed = Vec::with_capacity(arrays.len());
        let mut raw = 0u64;
        for (name, dtype, shape, bytes) in arrays {
            let mut encoder = ZlibEncoder::new(Vec::with_capacity(bytes.len() / 4), Compression::new(6));
            encoder.write_all(&bytes).map_err(|e| e.to_string())?;
            let packed = encoder.finish().map_err(|e| e.to_string())?;
            listed.push(json!({"name": name, "dtype": dtype, "shape": shape, "offset": blobs.len(), "bytes": packed.len()}));
            blobs.extend_from_slice(&packed);
            raw += bytes.len() as u64;
        }
        let mut header = self.meta.clone();
        header["version"] = json!(1);
        header["obs_fingerprint"] = json!(obs_fingerprint());
        header["decisions"] = json!(n);
        header["raw_bytes"] = json!(raw);
        header["tables"] = Value::Array(TABLES.iter().map(|t| json!({"name": t.name, "capacity": t.capacity, "columns": t.columns})).collect());
        header["ability_effect_len"] = json!(ABILITY_EFFECT_LEN);
        header["decks"] = json!(self.decks);
        header["games"] = Value::Array(std::mem::take(&mut self.games));
        header["dropped"] = Value::Array(std::mem::take(&mut self.dropped));
        header["arrays"] = Value::Array(listed);
        let head = serde_json::to_vec(&header).map_err(|e| e.to_string())?;

        let path = self.dir.join(format!("shard-{:05}.rbbc", self.next_shard));
        let temporary = path.with_extension("tmp");
        let mut file = std::fs::File::create(&temporary).map_err(|e| format!("{}: {e}", temporary.display()))?;
        file.write_all(MAGIC).and_then(|()| file.write_all(&(head.len() as u32).to_le_bytes())).and_then(|()| file.write_all(&head)).and_then(|()| file.write_all(&blobs)).map_err(|e| format!("{}: {e}", temporary.display()))?;
        drop(file);
        std::fs::rename(&temporary, &path).map_err(|e| format!("{}: {e}", path.display()))?;

        self.raw_bytes += raw;
        self.disk_bytes += (MAGIC.len() + 4 + head.len() + blobs.len()) as u64;
        self.decisions += n as u64;
        self.written_games += header["games"].as_array().map_or(0, Vec::len) as u64;
        self.next_shard += 1;
        self.decks.clear();
        self.columns = Columns::new();
        Ok(())
    }
}

/// The shards in a directory, in order.
pub fn shard_paths(dir: &Path) -> Result<Vec<PathBuf>, String> {
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let mut found: Vec<PathBuf> = std::fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))?.filter_map(|e| e.ok().map(|e| e.path())).filter(|p| p.extension().is_some_and(|x| x == "rbbc")).collect();
    found.sort();
    Ok(found)
}

/// A shard's header.
pub fn read_header(path: &Path) -> Result<(Value, u64), String> {
    let fail = |e: std::io::Error| format!("{}: {e}", path.display());
    let mut file = std::fs::File::open(path).map_err(fail)?;
    let mut magic = [0u8; 6];
    file.read_exact(&mut magic).map_err(fail)?;
    if magic != MAGIC {
        return Err(format!("{}: not a shard", path.display()));
    }
    let mut size = [0u8; 4];
    file.read_exact(&mut size).map_err(fail)?;
    let size = u32::from_le_bytes(size) as usize;
    let mut head = vec![0u8; size];
    file.read_exact(&mut head).map_err(fail)?;
    let value = serde_json::from_slice(&head).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok((value, (MAGIC.len() + 4 + size) as u64))
}

/// A shard, whole: its header and its games' columns.
pub fn read_shard(path: &Path) -> Result<(Value, Columns), String> {
    let (header, at) = read_header(path)?;
    let bytes = std::fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let blobs = &bytes[at as usize..];
    let mut arrays: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    for item in header["arrays"].as_array().ok_or("no arrays")? {
        let start = item["offset"].as_u64().ok_or("no offset")? as usize;
        let size = item["bytes"].as_u64().ok_or("no size")? as usize;
        let mut decoder = flate2::read::ZlibDecoder::new(&blobs[start..start + size]);
        let mut out = Vec::new();
        decoder.read_to_end(&mut out).map_err(|e| e.to_string())?;
        arrays.insert(item["name"].as_str().ok_or("no name")?.to_owned(), out);
    }
    let i16s = |v: &[u8]| -> Vec<i16> { v.chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]])).collect() };
    let u16s = |v: &[u8]| -> Vec<u16> { v.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect() };
    let take = |name: &str| arrays.get(name).map(Vec::as_slice).ok_or_else(|| format!("no array {name}"));
    let columns = Columns {
        game: take("game_index")?.chunks_exact(4).map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect(),
        step: u16s(take("step")?),
        actor: take("actor")?.iter().map(|v| *v as i8).collect(),
        legal: u16s(take("legal")?),
        pick: u16s(take("pick")?),
        label: u16s(take("label")?),
        result: take("result")?.iter().map(|v| *v as i8).collect(),
        counts: take("counts")?.to_vec(),
        tables: TABLES.iter().map(|t| take(t.name).map(i16s)).collect::<Result<_, _>>()?,
        ability_effect: i16s(take("ability_effect")?),
        gained_effect: i16s(take("gained_effect")?),
    };
    Ok((header, columns))
}

/// What a run wrote.
#[derive(Debug, Clone, Default)]
pub struct LogSummary {
    pub played: usize,
    pub skipped: usize,
    pub dropped: usize,
    pub decisions: u64,
    pub raw_bytes: u64,
    pub disk_bytes: u64,
    pub seconds: f64,
}

/// Slots already in this directory's shards: a run started again goes on from there.
pub fn games_done(dir: &Path) -> Result<HashSet<usize>, String> {
    let mut done = HashSet::new();
    for path in shard_paths(dir)? {
        let (header, _) = read_header(&path)?;
        for list in ["games", "dropped"] {
            for game in header[list].as_array().ok_or("a shard with no games")? {
                done.insert(game["index"].as_u64().ok_or("a game with no index")? as usize);
            }
        }
    }
    Ok(done)
}

/// Play the configured games on `threads` threads and write them out. `draw` gives a
/// game's decks from its seed. Run from the repository root: paths in a spec are relative.
pub fn log_games(config: &LogConfig, draw: impl Fn(i64) -> [DeckSpec; 2] + Sync) -> Result<LogSummary, String> {
    make_agent(&config.spec, None)?;
    let pool = Pool::standard();
    let done = games_done(&config.out)?;
    let plan: Vec<usize> = (config.first..config.first + config.games).filter(|i| !done.contains(i)).collect();
    let meta = json!({"source": config.source, "spec": config.spec, "base_seed": config.base_seed, "noise": config.noise, "max_steps": config.max_steps, "after": config.after});
    let writer = Mutex::new(ShardWriter::new(&config.out, meta)?);
    let next = AtomicUsize::new(0);
    let stop = AtomicBool::new(false);
    let played = AtomicUsize::new(0);
    let dropped = AtomicUsize::new(0);
    let failure: Mutex<Option<String>> = Mutex::new(None);
    let t0 = Instant::now();
    std::thread::scope(|scope| {
        for _ in 0..config.threads.max(1) {
            std::thread::Builder::new()
                .stack_size(BIG_STACK)
                .spawn_scoped(scope, || loop {
                    if stop.load(Ordering::Relaxed) || config.max_seconds.is_some_and(|limit| t0.elapsed().as_secs_f64() > limit) {
                        break;
                    }
                    let Some(&index) = plan.get(next.fetch_add(1, Ordering::Relaxed)) else { break };
                    let decks = draw(game_seed(config.base_seed, index, 0));
                    let log = play_logged(pool, config, index, &decks);
                    if log.error.is_some() {
                        dropped.fetch_add(1, Ordering::Relaxed);
                        eprintln!("game {index} (seed {}): {}", log.seed, log.error.as_deref().unwrap_or(""));
                    }
                    let finished = played.fetch_add(1, Ordering::Relaxed) + 1;
                    let mut out = writer.lock().expect("a worker never panics holding the writer");
                    out.add(&log);
                    if out.pending_games() >= config.shard_games.max(1) {
                        if let Err(e) = out.flush() {
                            *failure.lock().expect("a worker never panics holding the error") = Some(e);
                            stop.store(true, Ordering::Relaxed);
                        }
                        let seconds = t0.elapsed().as_secs_f64();
                        eprintln!("{finished} of {} games, {} decisions, {:.0} MB on disk, {:.2} games/s, {:.0}s", plan.len(), out.decisions, out.disk_bytes as f64 / 1e6, finished as f64 / seconds, seconds);
                    }
                })
                .expect("a worker thread starts");
        }
    });
    let mut out = writer.into_inner().expect("no worker panicked");
    out.flush()?;
    if let Some(e) = failure.into_inner().expect("no worker panicked") {
        return Err(e);
    }
    Ok(LogSummary { played: played.into_inner(), skipped: done.len(), dropped: dropped.into_inner(), decisions: out.decisions, raw_bytes: out.raw_bytes, disk_bytes: out.disk_bytes, seconds: t0.elapsed().as_secs_f64() })
}

/// The default cap, as `runGame`'s.
pub const DEFAULT_MAX_STEPS: usize = MAX_STEPS;
