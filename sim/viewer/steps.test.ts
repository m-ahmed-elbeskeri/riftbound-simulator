import { describe, expect, it } from "vitest";
import { resolveDeck } from "../logs.js";
import { act, endSession, newSession, view } from "./human.js";

/**
 * The play page replays the bot's reply one log line at a time: `view(..., since)` hands
 * back every line after `since` with the board as the person saw it right after. The bot's
 * hand stays hidden in every one of those boards.
 */
describe("replay steps for the play page", () => {
  it("returns the lines after the cursor, each with a board, the bot's hand hidden", async () => {
    const id = newSession({ deck: resolveDeck("yi"), botDeck: resolveDeck("vex"), bot: "greedy", seat: 0, seed: 7, keep: false });
    try {
      const first = view(id, false);
      expect(first.steps).toEqual([]);
      expect(first.stepSeq).toBeGreaterThanOrEqual(0);
      // Play on (keep hands, then end turns) until the bot has replied at least once.
      let seq = first.stepSeq;
      let botSteps = 0;
      for (let k = 0; k < 12 && botSteps === 0; k += 1) {
        const v = view(id, false, undefined, seq);
        if (v.winner !== null || v.moves.length === 0) break;
        const keep = v.moves.find((m) => m.label === "mulligan []");
        const end = v.moves.find((m) => m.kind === "endTurn") ?? v.moves.find((m) => m.kind === "pass");
        await act(id, (keep ?? end ?? v.moves[0]!).i);
        const after = view(id, false, undefined, seq);
        expect(after.steps.length).toBeGreaterThan(0);
        // Oldest first, numbered after the cursor, ending at the newest.
        const seqs = after.steps.map((st) => st.seq);
        expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
        expect(seqs[0]).toBeGreaterThan(seq);
        expect(seqs[seqs.length - 1]).toBe(after.stepSeq);
        for (const st of after.steps) {
          const bot = st.board.players.find((p) => p.id === "p2")!;
          expect(bot.hand.every((c) => c === null || c.seen === true)).toBe(true);
          expect(bot.deckRemaining).toBeNull();
          if (st.entry.who === "p2") botSteps += 1;
        }
        seq = after.stepSeq;
      }
      expect(botSteps).toBeGreaterThan(0);
      // Nothing new: nothing comes back.
      expect(view(id, false, undefined, seq).steps).toEqual([]);
    } finally {
      endSession(id);
    }
  });
});
