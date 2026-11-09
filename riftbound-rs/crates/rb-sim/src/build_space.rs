//! The learned deck builder's action space (plan C7a, `python/rift/builder.py`):
//! for one Legend, what each step of building a registration may choose, and
//! which choices keep a partial list legal, as masks a network samples under.
//! A list built under them is legal by construction, and `validate_spec` still
//! checks every one.
//!
//! The steps, in order: the chosen champion, whose copy goes into the main deck
//! at once (R103.2.a.1 counts it inside the 40); the rest of the main deck one
//! copy at a time, to exactly 40; the rune split; three battlefields; up to ten
//! sideboard cards (Tournament Rules 601.1.c), each one copy.
//!
//! The masks are the rules `validate_spec` applies to one more copy, counted
//! from the copies so far, so they cost nothing per step. They are held to
//! `validate_spec` itself: [`addable_by_validation`] asks it about the list with
//! each card added, as the builder page does (`blockedCards`,
//! `sim/viewer/builder-rules.ts`), and `tests/build_space.rs` checks that both
//! agree on random partial lists for every Legend, and that every list in the
//! deck pool can be built step by step under the masks.

use indexmap::IndexMap;
use rb_data::CardType;
use rb_engine::deck::{BATTLEFIELDS_PER_DECK, MAX_SIGNATURE_CARDS};
use rb_engine::state::domain_key;

use crate::deck::{copy_cap, validate_spec, DeckSpec, MAIN_SIZE, RUNES, SIDEBOARD_MAX};
use crate::pool::{identity_of, is_signature, Pool};

/// The masks before each main-deck copy, and before each sideboard copy and after the last.
pub type SequenceMasks = (Vec<Vec<bool>>, Vec<Vec<bool>>);

/// One Legend's choices. Counts passed to the masks are aligned with [`BuildSpace::main`].
#[derive(Debug, Clone)]
pub struct BuildSpace {
    pub legend: String,
    /// The rune domains, in the Legend's own order: the rune step chooses how many of the first.
    pub domains: Vec<String>,
    /// Eligible chosen champions (`eligible_champions`).
    pub champions: Vec<String>,
    /// Every card the main deck or sideboard may hold (`eligible_main`), in pool order.
    pub main: Vec<String>,
    /// Every legal battlefield, in pool order.
    pub battlefields: Vec<String>,
    /// Copies of each `main` card a registration may hold, main deck and sideboard
    /// together (R103.2.b, R825.3.a Unique, Spiderling's any number; 601.1.c.3).
    pub caps: Vec<i64>,
    /// Signature cards share one limit of three, main deck and sideboard together (R103.2.d.1).
    pub signature: Vec<bool>,
    battlefield_names: Vec<String>,
    /// Where each champion sits in `main`.
    pub champion_main: Vec<usize>,
}

