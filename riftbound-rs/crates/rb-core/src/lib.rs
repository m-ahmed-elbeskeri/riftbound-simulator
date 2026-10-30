//! What the Rust engine shares with the referee (plan/PLAN.md, A3 step 1):
//! canonical JSON and its hash ([`canon`]), and the simulator's RNG
//! ([`rng`]). Both are bit for bit the TypeScript in `engine/referee/canon.ts`
//! and `sim/rng.ts`, checked against `port/rng-vectors.json` and the hashes
//! the TypeScript recorded in traces and golden scenarios.

pub mod canon;
pub mod rng;

pub use canon::{canon, canon_value, fnv64, hash_lines, hash_of, hash_value};
pub use rng::{mix, pick, shuffle, Rng};
