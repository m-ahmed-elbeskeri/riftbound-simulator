//! Port of `engine/src/cost.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(clippy::too_many_arguments)]

use crate::prelude::*;

/// `DOMAINS` (engine/src/state.ts:33), as the keys a `PowerCount` uses. The
/// fixed order `spend` and `totals` walk.
pub(crate) const DOMAIN_KEYS: [&str; 6] = ["fury", "calm", "mind", "body", "chaos", "order"];

/// A `Domain` as the key a `PowerCount` record uses.
pub(crate) fn domain_key(domain: &Domain) -> &'static str {
    match domain {
        Domain::Fury => "fury",
        Domain::Calm => "calm",
        Domain::Mind => "mind",
        Domain::Body => "body",
        Domain::Chaos => "chaos",
        Domain::Order => "order",
    }
}

/// A `PlayerId` as the string TypeScript compares it as (record keys, `CardId`s).
pub(crate) fn player_key(player: &PlayerId) -> &'static str {
    match player {
        PlayerId::P1 => "p1",
        PlayerId::P2 => "p2",
        PlayerId::P3 => "p3",
        PlayerId::P4 => "p4",
    }
}

/// A string read back as a `PlayerId` (`earlier as PlayerId`), if it is one.
pub(crate) fn parse_player(id: &str) -> Option<PlayerId> {
    match id {
        "p1" => Some(PlayerId::P1),
        "p2" => Some(PlayerId::P2),
        "p3" => Some(PlayerId::P3),
        "p4" => Some(PlayerId::P4),
        _ => None,
    }
}

/// `EMPTY_POOL` (engine/src/cost.ts:12).
pub fn empty_pool() -> RunePool {
    RunePool { buckets: Vec::new() }
}

/// `FREE` (engine/src/cost.ts:14): `{ energy: 0, power: {}, anyPower: 0 }`.
pub fn free() -> Cost {
    Cost { energy: 0, power: IndexMap::default(), any_power: 0 }
}

fn in_showdown(purpose: &PaymentPurpose) -> Option<bool> {
    match purpose {
        PaymentPurpose::PlayCard { in_showdown, .. } => *in_showdown,
        PaymentPurpose::ActivateAbility { in_showdown, .. } => *in_showdown,
        PaymentPurpose::Hide { in_showdown } => *in_showdown,
    }
}

/// TypeScript: `engine/src/cost.ts:16` (`allows`).
pub fn allows(restriction: Option<&PaymentRestriction>, purpose: &PaymentPurpose) -> bool {
    let Some(restriction) = restriction else {
        return true;
    };

    match restriction {
        // R323 — "only during showdowns", which is a fact about the moment rather
        // than about what is being bought.
        PaymentRestriction::OnlyDuringShowdown {} => in_showdown(purpose) == Some(true),

        PaymentRestriction::OnlyCardType { card_type, or_its_abilities, or_card_type } => {
            if let PaymentPurpose::PlayCard { card_type: bought, .. } = purpose {
                return bought == card_type || Some(*bought) == *or_card_type;
            }
            // "…or use gear abilities" — an activated ability counts only when the
            // restriction says so, and only for a source of the named type.
            if or_its_abilities.is_some() {
                return matches!(
                    purpose,
                    PaymentPurpose::ActivateAbility { source_type: Some(source_type), .. } if source_type == card_type
                );
            }
            false
        }
    }
}

/// TypeScript: `engine/src/cost.ts:53` (`sameRestriction`).
pub(crate) fn same_restriction(a: Option<&PaymentRestriction>, b: Option<&PaymentRestriction>) -> bool {
    let (Some(a), Some(b)) = (a, b) else {
        return a.is_none() && b.is_none();
    };
    match (a, b) {
        (PaymentRestriction::OnlyDuringShowdown {}, PaymentRestriction::OnlyDuringShowdown {}) => true,
        (
            PaymentRestriction::OnlyCardType { card_type: a_type, or_its_abilities: a_its, or_card_type: a_or },
            PaymentRestriction::OnlyCardType { card_type: b_type, or_its_abilities: b_its, or_card_type: b_or },
        ) => a_type == b_type && a_its == b_its && a_or == b_or,
        _ => false,
    }
}

