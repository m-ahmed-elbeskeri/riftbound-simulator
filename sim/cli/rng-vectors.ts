/**
 * Write the RNG test vectors for the Rust port (port/RNG.md).
 *
 *   npx tsx sim/cli/rng-vectors.ts [port/rng-vectors.json]
 */
import { writeFileSync } from "node:fs";
import { rngVectors } from "../referee/rng-vectors.js";

const out = process.argv[2] ?? "port/rng-vectors.json";
writeFileSync(out, `${JSON.stringify(rngVectors(), null, 1)}\n`);
console.log(`wrote ${out}`);
