//! The learned deck builder's action space from Python (plan C7a, `python/rift/builder.py`):
//! `rb_sim::build_space`. Every legality question the builder asks is answered here, so the
//! Python side holds no deck rule of its own: it scores the choices these masks leave open.

use pyo3::exceptions::PyValueError;
use pyo3::prelude::*;
use rb_sim::build_space::{addable_by_validation, BuildSpace as Space};
use rb_sim::{validate_spec, DeckSpec, Pool};

use crate::obs::zeros;

/// Rows of bools as a NumPy bool array `(rows, width)`.
fn bool_array<'py>(py: Python<'py>, rows: &[Vec<bool>], width: usize) -> PyResult<Bound<'py, PyAny>> {
    let (array, pointer) = zeros(py, vec![rows.len(), width], "bool")?;
    let flat: Vec<u8> = rows.iter().flat_map(|r| r.iter().map(|&b| u8::from(b))).collect();
    if flat.len() != rows.len() * width {
        return Err(PyValueError::new_err("ragged mask rows"));
    }
    // SAFETY: NumPy just allocated exactly rows * width one-byte bools.
    unsafe { std::ptr::copy_nonoverlapping(flat.as_ptr(), pointer as *mut u8, flat.len()) };
    Ok(array)
}

fn err(e: String) -> PyErr {
    PyValueError::new_err(e)
}

/// One Legend's build steps (`rb_sim::build_space::BuildSpace`). Counts are aligned with `main`.
#[pyclass(name = "BuildSpace", module = "rb_py")]
pub struct BuildSpace {
    space: Space,
}

#[pymethods]
impl BuildSpace {
    #[new]
    fn new(legend: &str) -> PyResult<Self> {
        Ok(BuildSpace { space: Space::new(Pool::standard(), legend).map_err(err)? })
    }

    /// Every Legend a deck can be built around, by id.
    #[staticmethod]
    fn legends() -> Vec<String> {
        Space::legends(Pool::standard())
    }

    #[getter]
    fn legend(&self) -> String {
        self.space.legend.clone()
    }
    #[getter]
    fn domains(&self) -> Vec<String> {
        self.space.domains.clone()
    }
    #[getter]
    fn champions(&self) -> Vec<String> {
        self.space.champions.clone()
    }
    #[getter]
    fn main(&self) -> Vec<String> {
        self.space.main.clone()
    }
    #[getter]
    fn battlefields(&self) -> Vec<String> {
        self.space.battlefields.clone()
    }
    /// Where each champion sits in `main`.
    #[getter]
    fn champion_main(&self) -> Vec<usize> {
        self.space.champion_main.clone()
    }

    /// One more main-deck copy: which cards it may be.
    fn main_mask(&self, main: Vec<i64>, side: Vec<i64>) -> PyResult<Vec<bool>> {
        self.space.main_mask(&main, &side).map_err(err)
    }

    /// One more sideboard copy: which cards it may be. Stopping is always allowed.
    fn side_mask(&self, main: Vec<i64>, side: Vec<i64>) -> PyResult<Vec<bool>> {
        self.space.side_mask(&main, &side).map_err(err)
    }

    /// `main_mask` (`side=False`) or `side_mask` for a batch of lists: a bool array `(B, len(main))`.
    #[pyo3(signature = (main, side, sideboard=false))]
    fn masks<'py>(&self, py: Python<'py>, main: Vec<Vec<i64>>, side: Vec<Vec<i64>>, sideboard: bool) -> PyResult<Bound<'py, PyAny>> {
        if main.len() != side.len() {
            return Err(PyValueError::new_err("as many side rows as main rows"));
        }
        let rows = main.iter().zip(&side).map(|(m, s)| if sideboard { self.space.side_mask(m, s) } else { self.space.main_mask(m, s) }).collect::<Result<Vec<_>, _>>().map_err(err)?;
        bool_array(py, &rows, self.space.main.len())
    }

    fn battlefield_mask(&self, chosen: Vec<usize>) -> Vec<bool> {
        self.space.battlefield_mask(&chosen)
    }

    /// How many of the 12 runes may be the first domain's.
    fn rune_options(&self) -> Vec<i64> {
        self.space.rune_options()
    }

    /// Masks for a whole build in this order (a trainer's teacher forcing): bool arrays
    /// `(len(main_order), len(main))` and `(len(side_order) + 1, len(main))`. Refuses a copy
    /// its mask does not allow.
    fn sequence_masks<'py>(&self, py: Python<'py>, champion: usize, main_order: Vec<usize>, side_order: Vec<usize>) -> PyResult<(Bound<'py, PyAny>, Bound<'py, PyAny>)> {
        let (main, side) = self.space.sequence_masks(champion, &main_order, &side_order).map_err(err)?;
        let n = self.space.main.len();
        Ok((bool_array(py, &main, n)?, bool_array(py, &side, n)?))
    }

    /// The registration as DeckSpec JSON text. `main` and `side` are counts (the champion's
    /// copy included), `order` the main indices in the order the main deck's keys take.
    #[pyo3(signature = (name, champion, main, order, first_runes, battlefields, side))]
    #[allow(clippy::too_many_arguments)]
    fn spec_json(&self, name: &str, champion: usize, main: Vec<i64>, order: Vec<usize>, first_runes: i64, battlefields: Vec<usize>, side: Vec<i64>) -> PyResult<String> {
        let spec = self.space.spec(name, champion, &main, &order, first_runes, &battlefields, &side).map_err(err)?;
        Ok(serde_json::to_string(&spec).expect("a deck serializes"))
    }

    /// A list as (champion index, main counts, side counts). Refuses one this space cannot build.
    fn counts_of(&self, deck_json: &str) -> PyResult<(usize, Vec<i64>, Vec<i64>)> {
        let spec = DeckSpec::from_json(deck_json).map_err(err)?;
        self.space.counts_of(&spec).map_err(err)
    }

    /// The slow truth the masks are tested against: `validate_spec` asked about this list with
    /// each card added once more, to the main deck or (`side`) the sideboard.
    #[pyo3(signature = (deck_json, side=false))]
    fn addable_by_validation(&self, deck_json: &str, side: bool) -> PyResult<Vec<bool>> {
        let spec = DeckSpec::from_json(deck_json).map_err(err)?;
        let pool = Pool::standard();
        if pool.get(&spec.champion).is_none() || spec.main.keys().chain(spec.sideboard.iter().flatten().map(|(k, _)| k)).any(|id| pool.get(id).is_none()) {
            return Err(PyValueError::new_err(format!("unknown cards: {:?}", validate_spec(pool, &spec))));
        }
        Ok(addable_by_validation(pool, &self.space, &spec, side))
    }
}
