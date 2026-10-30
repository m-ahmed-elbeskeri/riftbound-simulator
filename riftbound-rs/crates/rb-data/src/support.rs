//! Hand-written pieces the generated types use.

use serde::de::Error as _;
use serde::{Deserialize, Deserializer, Serialize, Serializer};

/// TypeScript's `true` literal type: a field that is either absent or `true`
/// (`anyNumberInDeck?: true`). It serializes as `true` and refuses `false`,
/// so a `false` in the data is an error rather than a silent change.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct True;

impl Serialize for True {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_bool(true)
    }
}

impl<'de> Deserialize<'de> for True {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        if bool::deserialize(d)? {
            Ok(True)
        } else {
            Err(D::Error::custom("expected `true`"))
        }
    }
}

/// TypeScript's `false` literal type, the other half of a result tagged by a
/// boolean (`ActionResult`: `{ ok: true, ... } | { ok: false, reason }`).
/// Serializes as `false` and refuses `true`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct False;

impl Serialize for False {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_bool(false)
    }
}

impl<'de> Deserialize<'de> for False {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        if bool::deserialize(d)? {
            Err(D::Error::custom("expected `false`"))
        } else {
            Ok(False)
        }
    }
}
