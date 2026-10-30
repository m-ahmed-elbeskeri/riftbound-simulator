/**
 * `npx tsx sim/cli/gen-rust-types.ts [out=riftbound-rs/crates/rb-data/src/generated.rs]`
 *
 * Writes the Rust card types generated from the engine's TypeScript types
 * (`sim/referee/rust-types.ts` explains the mapping). Run it after changing
 * any type a card can hold, then `cargo test` in `riftbound-rs/`.
 */
import { writeFileSync } from "node:fs";
import { RUST_TYPES_FILE, generateRustTypes } from "../referee/rust-types.js";

const out = process.argv[2] ?? RUST_TYPES_FILE;
const { text, summary, merged } = generateRustTypes();
if (merged.length > 0) console.log(`merged union members declared twice:\n  ${merged.join("\n  ")}`);
writeFileSync(out, text);
console.log(`${out}: ${summary}`);
