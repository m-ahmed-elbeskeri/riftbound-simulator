//! Observations as NumPy arrays (plan/PLAN.md B2; the format is `port/OBS.md`).
//!
//! NumPy allocates the arrays once; each `observe` overwrites them from the worker
//! threads, with the interpreter released, through the pointers NumPy gave. No
//! JSON, no `numpy` crate to keep in step with PyO3, and no allocation per step.
//! Python holds the same arrays between calls, so anything kept across a step has
//! to be copied: `port/OBS.md` says so too.

use pyo3::prelude::*;
use pyo3::types::{PyDict, PyList};
use rb_sim::obs::cards::{col, CARD_TYPES, DOMAINS, KEYWORDS};
use rb_sim::obs::{self, GameObs, ObsCards, ABILITY_CAP, ABILITY_EFFECT_LEN, CARD_EFFECT_LEN, DECK_CAP, GAINED_CAP, HIDDEN_CAP, REF_TABLES, TABLES};

pub(crate) fn zeros<'py>(py: Python<'py>, shape: Vec<usize>, dtype: &str) -> PyResult<(Bound<'py, PyAny>, usize)> {
    let numpy = py.import("numpy")?;
    let array = numpy.call_method1("zeros", (pyo3::types::PyTuple::new(py, shape)?, dtype))?;
    let pointer: usize = array.getattr("ctypes")?.getattr("data")?.extract()?;
    Ok((array, pointer))
}

/// The arrays one environment overwrites, and where NumPy put them.
pub struct ObsBuffers {
    pub dict: Py<PyDict>,
    tables: Vec<usize>,
    masks: Vec<usize>,
    ability_effect: usize,
    gained_effect: usize,
    actor: usize,
    awaiting: usize,
}

impl ObsBuffers {
    pub fn allocate(py: Python<'_>, games: usize) -> PyResult<ObsBuffers> {
        let dict = PyDict::new(py);
        let (mut tables, mut masks) = (Vec::with_capacity(TABLES.len()), Vec::with_capacity(TABLES.len()));
        for t in TABLES {
            let (values, pointer) = zeros(py, vec![games, t.capacity, t.columns.len()], "int16")?;
            dict.set_item(t.name, values)?;
            tables.push(pointer);
            let (mask, pointer) = zeros(py, vec![games, t.capacity], "bool")?;
            dict.set_item(format!("{}_mask", t.name), mask)?;
            masks.push(pointer);
        }
        let (array, ability_effect) = zeros(py, vec![games, ABILITY_CAP, ABILITY_EFFECT_LEN], "int16")?;
        dict.set_item("ability_effect", array)?;
        let (array, gained_effect) = zeros(py, vec![games, GAINED_CAP, ABILITY_EFFECT_LEN], "int16")?;
        dict.set_item("gained_effect", array)?;
        let (array, actor) = zeros(py, vec![games], "int8")?;
        dict.set_item("actor", array)?;
        let (array, awaiting) = zeros(py, vec![games], "bool")?;
        dict.set_item("awaiting", array)?;
        Ok(ObsBuffers { dict: dict.unbind(), tables, masks, ability_effect, gained_effect, actor, awaiting })
    }

    /// Game `game`'s part of every array.
    ///
    /// # Safety
    /// `game` is in range for these arrays, the dict keeps them alive, and only one
    /// thread holds a view of any one game at a time.
    pub unsafe fn view(&self, game: usize) -> GameObs<'_> {
        let tables = TABLES
            .iter()
            .zip(&self.tables)
            .map(|(t, &base)| {
                let size = t.size();
                std::slice::from_raw_parts_mut((base as *mut i16).add(game * size), size)
            })
            .collect();
        let masks = TABLES
            .iter()
            .zip(&self.masks)
            .map(|(t, &base)| std::slice::from_raw_parts_mut((base as *mut u8).add(game * t.capacity), t.capacity))
            .collect();
        let effect_size = ABILITY_CAP * ABILITY_EFFECT_LEN;
        let gained_size = GAINED_CAP * ABILITY_EFFECT_LEN;
        GameObs {
            tables,
            masks,
            ability_effect: std::slice::from_raw_parts_mut((self.ability_effect as *mut i16).add(game * effect_size), effect_size),
            gained_effect: std::slice::from_raw_parts_mut((self.gained_effect as *mut i16).add(game * gained_size), gained_size),
        }
    }

    /// # Safety
    /// As [`view`](Self::view).
    pub unsafe fn set_decision(&self, game: usize, seat: Option<usize>) {
        *(self.actor as *mut i8).add(game) = seat.map_or(-1, |s| s as i8);
        *(self.awaiting as *mut u8).add(game) = u8::from(seat.is_some());
    }
}

/// The training labels' arrays, freshly made: never network inputs.
pub struct LabelBuffers {
    pub dict: Py<PyDict>,
    hidden: usize,
    opp_deck: usize,
    last: usize,
}

