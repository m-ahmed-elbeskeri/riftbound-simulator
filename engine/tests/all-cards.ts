import { readdirSync } from "node:fs";
import type { CardInstance } from "../src/state.js";

/**
 * Every card authored under `src/decks/`, the legend decks included (the
 * playable COLLECTION leaves some of those out). For sweeps that hold the
 * whole pool to the card data.
 */
const files = readdirSync(new URL("../src/decks/", import.meta.url)).filter(
  (name) => name.endsWith(".ts") && name !== "index.ts" && name !== "collection.ts",
);
const seen = new Map<string, CardInstance>();
for (const name of files) {
  const module = (await import(/* @vite-ignore */ new URL(`../src/decks/${name}`, import.meta.url).href)) as Record<string, unknown>;
  for (const value of Object.values(module)) {
    const card = value as CardInstance | null;
    if (card === null || typeof card !== "object" || typeof card.id !== "string" || typeof card.name !== "string" || !Array.isArray(card.abilities)) continue;
    if (!seen.has(card.id)) seen.set(card.id, card);
  }
}

export const ALL_CARDS: readonly CardInstance[] = [...seen.values()];
