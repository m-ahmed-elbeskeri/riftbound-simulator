/**
 * `npx tsx sim/cli/gen-rust-stubs.ts [--force]`
 *
 * Plan A3: the skeleton of the Rust engine, `riftbound-rs/crates/rb-engine`.
 * One Rust module per rules module of `engine/src`, holding every exported
 * function with its signature translated (`sim/referee/rust-types.ts`) and a
 * `todo!()` body. The TypeScript modules import each other in cycles, so
 * porting agents can only work in parallel if every module's functions
 * already exist to be called: each agent then fills in the bodies of the
 * files it owns (port/BRIEF.md).
 *
 * A module file that already exists is left alone (it holds ported code);
 * `--force` rewrites them all, which throws that work away. `lib.rs` and
 * the stub index (`port/STUBS.md`) are always rewritten.
 */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { generateRustStubs } from "../referee/rust-types.js";
import type { FnStub } from "../referee/rust-types.js";

const force = process.argv.includes("--force");
const CRATE = "riftbound-rs/crates/rb-engine";
const RUST_KEYWORDS = new Set(["match", "type", "move", "ref", "use", "mod", "fn", "impl", "loop", "self", "super", "crate", "where", "while", "for", "in", "if", "else", "as", "const", "static", "trait", "enum", "struct", "pub", "let", "mut", "return", "break", "continue", "true", "false", "unsafe", "extern", "dyn", "async", "await", "box", "try", "yield"]);
const modIdent = (m: string): string => (RUST_KEYWORDS.has(m) ? `r#${m}` : m);
const tsFile = (m: string): string => `engine/src/${m.replace(/_/g, "-")}.ts`;

const { stubs, constants } = generateRustStubs();
const modules = [...new Set([...stubs.map((s) => s.module), ...constants.map((c) => c.module)])].sort();
mkdirSync(`${CRATE}/src`, { recursive: true });

const docOut = (doc: string[]): string => doc.map((l) => `///${l === "" ? "" : ` ${l}`}\n`).join("");

function moduleText(module: string): string {
  const file = tsFile(module);
  const mine = stubs.filter((s) => s.module === module).sort((a, b) => a.line - b.line);
  const consts = constants.filter((c) => c.module === module).sort((a, b) => a.line - b.line);
  let out = `//! Port of \`${file}\` (plan A3/A4; conventions in \`port/BRIEF.md\`).
//!
//! Generated as a skeleton by \`sim/cli/gen-rust-stubs.ts\`: every exported
//! function with its signature and a \`todo!()\` body. Fill in the bodies; keep
//! the signatures, which other modules call, unless \`port/PORT-LOG.md\` says why.
#![allow(unused_variables, unused_imports, dead_code, clippy::too_many_arguments)]

use crate::prelude::*;
`;
  if (consts.length > 0) {
    out += `\n// Exported constants to port by hand (as \`pub const\`, \`pub static\` or a function):\n`;
    for (const c of consts) out += `// - \`${c.name}\` (${file}:${c.line})\n`;
  }
  for (const s of mine) {
    // abilities.ts's executeEffect is split by op: sim/cli/gen-rust-ops.ts.
    if (module === "abilities" && s.tsName === "executeEffect") {
      out += `\n// \`executeEffect\` (${file}:${s.line}) is \`crate::abilities_effects::execute_effect\`, split by op (sim/cli/gen-rust-ops.ts).\n`;
      continue;
    }
    out += `\n${stubText(s, file)}`;
  }
  return out;
}

function stubText(s: FnStub, file: string): string {
  const where = `TypeScript: \`${file}:${s.line}\` (\`${s.tsName}\`).`;
  if (s.sig === undefined) {
    return `// TODO(port): \`${s.tsName}\` (${file}:${s.line}): ${s.unsupported}. Write its Rust signature by hand.\n`;
  }
  const doc = s.doc.length > 0 ? `${docOut(s.doc)}///\n` : "";
  return `${doc}/// ${where}\n${s.sig} {\n    todo!("port ${file}:${s.line} ${s.tsName}")\n}\n`;
}

/** Rust modules in the crate that are not a TypeScript module (abilities_effects, abilities_ops_N). */
function extraModules(): string[] {
  return readdirSync(`${CRATE}/src`)
    .filter((f) => f.endsWith(".rs") && f !== "lib.rs" && f !== "prelude.rs")
    .map((f) => f.replace(/\.rs$/, ""));
}

let written = 0;
let kept = 0;
for (const module of modules) {
  const path = `${CRATE}/src/${module}.rs`;
  if (existsSync(path) && !force) {
    kept += 1;
    continue;
  }
  writeFileSync(path, moduleText(module));
  written += 1;
}

writeFileSync(
  `${CRATE}/src/lib.rs`,
  `//! The Riftbound engine in Rust (plan/PLAN.md, Phase A): a port of the
//! TypeScript rules engine in \`engine/src\`, module for module, checked
//! against it by \`rb-diff\` (port/README.md). Conventions: \`port/BRIEF.md\`.
//!
//! This file is rewritten by \`sim/cli/gen-rust-stubs.ts\`; the modules are not.

pub mod prelude;

${[...new Set([...modules, ...extraModules()])].sort().map((m) => `pub mod ${modIdent(m)};`).join("\n")}
`,
);
if (!existsSync(`${CRATE}/src/prelude.rs`)) {
  writeFileSync(
    `${CRATE}/src/prelude.rs`,
    `//! What every engine module imports: the generated engine types and the
//! map that keeps insertion order (port/DETERMINISM.md).

pub use indexmap::IndexMap;
pub use rb_data::*;
`,
  );
}
if (!existsSync(`${CRATE}/Cargo.toml`)) {
  writeFileSync(
    `${CRATE}/Cargo.toml`,
    `[package]
name = "rb-engine"
version = "0.1.0"
description = "The Riftbound rules engine, ported from the TypeScript oracle in engine/src"
edition.workspace = true
license.workspace = true

[dependencies]
rb-data = { path = "../rb-data" }
rb-core = { path = "../rb-core" }
serde.workspace = true
serde_json.workspace = true
indexmap.workspace = true
`,
  );
}

const unsupported = stubs.filter((s) => s.sig === undefined);
let index = `# The engine skeleton: every function to port

Generated by \`npx tsx sim/cli/gen-rust-stubs.ts\` (rewritten each run). Each
exported function of \`engine/src\`'s rules modules has a stub with a
\`todo!()\` body in \`riftbound-rs/crates/rb-engine/src/<module>.rs\`.
Who is porting what is in \`port/PORT-LOG.md\`.

${stubs.length} functions in ${modules.length} modules; ${unsupported.length} need their signature written by hand; ${constants.length} exported constants.

| Module | Functions | By hand | Constants |
|---|---:|---:|---:|
`;
for (const m of modules) {
  const s = stubs.filter((x) => x.module === m);
  index += `| \`${m}\` | ${s.length} | ${s.filter((x) => x.sig === undefined).length} | ${constants.filter((c) => c.module === m).length} |\n`;
}
if (unsupported.length > 0) {
  index += `\nSignatures to write by hand:\n\n`;
  for (const s of unsupported) index += `- \`${s.module}::${s.tsName}\` (${tsFile(s.module)}:${s.line}): ${s.unsupported}\n`;
}
writeFileSync("port/STUBS.md", index);

console.log(`${CRATE}: ${modules.length} modules (${written} written, ${kept} kept), ${stubs.length} functions, ${unsupported.length} need a hand-written signature, ${constants.length} constants`);