/// Adds resources to the bucket with a matching restriction, creating one if needed.
///
/// TypeScript: `engine/src/cost.ts:69` (`addToBucket`).
pub(crate) fn add_to_bucket(pool: &RunePool, restriction: Option<&PaymentRestriction>, add: &dyn Fn(&ResourceBucket) -> ResourceBucket) -> RunePool {
    let index = pool
        .buckets
        .iter()
        .position(|bucket| same_restriction(bucket.restriction.as_ref(), restriction));

    match index {
        None => {
            let fresh = ResourceBucket {
                restriction: restriction.cloned(),
                energy: 0,
                power: IndexMap::default(),
                universal_power: 0,
            };
            let mut buckets = pool.buckets.clone();
            buckets.push(add(&fresh));
            RunePool { buckets }
        }
        Some(index) => RunePool {
            buckets: pool
                .buckets
                .iter()
                .enumerate()
                .map(|(i, bucket)| if i == index { add(bucket) } else { bucket.clone() })
                .collect(),
        },
    }
}

/// Two costs summed component-wise. R356.2 stacks additional costs onto a base
/// cost this way, and a compound ability cost ("[1][Fury], exhaust me") is the
/// same sum.
///
/// TypeScript: `engine/src/cost.ts:100` (`addCosts`).
pub fn add_costs(a: &Cost, b: &Cost) -> Cost {
    // Key order matters (port/DETERMINISM.md section 1): a domain new to `a`
    // goes to the end, an existing one keeps its place.
    let mut power = a.power.clone();
    for (domain, amount) in &b.power {
        let before = power.get(domain).copied().unwrap_or(0);
        power.insert(domain.clone(), before + amount);
    }
    Cost {
        energy: a.energy + b.energy,
        power,
        any_power: a.any_power + b.any_power,
    }
}

/// TypeScript: `engine/src/cost.ts:113` (`addEnergy`).
pub fn add_energy(pool: &RunePool, amount: i64, restriction: Option<&PaymentRestriction>) -> RunePool {
    add_to_bucket(pool, restriction, &|bucket: &ResourceBucket| ResourceBucket {
        energy: bucket.energy + amount,
        ..bucket.clone()
    })
}

/// TypeScript: `engine/src/cost.ts:124` (`addPower`).
pub fn add_power(pool: &RunePool, domain: &Domain, amount: i64, restriction: Option<&PaymentRestriction>) -> RunePool {
    let key = domain_key(domain);
    add_to_bucket(pool, restriction, &|bucket: &ResourceBucket| {
        let mut power = bucket.power.clone();
        let before = power.get(key).copied().unwrap_or(0);
        power.insert(key.to_string().into(), before + amount);
        ResourceBucket { power, ..bucket.clone() }
    })
}

/// TypeScript: `engine/src/cost.ts:136` (`addUniversalPower`).
pub fn add_universal_power(pool: &RunePool, amount: i64, restriction: Option<&PaymentRestriction>) -> RunePool {
    add_to_bucket(pool, restriction, &|bucket: &ResourceBucket| ResourceBucket {
        universal_power: bucket.universal_power + amount,
        ..bucket.clone()
    })
}

/// Aggregate across every bucket, ignoring restrictions — for display and tests.
///
/// TypeScript: `engine/src/cost.ts:148` (`totals`).
pub fn totals(pool: &RunePool) -> TotalsResult {
    let mut power: IndexMap<Str, i64> = IndexMap::default();
    let mut energy = 0;
    let mut universal_power = 0;

    for bucket in &pool.buckets {
        energy += bucket.energy;
        universal_power += bucket.universal_power;
        for domain in DOMAIN_KEYS {
            let held = bucket.power.get(domain).copied().unwrap_or(0);
            if held > 0 {
                let before = power.get(domain).copied().unwrap_or(0);
                power.insert(domain.to_string().into(), before + held);
            }
        }
    }

    TotalsResult { energy, power, universal_power }
}

