//! Port of `engine/src/chain.ts` (plan A3/A4; conventions in `port/BRIEF.md`).
//!
//! Generated as a skeleton by `sim/cli/gen-rust-stubs.ts`: every exported
//! function with its signature and a `todo!()` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless `port/PORT-LOG.md` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;

/// R359.3.d — a spell that leaves the chain goes to its owner's trash. The one
/// place that happens, so that a replacement has one place to intercede: today
/// only [Flow]'s R829.1.b.1, recorded on the item as it was played.
///
/// A triggered ability has no card to move, so this is spells only; its source
/// stays wherever it is.
///
/// TypeScript: `engine/src/chain.ts:164` (`leaveChain`).
pub fn leave_chain(state: &GameState, item: &ChainItem, reason: &ChainExit) -> LeaveChainResult {
    todo!("port engine/src/chain.ts:164 leaveChain")
}

/// What a chain item is identified by on the board — its card either way.
///
/// TypeScript: `engine/src/chain.ts:262` (`chainItemCardId`).
pub fn chain_item_card_id(item: &ChainItem) -> String {
    todo!("port engine/src/chain.ts:262 chainItemCardId")
}

/// What "here" resolves to for a chain item: where its source is, or where it
/// stood when it triggered if it has since died (R323.4). Answering both cases
/// the same way means an effect never has to ask whether its source survived.
///
/// TypeScript: `engine/src/chain.ts:271` (`sourceLocationOf`).
pub fn source_location_of(state: &GameState, item: &ChainItem) -> Option<Location> {
    todo!("port engine/src/chain.ts:271 sourceLocationOf")
}

/// A chain item's source's Might: current if it is still on the board, else the
/// value noted when it died (R323.4). R711 would give printed Might for a card
/// sitting in the trash, which is a different question from what this one was
/// when its own death trigger fired.
///
/// TypeScript: `engine/src/chain.ts:290` (`sourceMightOf`).
pub fn source_might_of(state: &GameState, item: &ChainItem) -> Option<i64> {
    todo!("port engine/src/chain.ts:290 sourceMightOf")
}

/// TypeScript: `engine/src/chain.ts:299` (`chainExists`).
pub fn chain_exists(state: &GameState) -> bool {
    todo!("port engine/src/chain.ts:299 chainExists")
}

/// R331 — Closed while a chain exists, Open otherwise.
///
/// TypeScript: `engine/src/chain.ts:304` (`isClosedState`).
pub fn is_closed_state(state: &GameState) -> bool {
    todo!("port engine/src/chain.ts:304 isClosedState")
}

/// TypeScript: `engine/src/chain.ts:308` (`newestItem`).
pub fn newest_item(state: &GameState) -> Option<ChainItem> {
    todo!("port engine/src/chain.ts:308 newestItem")
}
