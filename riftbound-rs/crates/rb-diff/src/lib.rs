//! The differential harness (plan A1, A5, A6): replays what the TypeScript
//! engine recorded (golden scenarios, traces) on `rb-engine` and reports the
//! first place they part. The TypeScript is the oracle: a mismatch means the
//! Rust is wrong unless a person decides otherwise (`port/MISMATCHES.md`).

pub mod cli;
pub mod golden;
pub mod legal;
pub mod summary;
pub mod traces;

use std::any::Any;
use std::panic::{catch_unwind, AssertUnwindSafe};

/// The text of a panic, as `(err as Error).message` reads a thrown error.
pub fn panic_message(payload: &Box<dyn Any + Send>) -> String {
    if let Some(s) = payload.downcast_ref::<&str>() {
        (*s).to_owned()
    } else if let Some(s) = payload.downcast_ref::<String>() {
        s.clone()
    } else {
        "(non-string panic)".to_owned()
    }
}

/// Run engine code, turning a panic (the Rust form of a TypeScript `throw`,
/// or an unported `todo!()`) into its message.
pub fn guarded<T>(f: impl FnOnce() -> T) -> Result<T, String> {
    catch_unwind(AssertUnwindSafe(f)).map_err(|p| panic_message(&p))
}

/// Silence the default panic printout: the harness catches every panic and
/// reports it itself.
pub fn quiet_panics() {
    std::panic::set_hook(Box::new(|_| {}));
}

/// How one scenario or trace went.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(tag = "result", rename_all = "camelCase")]
pub enum Outcome {
    Pass { steps: usize },
    /// A stub not ported yet was reached: not a mismatch, just not there yet.
    Unported { step: usize, at: String },
    Mismatch { step: usize, what: String, expected: String, got: String, detail: Vec<String> },
}

impl Outcome {
    pub fn label(&self) -> &'static str {
        match self {
            Outcome::Pass { .. } => "pass",
            Outcome::Unported { .. } => "unported",
            Outcome::Mismatch { .. } => "mismatch",
        }
    }
}
