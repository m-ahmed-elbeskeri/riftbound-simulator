//! `rb-diff`: replay the TypeScript engine's recordings on the Rust engine.
//!
//! ```text
//! cargo run -p rb-diff --release -- golden [--dir ../port/golden] [--file NAME] [--show N] [--report PATH]
//! cargo run -p rb-diff --release -- traces [--dir ../port/traces] [--show N] [--report PATH]
//! cargo run -p rb-diff --release -- states [--dir ../port/golden] [--show N]
//! ```
//!
//! Prints how many scenarios (or traces) pass, stop at a stub that is not
//! ported yet, or differ; which stubs block the most; and the first N
//! differences in full. The report is JSON, one entry per scenario or trace.

fn main() {
    rb_diff::cli::run(std::env::args().collect());
}
