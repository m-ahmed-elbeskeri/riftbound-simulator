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

/// A copy-on-write value (plan A7): cloning shares it, the first write through
/// a shared handle copies it. What TypeScript gets for free by building a new
/// object around unchanged parts (`{ ...state, x }`): `GameState`'s big fields
/// are these, so cloning a state does not copy every card's abilities.
///
/// It reads and writes as the value it holds (`Deref`, `DerefMut`), so engine
/// code is the same as with the plain value, and it serializes as that value.
/// [`Shared::ptr_eq`] is TypeScript's `===` on the field, and the layer memo's
/// key, as object identity is in `layers.ts`.
#[derive(Debug, Default)]
pub struct Shared<T>(std::sync::Arc<T>);

impl<T> Shared<T> {
    pub fn new(value: T) -> Self {
        Shared(std::sync::Arc::new(value))
    }

    /// The same allocation: TypeScript's `===` on an object.
    pub fn ptr_eq(a: &Self, b: &Self) -> bool {
        std::sync::Arc::ptr_eq(&a.0, &b.0)
    }

    /// A number that identifies the allocation while this handle lives.
    pub fn addr(&self) -> usize {
        std::sync::Arc::as_ptr(&self.0) as *const () as usize
    }
}

impl<T> Clone for Shared<T> {
    fn clone(&self) -> Self {
        Shared(self.0.clone())
    }
}

impl<T> std::ops::Deref for Shared<T> {
    type Target = T;
    fn deref(&self) -> &T {
        &self.0
    }
}

impl<T: Clone> std::ops::DerefMut for Shared<T> {
    fn deref_mut(&mut self) -> &mut T {
        std::sync::Arc::make_mut(&mut self.0)
    }
}

impl<T> From<T> for Shared<T> {
    fn from(value: T) -> Self {
        Shared::new(value)
    }
}

impl<T: PartialEq> PartialEq for Shared<T> {
    fn eq(&self, other: &Self) -> bool {
        Shared::ptr_eq(self, other) || *self.0 == *other.0
    }
}

impl<T: Eq> Eq for Shared<T> {}

impl<T: Serialize> Serialize for Shared<T> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        self.0.serialize(s)
    }
}

impl<'de, T: Deserialize<'de>> Deserialize<'de> for Shared<T> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        T::deserialize(d).map(Shared::new)
    }
}

impl<'a, T> IntoIterator for &'a Shared<T>
where
    &'a T: IntoIterator,
{
    type Item = <&'a T as IntoIterator>::Item;
    type IntoIter = <&'a T as IntoIterator>::IntoIter;
    fn into_iter(self) -> Self::IntoIter {
        (&*self.0).into_iter()
    }
}

impl<'a, T: Clone> IntoIterator for &'a mut Shared<T>
where
    &'a mut T: IntoIterator,
{
    type Item = <&'a mut T as IntoIterator>::Item;
    type IntoIter = <&'a mut T as IntoIterator>::IntoIter;
    fn into_iter(self) -> Self::IntoIter {
        std::sync::Arc::make_mut(&mut self.0).into_iter()
    }
}

impl<A, T: FromIterator<A>> FromIterator<A> for Shared<T> {
    fn from_iter<I: IntoIterator<Item = A>>(iter: I) -> Self {
        Shared::new(T::from_iter(iter))
    }
}

impl<T: Clone + IntoIterator> IntoIterator for Shared<T> {
    type Item = T::Item;
    type IntoIter = T::IntoIter;
    fn into_iter(self) -> Self::IntoIter {
        std::sync::Arc::unwrap_or_clone(self.0).into_iter()
    }
}

/// An interned string: every id and name the engine handles (plan A7). A card
/// id is copied thousands of times a decision (into actions, events, zones,
/// lists of targets) and compared even more often; TypeScript's strings are
/// already this, immutable, shared and cheap to pass, and `String` is not.
///
/// It is a `&'static str` that went through one table per text, so:
/// - copying is free and dropping does nothing, so `Vec<Str>` clones by `memcpy`
///   and a state full of them needs no walking to drop;
/// - `Str == Str` compares two addresses;
/// - it reads as a `str` (`Deref`), sorts and hashes as its text (so maps keyed
///   by it can be asked with a `&str`), and serializes as a string.
///
/// The table never shrinks. What goes in is bounded by the game's vocabulary:
/// card ids, tags, names, and the ids and tally keys made from them. One game
/// adds little to it, and a repeat of a text adds nothing.
#[derive(Clone, Copy)]
pub struct Str(&'static str);

static EMPTY: &str = "";

impl Str {
    /// The empty string.
    pub fn new() -> Self {
        Str(EMPTY)
    }

    pub fn as_str(&self) -> &'static str {
        self.0
    }
}

mod interner {
    use super::{FxBuild, Str, EMPTY};
    use std::cell::RefCell;
    use std::collections::HashSet;
    use std::sync::Mutex;

    /// The one table: a text's address is decided here.
    static TABLE: Mutex<Option<HashSet<&'static str, FxBuild>>> = Mutex::new(None);

    thread_local! {
        /// What this thread has already asked for, so asking again takes no lock.
        static NEAR: RefCell<HashSet<&'static str, FxBuild>> = RefCell::new(HashSet::default());
    }

