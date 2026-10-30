/** What the referee CLIs share: deck arguments and the oracle's id. */
import { execSync } from "node:child_process";
import { randomDeck } from "../deck.js";
import type { DeckSpec } from "../deck.js";
import { resolveDeck } from "../logs.js";
import { mix, rng } from "../rng.js";

/**
 * A deck argument: `random` (a random legal deck for a random Legend) or
 * `random:<legend id>`, drawn from `rng(mix(seed, seat, 7))`, or anything
 * `resolveDeck` takes. The trace keeps the deck itself, so a random one never
 * has to be drawn again to replay it.
 */
export function deckFor(ref: string, seed: number, seat: number): DeckSpec {
  if (ref === "random" || ref.startsWith("random:")) {
    const legend = ref.startsWith("random:") ? ref.slice("random:".length) : undefined;
    return randomDeck(rng(mix(seed, seat, 7)), legend);
  }
  return resolveDeck(ref);
}

let oracle: string | null | undefined;

/** The git tree id of `engine/` at HEAD, plus "+dirty" when it has uncommitted changes. */
export function oracleId(): string | undefined {
  if (oracle === undefined) {
    try {
      const tree = execSync("git rev-parse HEAD:engine", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
      const dirty = execSync("git status --porcelain -- engine", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim() !== "";
      oracle = `engine-tree:${tree}${dirty ? "+dirty" : ""}`;
    } catch {
      oracle = null;
    }
  }
  return oracle ?? undefined;
}
