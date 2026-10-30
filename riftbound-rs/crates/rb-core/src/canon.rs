//! Canonical JSON and the FNV-1a 64 hash: `engine/referee/canon.ts`, bit for
//! bit (`port/REFEREE.md` section 1).
//!
//! Canonical JSON is `JSON.stringify` with every object's keys sorted by
//! UTF-16 code unit and no whitespace. The engine's keys and ids are ASCII,
//! where that is byte order. Absent optional fields are simply not there
//! (the generated types skip `None`), as `undefined` is left out in
//! TypeScript. The writer sorts keys itself rather than trusting
//! `serde_json::Map`'s order, which changes if anything in the build enables
//! serde_json's `preserve_order` feature.

use serde::Serialize;
use serde_json::Value;

/// FNV-1a 64 offset basis and prime.
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;

/// FNV-1a 64 of the UTF-8 bytes of `text`, as 16 lowercase hex digits.
pub fn fnv64(text: &str) -> String {
    let mut h = FNV_OFFSET;
    for &b in text.as_bytes() {
        h ^= u64::from(b);
        h = h.wrapping_mul(FNV_PRIME);
    }
    format!("{h:016x}")
}

/// The canonical JSON of a JSON value.
pub fn canon_value(value: &Value) -> String {
    let mut out = String::new();
    write_canon(value, &mut out);
    out
}

/// The canonical JSON of anything serializable (a state, an action, a card).
pub fn canon<T: Serialize + ?Sized>(value: &T) -> String {
    canon_value(&serde_json::to_value(value).expect("engine values serialize to JSON"))
}

/// The hash of a value's canonical JSON.
pub fn hash_of<T: Serialize + ?Sized>(value: &T) -> String {
    fnv64(&canon(value))
}

pub fn hash_value(value: &Value) -> String {
    fnv64(&canon_value(value))
}

/// The hash of a list of canonical strings joined by `"\n"`; the empty list
/// hashes like `""`.
pub fn hash_lines(lines: &[String]) -> String {
    fnv64(&lines.join("\n"))
}

fn write_canon(value: &Value, out: &mut String) {
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        // The state holds integers only (the referee counts any other kind);
        // serde_json prints an integer exactly as JSON.stringify does.
        Value::Number(n) => out.push_str(&n.to_string()),
        Value::String(s) => out.push_str(&serde_json::to_string(s).unwrap()),
        Value::Array(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_canon(item, out);
            }
            out.push(']');
        }
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            // JS sorts by UTF-16 code unit; for the ASCII keys the engine
            // uses that is byte order, which is `str`'s `Ord`.
            keys.sort_by(|a, b| utf16_cmp(a, b));
            out.push('{');
            for (i, key) in keys.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push_str(&serde_json::to_string(key).unwrap());
                out.push(':');
                write_canon(&map[*key], out);
            }
            out.push('}');
        }
    }
}

/// Compare as JavaScript's default sort does: by UTF-16 code units.
fn utf16_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    if a.is_ascii() && b.is_ascii() {
        return a.cmp(b);
    }
    a.encode_utf16().cmp(b.encode_utf16())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn check_values_from_referee_md() {
        assert_eq!(fnv64(""), "cbf29ce484222325");
        assert_eq!(fnv64("a"), "af63dc4c8601ec8c");
        assert_eq!(fnv64("foobar"), "85944171f73967e8");
    }

    #[test]
    fn keys_are_sorted_and_whitespace_dropped() {
        let v: Value = serde_json::from_str(r#"{ "b": 1, "a": [true, null, "x\"y"], "C": {"z": 0, "y": -3} }"#).unwrap();
        assert_eq!(canon_value(&v), r#"{"C":{"y":-3,"z":0},"a":[true,null,"x\"y"],"b":1}"#);
        assert_eq!(hash_lines(&[]), fnv64(""));
    }

    #[test]
    fn utf16_order_differs_from_byte_order_above_the_bmp() {
        // U+FF5E sorts after U+1F600 in UTF-8 bytes but before it in UTF-16.
        assert_eq!(utf16_cmp("\u{1F600}", "\u{FF5E}"), std::cmp::Ordering::Less);
    }
}