    fn far(text: &str) -> &'static str {
        let mut table = TABLE.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let table = table.get_or_insert_with(HashSet::default);
        if let Some(found) = table.get(text) {
            return found;
        }
        let kept: &'static str = Box::leak(text.to_owned().into_boxed_str());
        table.insert(kept);
        kept
    }

    pub(super) fn intern(text: &str) -> Str {
        if text.is_empty() {
            return Str(EMPTY);
        }
        // A thread being torn down may have lost its near table already.
        let near = NEAR.try_with(|near| {
            let found = near.borrow().get(text).copied();
            found.unwrap_or_else(|| {
                let kept = far(text);
                near.borrow_mut().insert(kept);
                kept
            })
        });
        Str(near.unwrap_or_else(|_| far(text)))
    }
}

impl Default for Str {
    fn default() -> Self {
        Str::new()
    }
}

impl std::ops::Deref for Str {
    type Target = str;
    #[inline]
    fn deref(&self) -> &str {
        self.0
    }
}

impl AsRef<str> for Str {
    fn as_ref(&self) -> &str {
        self.0
    }
}

impl std::borrow::Borrow<str> for Str {
    fn borrow(&self) -> &str {
        self.0
    }
}

impl std::fmt::Debug for Str {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        std::fmt::Debug::fmt(self.0, f)
    }
}

impl std::fmt::Display for Str {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}

impl From<&str> for Str {
    #[inline]
    fn from(text: &str) -> Self {
        interner::intern(text)
    }
}

impl From<&&str> for Str {
    #[inline]
    fn from(text: &&str) -> Self {
        interner::intern(text)
    }
}

impl From<String> for Str {
    #[inline]
    fn from(text: String) -> Self {
        interner::intern(&text)
    }
}

impl From<&String> for Str {
    #[inline]
    fn from(text: &String) -> Self {
        interner::intern(text)
    }
}

impl From<&Str> for Str {
    #[inline]
    fn from(text: &Str) -> Self {
        *text
    }
}

impl From<&&Str> for Str {
    #[inline]
    fn from(text: &&Str) -> Self {
        **text
    }
}

impl From<Str> for String {
    fn from(text: Str) -> Self {
        text.0.to_owned()
    }
}

impl PartialEq for Str {
    #[inline]
    fn eq(&self, other: &Self) -> bool {
        // One table, so one address per text.
        std::ptr::eq(self.0.as_ptr(), other.0.as_ptr()) && self.0.len() == other.0.len()
    }
}

impl Eq for Str {}

macro_rules! str_eq {
    ($($other:ty),*) => {$(
        impl PartialEq<$other> for Str {
            #[inline]
            fn eq(&self, other: &$other) -> bool {
                let other: &str = other.as_ref();
                self.0 == other
            }
        }
        impl PartialEq<Str> for $other {
            #[inline]
            fn eq(&self, other: &Str) -> bool {
                let this: &str = self.as_ref();
                this == other.0
            }
        }
    )*};
}
str_eq!(str, &str, String, &String);

impl PartialOrd for Str {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for Str {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        self.0.cmp(other.0)
    }
}

impl std::hash::Hash for Str {
    #[inline]
    fn hash<H: std::hash::Hasher>(&self, state: &mut H) {
        self.0.hash(state)
    }
}

impl Serialize for Str {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(self.0)
    }
}

impl<'de> Deserialize<'de> for Str {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct Visitor;
        impl serde::de::Visitor<'_> for Visitor {
            type Value = Str;
            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("a string")
            }
            fn visit_str<E: serde::de::Error>(self, text: &str) -> Result<Str, E> {
                Ok(text.into())
            }
        }
        d.deserialize_str(Visitor)
    }
}

/// A fast hash for the engine's maps, whose keys are short ids and never chosen
/// by an opponent (FxHash, as in `rustc-hash`). The order of an `IndexMap` does
/// not depend on it: only how long a lookup takes does.
#[derive(Clone, Copy, Default)]
pub struct FxHasher(u64);

const FX_SEED: u64 = 0xf135_7aea_2e62_a9c5;

impl FxHasher {
    #[inline]
    fn add(&mut self, word: u64) {
        self.0 = (self.0.rotate_left(5) ^ word).wrapping_mul(FX_SEED);
    }
}

impl std::hash::Hasher for FxHasher {
    #[inline]
    fn write(&mut self, bytes: &[u8]) {
        let mut chunks = bytes.chunks_exact(8);
        for chunk in &mut chunks {
            self.add(u64::from_le_bytes(chunk.try_into().unwrap()));
        }
        let rest = chunks.remainder();
        if !rest.is_empty() {
            let mut last = [0u8; 8];
            last[..rest.len()].copy_from_slice(rest);
            self.add(u64::from_le_bytes(last));
        }
    }
    #[inline]
    fn write_u8(&mut self, n: u8) {
        self.add(n as u64);
    }
    #[inline]
    fn write_u32(&mut self, n: u32) {
        self.add(n as u64);
    }
    #[inline]
    fn write_u64(&mut self, n: u64) {
        self.add(n);
    }
    #[inline]
    fn write_usize(&mut self, n: usize) {
        self.add(n as u64);
    }
    #[inline]
    fn finish(&self) -> u64 {
        // The tables read the low bits, and a multiply leaves those the weakest.
        self.0.rotate_left(26)
    }
}

pub type FxBuild = std::hash::BuildHasherDefault<FxHasher>;

/// The map behind every record in the state: insertion order, as a JavaScript
/// object has (port/DETERMINISM.md), with the fast hash.
pub type IndexMap<K, V> = indexmap::IndexMap<K, V, FxBuild>;