impl BuildSpace {
    pub fn new(pool: &Pool, legend_id: &str) -> Result<BuildSpace, String> {
        let legend = pool.get(legend_id).ok_or_else(|| format!("unknown card: {legend_id}"))?;
        if legend.r#type != CardType::Legend {
            return Err(format!("{legend_id} is not a Legend"));
        }
        let champions: Vec<String> = pool.eligible_champions(legend).iter().map(|c| c.id.to_string()).collect();
        if champions.is_empty() {
            return Err(format!("{legend_id}: no eligible champion in the pool"));
        }
        let eligible = pool.eligible_main(legend);
        let main: Vec<String> = eligible.iter().map(|c| c.id.to_string()).collect();
        let caps = eligible.iter().map(|c| copy_cap(c).min(MAIN_SIZE + SIDEBOARD_MAX)).collect();
        let signature = eligible.iter().map(|c| is_signature(c)).collect();
        let champion_main = champions.iter().map(|id| main.iter().position(|m| m == id).expect("a champion is an eligible main card")).collect();
        let bfs = pool.battlefields();
        let domains = identity_of(legend).iter().map(|d| domain_key(d).to_owned()).collect();
        Ok(BuildSpace {
            legend: legend_id.to_owned(),
            domains,
            champions,
            main,
            battlefields: bfs.iter().map(|b| b.id.to_string()).collect(),
            caps,
            signature,
            battlefield_names: bfs.iter().map(|b| b.name.to_string()).collect(),
            champion_main,
        })
    }

    /// Every Legend a deck can be built around (`Pool::legends`), by id.
    pub fn legends(pool: &Pool) -> Vec<String> {
        pool.legends().iter().map(|c| c.id.to_string()).collect()
    }

    fn signatures(&self, main: &[i64], side: &[i64]) -> i64 {
        (0..self.main.len()).filter(|&i| self.signature[i]).map(|i| main[i] + side[i]).sum()
    }

    fn fits(&self, i: usize, main: &[i64], side: &[i64], signatures: i64) -> bool {
        main[i] + side[i] < self.caps[i] && (!self.signature[i] || signatures < MAX_SIGNATURE_CARDS)
    }

    fn check_lengths(&self, main: &[i64], side: &[i64]) -> Result<(), String> {
        if main.len() != self.main.len() || side.len() != self.main.len() {
            return Err(format!("counts for {} and {} cards: this Legend has {}", main.len(), side.len(), self.main.len()));
        }
        Ok(())
    }

    /// Which cards one more main-deck copy may be: none once the main deck holds 40.
    pub fn main_mask(&self, main: &[i64], side: &[i64]) -> Result<Vec<bool>, String> {
        self.check_lengths(main, side)?;
        if main.iter().sum::<i64>() >= MAIN_SIZE {
            return Ok(vec![false; self.main.len()]);
        }
        let signatures = self.signatures(main, side);
        Ok((0..self.main.len()).map(|i| self.fits(i, main, side, signatures)).collect())
    }

    /// Which cards one more sideboard copy may be: none once it holds 10. Stopping is always allowed.
    pub fn side_mask(&self, main: &[i64], side: &[i64]) -> Result<Vec<bool>, String> {
        self.check_lengths(main, side)?;
        if side.iter().sum::<i64>() >= SIDEBOARD_MAX {
            return Ok(vec![false; self.main.len()]);
        }
        let signatures = self.signatures(main, side);
        Ok((0..self.main.len()).map(|i| self.fits(i, main, side, signatures)).collect())
    }

    /// Which battlefields the next may be, given those chosen (R103.4.c: no two of a name).
    pub fn battlefield_mask(&self, chosen: &[usize]) -> Vec<bool> {
        if chosen.len() >= BATTLEFIELDS_PER_DECK as usize {
            return vec![false; self.battlefields.len()];
        }
        (0..self.battlefields.len()).map(|i| !chosen.iter().any(|&c| self.battlefield_names.get(c) == Some(&self.battlefield_names[i]))).collect()
    }

    /// The rune step's options: how many of the 12 runes are the first domain's. The rest
    /// are the second's; a Legend of one domain has one option.
    pub fn rune_options(&self) -> Vec<i64> {
        if self.domains.len() == 1 {
            vec![RUNES]
        } else {
            (0..=RUNES).collect()
        }
    }

    /// Masks for a whole build in a given order, as a trainer teaching the builder a real
    /// list needs them: `main_order` the main deck's copies after the champion's own, as
    /// indices into `main`; `side_order` the sideboard's. Returns the mask before each main
    /// copy, then before each sideboard copy and once more after the last (where only
    /// stopping may be left). Fails at the first copy its mask refuses.
    pub fn sequence_masks(&self, champion: usize, main_order: &[usize], side_order: &[usize]) -> Result<SequenceMasks, String> {
        let n = self.main.len();
        let at = *self.champion_main.get(champion).ok_or_else(|| format!("no champion {champion}"))?;
        let mut main = vec![0i64; n];
        let mut side = vec![0i64; n];
        main[at] = 1;
        let mut main_masks = Vec::with_capacity(main_order.len());
        for (step, &i) in main_order.iter().enumerate() {
            let mask = self.main_mask(&main, &side)?;
            if !mask.get(i).copied().unwrap_or(false) {
                return Err(format!("main deck copy {} ({}) is not allowed there", step + 2, self.main.get(i).map_or("?", String::as_str)));
            }
            main_masks.push(mask);
            main[i] += 1;
        }
        let mut side_masks = Vec::with_capacity(side_order.len() + 1);
        for (step, &i) in side_order.iter().enumerate() {
            let mask = self.side_mask(&main, &side)?;
            if !mask.get(i).copied().unwrap_or(false) {
                return Err(format!("sideboard copy {} ({}) is not allowed there", step + 1, self.main.get(i).map_or("?", String::as_str)));
            }
            side_masks.push(mask);
            side[i] += 1;
        }
        side_masks.push(self.side_mask(&main, &side)?);
        Ok((main_masks, side_masks))
    }

    /// The registration these choices make. `main` and `side` are counts aligned with
    /// `main` (the champion's copy included); `order` lists main indices in the order the
    /// main deck's keys should take, which decides a game's shuffle (port/DETERMINISM.md).
    #[allow(clippy::too_many_arguments)]
    pub fn spec(&self, name: &str, champion: usize, main: &[i64], order: &[usize], first_runes: i64, battlefields: &[usize], side: &[i64]) -> Result<DeckSpec, String> {
        self.check_lengths(main, side)?;
        let champion_id = self.champions.get(champion).ok_or_else(|| format!("no champion {champion}"))?.clone();
        let mut keys: IndexMap<String, i64> = IndexMap::new();
        for i in order.iter().copied().chain(0..self.main.len()) {
            if i < main.len() && main[i] > 0 && !keys.contains_key(&self.main[i]) {
                keys.insert(self.main[i].clone(), main[i]);
            }
        }
        let mut runes = IndexMap::new();
        if !self.rune_options().contains(&first_runes) {
            return Err(format!("no rune split with {first_runes} of the first domain"));
        }
        runes.insert(self.domains[0].clone(), first_runes);
        if let Some(second) = self.domains.get(1) {
            runes.insert(second.clone(), RUNES - first_runes);
        }
        runes.retain(|_, n| *n > 0);
        let bfs = battlefields.iter().map(|&i| self.battlefields.get(i).cloned().ok_or_else(|| format!("no battlefield {i}"))).collect::<Result<Vec<_>, _>>()?;
        let mut sideboard = IndexMap::new();
        for (i, &n) in side.iter().enumerate() {
            if n > 0 {
                sideboard.insert(self.main[i].clone(), n);
            }
        }
        Ok(DeckSpec {
            name: name.to_owned(),
            legend: self.legend.clone(),
            champion: champion_id,
            main: keys,
            battlefields: bfs,
            runes,
            sideboard: if sideboard.is_empty() { None } else { Some(sideboard) },
            extra_legends: None,
        })
    }

    /// A list as counts aligned with `main`: (champion index, main counts, side counts).
    /// Fails on a list of another Legend, or holding a card or champion this space lacks.
    pub fn counts_of(&self, spec: &DeckSpec) -> Result<(usize, Vec<i64>, Vec<i64>), String> {
        if spec.legend != self.legend {
            return Err(format!("a {} list, not {}", spec.legend, self.legend));
        }
        let champion = self.champions.iter().position(|c| *c == spec.champion).ok_or_else(|| format!("{} is not an eligible champion", spec.champion))?;
        let index = |id: &str| self.main.iter().position(|m| m == id).ok_or_else(|| format!("{id} is not an eligible card"));
        let mut main = vec![0i64; self.main.len()];
        for (id, &n) in spec.main.iter().filter(|(_, &n)| n > 0) {
            main[index(id)?] += n;
        }
        let mut side = vec![0i64; self.main.len()];
        for (id, &n) in spec.sideboard.iter().flatten().filter(|(_, &n)| n > 0) {
            side[index(id)?] += n;
        }
        Ok((champion, main, side))
    }
}