impl LabelBuffers {
    pub fn allocate(py: Python<'_>, games: usize) -> PyResult<LabelBuffers> {
        let dict = PyDict::new(py);
        let (array, hidden) = zeros(py, vec![games, HIDDEN_CAP], "int16")?;
        dict.set_item("hidden_truth", array)?;
        let (array, opp_deck) = zeros(py, vec![games, DECK_CAP, 2], "int16")?;
        dict.set_item("opp_deck", array)?;
        let (array, last) = zeros(py, vec![games, 3], "int16")?;
        dict.set_item("last_move", array)?;
        Ok(LabelBuffers { dict: dict.unbind(), hidden, opp_deck, last })
    }

    /// # Safety
    /// `game` is in range, and only one thread touches a game at a time.
    pub unsafe fn hidden(&self, game: usize) -> &mut [i16] {
        std::slice::from_raw_parts_mut((self.hidden as *mut i16).add(game * HIDDEN_CAP), HIDDEN_CAP)
    }

    /// # Safety
    /// As [`hidden`](Self::hidden).
    pub unsafe fn opp_deck(&self, game: usize) -> &mut [i16] {
        std::slice::from_raw_parts_mut((self.opp_deck as *mut i16).add(game * DECK_CAP * 2), DECK_CAP * 2)
    }

    /// # Safety
    /// As [`hidden`](Self::hidden).
    pub unsafe fn last(&self, game: usize) -> &mut [i16] {
        std::slice::from_raw_parts_mut((self.last as *mut i16).add(game * 3), 3)
    }
}

/// Every table's name, capacity and columns, the enums, and the effect
/// vocabulary: what a network needs to read the arrays by name.
#[pyfunction]
pub fn obs_schema<'py>(py: Python<'py>) -> PyResult<Bound<'py, PyDict>> {
    let out = PyDict::new(py);
    let tables = PyDict::new(py);
    for t in TABLES {
        let d = PyDict::new(py);
        d.set_item("capacity", t.capacity)?;
        d.set_item("columns", t.columns.to_vec())?;
        tables.set_item(t.name, d)?;
    }
    out.set_item("tables", tables)?;
    out.set_item("ref_tables", REF_TABLES.iter().map(|&i| TABLES[i].name).collect::<Vec<_>>())?;
    out.set_item("ability_effect_len", ABILITY_EFFECT_LEN)?;
    out.set_item("card_effect_len", CARD_EFFECT_LEN)?;
    out.set_item("zones", obs::ZONES.to_vec())?;
    out.set_item("verbs", obs::VERBS.to_vec())?;
    out.set_item("prompts", obs::PROMPTS.to_vec())?;
    out.set_item("phases", obs::PHASES.to_vec())?;
    out.set_item("events", obs::EVENT_NAMES.to_vec())?;
    out.set_item("keywords", KEYWORDS.iter().map(|k| serde_json::to_value(k).expect("a keyword serializes").as_str().expect("a keyword is a string").to_owned()).collect::<Vec<_>>())?;
    out.set_item("domains", DOMAINS.iter().map(|d| rb_engine::state::domain_key(d)).collect::<Vec<_>>())?;
    out.set_item("card_types", CARD_TYPES.iter().map(|t| serde_json::to_value(t).expect("a type serializes").as_str().expect("a type is a string").to_owned()).collect::<Vec<_>>())?;
    let table = ObsCards::standard();
    out.set_item("effect_vocab", PyList::new(py, &table.vocab)?)?;
    out.set_item("tag_vocab", PyList::new(py, &table.tag_vocab)?)?;
    Ok(out)
}

/// The static card table: `stats` `[n_cards, n_stat]` int16, `effects`
/// `[n_cards, card_effect_len]` packed tokens, `tags` `[n_cards, 4]`, and each
/// row's `ids` and `names`. Rows 0 to 2 are nothing, hidden and unknown.
#[pyfunction]
pub fn card_table<'py>(py: Python<'py>) -> PyResult<Bound<'py, PyDict>> {
    let table = ObsCards::standard();
    let out = PyDict::new(py);
    let n = table.len();
    let copy = |name: &str, shape: Vec<usize>, data: &[i16]| -> PyResult<()> {
        let (array, pointer) = zeros(py, shape, "int16")?;
        // SAFETY: NumPy just allocated exactly this many int16 values for this shape.
        unsafe { std::ptr::copy_nonoverlapping(data.as_ptr(), pointer as *mut i16, data.len()) };
        out.set_item(name, array)
    };
    copy("stats", vec![n, col::COUNT], &table.stats)?;
    copy("effects", vec![n, CARD_EFFECT_LEN], &table.effects)?;
    copy("tags", vec![n, 4], &table.card_tags)?;
    out.set_item("stat_columns", col::NAMES.to_vec())?;
    out.set_item("ids", PyList::new(py, &table.ids)?)?;
    out.set_item("names", PyList::new(py, &table.names)?)?;
    out.set_item("longest_effect", table.longest_effect)?;
    out.set_item("cards_cut", PyList::new(py, &table.cards_cut_names)?)?;
    Ok(out)
}
