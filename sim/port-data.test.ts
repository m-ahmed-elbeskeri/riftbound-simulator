/**
 * Phase A2: the Rust port's card data stays in step with the engine. When a
 * card or a card type changes, these fail until the generated files are
 * rewritten:
 *
 *   npx tsx sim/cli/export-cards.ts      # port/cards.json
 *   npx tsx sim/cli/gen-rust-types.ts    # riftbound-rs/crates/rb-data/src/generated.rs
 *
 * and then `cargo test` in riftbound-rs/ checks every card loads in Rust.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CARDS_FILE, cardsExport } from "./referee/cards-export.js";
import { RUST_TYPES_FILE, generateRustTypes } from "./referee/rust-types.js";

describe("port data", () => {
  it("port/cards.json matches the card pool", () => {
    const committed = readFileSync(CARDS_FILE, "utf8");
    // The oracle line names the engine commit; it changes without the cards changing.
    const oracle = (JSON.parse(committed) as { oracle: string | null }).oracle;
    const fresh = cardsExport(oracle).text;
    expect(fresh === committed, "port/cards.json is out of date: run `npx tsx sim/cli/export-cards.ts`").toBe(true);
  });

  it("the Rust card types match the engine's TypeScript types", () => {
    const committed = readFileSync(RUST_TYPES_FILE, "utf8");
    const fresh = generateRustTypes().text;
    expect(fresh === committed, "generated.rs is out of date: run `npx tsx sim/cli/gen-rust-types.ts`").toBe(true);
  });
});