/// `blockedCards` (`sim/viewer/builder-rules.ts`) in Rust: for each card of `space.main`,
/// does one more copy in the main deck (`side` false) or sideboard (`side` true) leave
/// `validate_spec` with no error it does not have already, the main deck's size aside?
/// Slow, a whole validation per card: the truth the fast masks are tested against.
pub fn addable_by_validation(pool: &Pool, space: &BuildSpace, spec: &DeckSpec, side: bool) -> Vec<bool> {
    let base: Vec<String> = validate_spec(pool, spec);
    (0..space.main.len()).map(|i| card_addable_by_validation(pool, space, spec, side, i, &base)).collect()
}

/// [`addable_by_validation`] for one card of `space.main`, given `validate_spec(spec)` as `base`.
pub fn card_addable_by_validation(pool: &Pool, space: &BuildSpace, spec: &DeckSpec, side: bool, i: usize, base: &[String]) -> bool {
    let size_error = |e: &str| e.starts_with("mainDeckSize:") || e == "mainDeckTooSmall";
    if !side && crate::deck::main_count(spec) >= MAIN_SIZE {
        return false;
    }
    let id = &space.main[i];
    let mut with = spec.clone();
    if side {
        *with.sideboard.get_or_insert_with(IndexMap::new).entry(id.clone()).or_insert(0) += 1;
    } else {
        *with.main.entry(id.clone()).or_insert(0) += 1;
    }
    validate_spec(pool, &with).iter().all(|e| base.iter().any(|b| b == e) || size_error(e))
}
