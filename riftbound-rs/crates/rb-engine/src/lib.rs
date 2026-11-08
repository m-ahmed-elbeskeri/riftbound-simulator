//! The Riftbound engine in Rust (plan/PLAN.md, Phase A): a port of the
//! TypeScript rules engine in `engine/src`, module for module, checked
//! against it by `rb-diff` (port/README.md). Conventions: `port/BRIEF.md`.
//!
//! This file is rewritten by `sim/cli/gen-rust-stubs.ts`; the modules are not.

pub mod prelude;

pub mod abilities;
pub mod abilities_effects;
pub mod abilities_ops_1;
pub mod abilities_ops_2;
pub mod abilities_ops_3;
pub mod abilities_ops_4;
pub mod actions;
pub mod builders;
pub mod chain;
pub mod channel;
pub mod combat;
pub mod concede;
pub mod conditions;
pub mod cost;
pub mod costing;
pub mod decisions;
pub mod deck;
pub mod draw;
pub mod enter;
pub mod events;
pub mod hidden;
pub mod layers;
pub mod leave;
pub mod legal;
pub mod r#match;
pub mod mighty;
pub mod modes_of_play;
pub mod pay_now;
pub mod play;
pub mod replacements;
pub mod restrictions;
pub mod scoring;
pub mod show_off;
pub mod showdown;
pub mod state;
pub mod tags;
pub mod tasks;
pub mod tokens;
pub mod trash;
pub mod triggers;
pub mod turn;
pub mod zones;
