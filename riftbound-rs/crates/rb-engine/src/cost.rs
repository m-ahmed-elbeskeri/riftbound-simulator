//! Port of `engine/src/cost.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

// Exported constants to port by hand (as `pub const`, `pub static` or a function):
// - `EMPTY_POOL` (engine/src/cost.ts:12)
// - `FREE` (engine/src/cost.ts:14)

/// TypeScript: `engine/src/cost.ts:16` (`allows`).
pub fn allows(restriction: Option<&PaymentRestriction>, purpose: &PaymentPurpose) -> bool {
    todo!("port engine/src/cost.ts:16 allows")
}

/// TypeScript: `engine/src/cost.ts:53` (`sameRestriction`).
pub(crate) fn same_restriction(a: Option<&PaymentRestriction>, b: Option<&PaymentRestriction>) -> bool {
    todo!("port engine/src/cost.ts:53 sameRestriction")
}

/// Adds resources to the bucket with a matching restriction, creating one if needed.
///
/// TypeScript: `engine/src/cost.ts:69` (`addToBucket`).
pub(crate) fn add_to_bucket(pool: &RunePool, restriction: Option<&PaymentRestriction>, add: &dyn Fn(&ResourceBucket) -> ResourceBucket) -> RunePool {
    todo!("port engine/src/cost.ts:69 addToBucket")
}

/// Two costs summed component-wise. R356.2 stacks additional costs onto a base
/// cost this way, and a compound ability cost ("[1][Fury], exhaust me") is the
/// same sum.
///
/// TypeScript: `engine/src/cost.ts:100` (`addCosts`).
pub fn add_costs(a: &Cost, b: &Cost) -> Cost {
    todo!("port engine/src/cost.ts:100 addCosts")
}

/// TypeScript: `engine/src/cost.ts:113` (`addEnergy`).
pub fn add_energy(pool: &RunePool, amount: i64, restriction: Option<&PaymentRestriction>) -> RunePool {
    todo!("port engine/src/cost.ts:113 addEnergy")
}

/// TypeScript: `engine/src/cost.ts:124` (`addPower`).
pub fn add_power(pool: &RunePool, domain: &Domain, amount: i64, restriction: Option<&PaymentRestriction>) -> RunePool {
    todo!("port engine/src/cost.ts:124 addPower")
}

/// TypeScript: `engine/src/cost.ts:136` (`addUniversalPower`).
pub fn add_universal_power(pool: &RunePool, amount: i64, restriction: Option<&PaymentRestriction>) -> RunePool {
    todo!("port engine/src/cost.ts:136 addUniversalPower")
}

/// Aggregate across every bucket, ignoring restrictions — for display and tests.
///
/// TypeScript: `engine/src/cost.ts:148` (`totals`).
pub fn totals(pool: &RunePool) -> TotalsResult {
    todo!("port engine/src/cost.ts:148 totals")
}

/// Spends `cost` from `pool` for `purpose`, returning the remaining pool, or
/// undefined if it can't be covered.
///
/// Energy and Power are separate currencies (R163.1/163.2) — Power never pays an
/// Energy cost. Spending is greedy along two axes, both for the same reason:
/// always spend the least flexible resource that will do the job, so the more
/// flexible ones survive for later costs.
///
/// TypeScript: `engine/src/cost.ts:188` (`spend`).
pub fn spend(pool: &RunePool, cost: &Cost, purpose: &PaymentPurpose) -> Option<RunePool> {
    todo!("port engine/src/cost.ts:188 spend")
}

/// TypeScript: `engine/src/cost.ts:275` (`canPay`).
pub fn can_pay(pool: &RunePool, cost: &Cost, purpose: &PaymentPurpose) -> bool {
    todo!("port engine/src/cost.ts:275 canPay")
}
