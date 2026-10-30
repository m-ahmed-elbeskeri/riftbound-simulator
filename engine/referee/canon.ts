/**
 * Canonical JSON and the 64-bit hash every referee format uses (plan A1).
 *
 * The Rust port has to produce byte-identical strings from its own state, so
 * the rules are few and spelled out in `port/REFEREE.md`:
 *
 * - Object keys sorted by UTF-16 code unit (the default `Array.sort`), which
 *   is byte order for the ASCII keys and ids the engine uses.
 * - Properties whose value is `undefined` (or a function) are left out, as
 *   `JSON.stringify` leaves them out; in an array they are `null`.
 * - Numbers as `JSON.stringify` writes them: `-0` is `0`, and a non-finite
 *   number is `null`. The engine's state holds integers only; `CANON_STATS`
 *   counts anything else so a trace run can say so.
 * - Strings as `JSON.stringify` escapes them. No whitespace anywhere.
 *
 * The hash is FNV-1a 64 over the UTF-8 bytes of that string, written as 16
 * lowercase hex digits. Chosen for being trivial to port bit for bit, not for
 * strength: it is a fingerprint for comparing two engines, never a defence.
 */

/** Anything the canonical form had to bend: counted, never thrown, so a recorder keeps going. */
export const CANON_STATS = { nonInteger: 0, nonFinite: 0, exotic: 0 };

export function canon(value: unknown): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value)) {
        CANON_STATS.nonFinite += 1;
        return "null";
      }
      if (!Number.isInteger(value)) CANON_STATS.nonInteger += 1;
      return JSON.stringify(value);
    case "string":
      return JSON.stringify(value);
    case "bigint":
      CANON_STATS.exotic += 1;
      return JSON.stringify(value.toString());
    case "object": {
      if (Array.isArray(value)) {
        let out = "[";
        for (let i = 0; i < value.length; i += 1) {
          const item: unknown = value[i];
          if (i > 0) out += ",";
          out += item === undefined || typeof item === "function" || typeof item === "symbol" ? "null" : canon(item);
        }
        return `${out}]`;
      }
      // A Map or Set would serialise as {} and silently lose its contents.
      if (value instanceof Map || value instanceof Set) CANON_STATS.exotic += 1;
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record).sort();
      let out = "{";
      let first = true;
      for (const key of keys) {
        const item = record[key];
        if (item === undefined || typeof item === "function" || typeof item === "symbol") continue;
        if (!first) out += ",";
        first = false;
        out += `${JSON.stringify(key)}:${canon(item)}`;
      }
      return `${out}}`;
    }
    default:
      // undefined, function or symbol at the top level.
      return "null";
  }
}

const ENCODER = new TextEncoder();

/**
 * FNV-1a 64 of the UTF-8 bytes of `text`. Offset basis 0xcbf29ce484222325,
 * prime 0x100000001b3, arithmetic mod 2^64. Kept in four 16-bit limbs so
 * that it is exact in doubles without BigInt.
 */
export function fnv64(text: string): string {
  const bytes = ENCODER.encode(text);
  // 0xcbf29ce484222325, lowest limb first.
  let h0 = 0x2325;
  let h1 = 0x8422;
  let h2 = 0x9ce4;
  let h3 = 0xcbf2;
  for (let i = 0; i < bytes.length; i += 1) {
    h0 ^= bytes[i]!;
    // h * (2^40 + 0x1b3): each limb times 0x1b3, plus h shifted left 40 bits,
    // which lands limb 0 at bit 8 of limb 2 and limb 1 at bit 8 of limb 3.
    const t0 = h0 * 0x1b3;
    let t1 = h1 * 0x1b3;
    let t2 = h2 * 0x1b3 + (h0 << 8);
    let t3 = h3 * 0x1b3 + (h1 << 8);
    t1 += t0 >>> 16;
    t2 += t1 >>> 16;
    t3 += t2 >>> 16;
    h0 = t0 & 0xffff;
    h1 = t1 & 0xffff;
    h2 = t2 & 0xffff;
    h3 = t3 & 0xffff;
  }
  const hex = (n: number): string => n.toString(16).padStart(4, "0");
  return hex(h3) + hex(h2) + hex(h1) + hex(h0);
}

/** The hash of a value's canonical form. */
export function hashOf(value: unknown): string {
  return fnv64(canon(value));
}

/**
 * The hash of a list of canonical strings: joined by "\n" (canonical JSON
 * never holds a raw newline, so the join is unambiguous). The empty list
 * hashes like the empty string.
 */
export function hashLines(lines: readonly string[]): string {
  return fnv64(lines.join("\n"));
}
