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

/** The file as committed, with CRLF checkouts read as LF (.gitattributes pins LF, but be safe). */
const committedText = (path: string): string => readFileSync(path, "utf8").replace(/\r\n/g, "\n");

describe("port data", () => {
  it("port/cards.json matches the card pool", () => {
    const committed = committedText(CARDS_FILE);
    // The oracle line names the engine commit; it changes without the cards changing.
    const oracle = (JSON.parse(committed) as { oracle: string | null }).oracle;
    const fresh = cardsExport(oracle).text;
    expect(fresh === committed, "port/cards.json is out of date: run `npx tsx sim/cli/export-cards.ts`").toBe(true);
  });

  it("the Rust card types match the engine's TypeScript types", () => {
    const committed = committedText(RUST_TYPES_FILE);
    const fresh = generateRustTypes().text;
    expect(fresh === committed, "generated.rs is out of date: run `npx tsx sim/cli/gen-rust-types.ts`").toBe(true);
  });
});
