/** Types for board.mjs, which the client runs as plain JavaScript. */
export function unitText(x: {
  name: string;
  type: string;
  might: number;
  damage: number;
  exhausted: boolean;
  keywords: readonly string[];
  dup?: number;
  stunned?: boolean;
  buffed?: boolean;
}): string;
export function handText(c: {
  name: string;
  cost: string;
  might: number | null;
  speed?: "main" | "action" | "reaction";
  ambush?: boolean;
}): string;
export function facedownText(
  f: {
    facedown: string | null;
    facedownCard: { name: string } | null;
    facedownExtra?: readonly ({ name: string } | null)[];
  },
  me: string,
): string;