/// `WorkingBucket` (engine/src/cost.ts:171).
struct WorkingBucket {
    restriction: Option<PaymentRestriction>,
    eligible: bool,
    energy: i64,
    power: IndexMap<Str, i64>,
    universal_power: i64,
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
    let mut working: Vec<WorkingBucket> = pool
        .buckets
        .iter()
        .map(|bucket| WorkingBucket {
            restriction: bucket.restriction.clone(),
            eligible: allows(bucket.restriction.as_ref(), purpose),
            energy: bucket.energy,
            power: bucket.power.clone(),
            universal_power: bucket.universal_power,
        })
        .collect();

    // Restricted buckets first: they're spendable on less, so holding them back
    // tends to waste them. (A stable sort, as V8's is.)
    let mut spendable: Vec<usize> = (0..working.len()).filter(|&i| working[i].eligible).collect();
    spendable.sort_by(|&a, &b| {
        let a_restricted = working[a].restriction.is_some() as i64;
        let b_restricted = working[b].restriction.is_some() as i64;
        (b_restricted - a_restricted).cmp(&0)
    });

    let mut energy_owed = cost.energy;
    for &i in &spendable {
        if energy_owed == 0 {
            break;
        }
        let bucket = &mut working[i];
        let taken = bucket.energy.min(energy_owed);
        bucket.energy -= taken;
        energy_owed -= taken;
    }
    if energy_owed > 0 {
        return None;
    }

    // Domain requirements: matching Power first, universal Power only for the gap.
    for domain in DOMAIN_KEYS {
        let mut owed = cost.power.get(domain).copied().unwrap_or(0);
        if owed == 0 {
            continue;
        }

        for &i in &spendable {
            if owed == 0 {
                break;
            }
            let bucket = &mut working[i];
            let held = bucket.power.get(domain).copied().unwrap_or(0);
            let taken = held.min(owed);
            // Written even when absent: TS's `bucket.power[domain] = (… ?? 0) - taken`.
            bucket.power.insert(domain.to_string().into(), held - taken);
            owed -= taken;
        }
        for &i in &spendable {
            if owed == 0 {
                break;
            }
            let bucket = &mut working[i];
            let taken = bucket.universal_power.min(owed);
            bucket.universal_power -= taken;
            owed -= taken;
        }

        if owed > 0 {
            return None;
        }
    }

    // [A] requirements accept anything, so drain plain domain Power before
    // touching universal Power.
    let mut any_owed = cost.any_power;
    for &i in &spendable {
        let bucket = &mut working[i];
        for domain in DOMAIN_KEYS {
            if any_owed == 0 {
                break;
            }
            let held = bucket.power.get(domain).copied().unwrap_or(0);
            let taken = held.min(any_owed);
            bucket.power.insert(domain.to_string().into(), held - taken);
            any_owed -= taken;
        }
    }
    for &i in &spendable {
        if any_owed == 0 {
            break;
        }
        let bucket = &mut working[i];
        let taken = bucket.universal_power.min(any_owed);
        bucket.universal_power -= taken;
        any_owed -= taken;
    }
    if any_owed > 0 {
        return None;
    }

    Some(RunePool {
        buckets: working
            .into_iter()
            .map(|bucket| ResourceBucket {
                restriction: bucket.restriction,
                energy: bucket.energy,
                power: bucket.power,
                universal_power: bucket.universal_power,
            })
            .collect(),
    })
}

/// TypeScript: `engine/src/cost.ts:275` (`canPay`).
pub fn can_pay(pool: &RunePool, cost: &Cost, purpose: &PaymentPurpose) -> bool {
    spend(pool, cost, purpose).is_some()
}
