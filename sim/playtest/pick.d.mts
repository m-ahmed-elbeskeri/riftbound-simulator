/** Types for pick.mjs, which the client runs as plain JavaScript. */
export function closest(moves: readonly { label: string }[], text: string): string[];
/** What the board view says, for the reason "end" names no move (all optional). */
export interface PickContext {
  prompt?: string | null;
  chain?: readonly { name: string; kind: string; controller: string }[];
  showdown?: { at: string } | null;
  active?: string;
  me?: string;
}
export function pickMove(
  moves: readonly { label: string }[],
  want: string,
  context?: PickContext,
): { i: number; error?: undefined } | { error: string; i?: undefined };
