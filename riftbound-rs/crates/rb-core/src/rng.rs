//! The simulator's randomness: `sim/rng.ts`, bit for bit (`port/RNG.md`
//! sections 1 to 3). The engine itself has none; this is the deal and the
//! agents' stream.
//!
//! JavaScript does this arithmetic on doubles and 32-bit conversions:
//! `>>> 0` is "to u32", `Math.imul` and `|`/`^`/`<<` work on the low 32 bits
//! (signed, which only matters for `<<`), and a sum of several 32-bit values
//! is exact in a double before `^` wraps it to 32 bits. Wrapping u32 (and,
//! for those sums, i64) arithmetic gives the same bits.

/// JavaScript's ToUint32 of an integer: the value mod 2^32 (negative numbers
/// wrap, as `-1 >>> 0` is 4294967295).
pub fn to_u32(n: i64) -> u32 {
    n as u32
}

/// ToUint32 of any JavaScript number: truncated toward zero, then mod 2^32;
/// NaN and the infinities give 0. (`rng(1.5)` seeds like `rng(1)`.)
pub fn js_to_u32(n: f64) -> u32 {
    if !n.is_finite() {
        return 0;
    }
    n.trunc().rem_euclid(4_294_967_296.0) as u32
}

/// mulberry32 (`rng(seed)`): small, fast, seedable.
#[derive(Debug, Clone)]
pub struct Rng {
    a: u32,
}

impl Rng {
    /// `rng(seed)`: `seed >>> 0`, or 0x9e3779b9 if that is 0.
    pub fn new(seed: i64) -> Self {
        Self::from_u32(to_u32(seed))
    }

    /// `rng(seed)` for a seed that is any JavaScript number.
    pub fn from_js(seed: f64) -> Self {
        Self::from_u32(js_to_u32(seed))
    }

    fn from_u32(a: u32) -> Self {
        Rng { a: if a == 0 { 0x9e37_79b9 } else { a } }
    }

    /// The next raw 32-bit output (the float is this / 2^32, exactly).
    pub fn next_u32(&mut self) -> u32 {
        self.a = self.a.wrapping_add(0x6d2b_79f5);
        let mut t = self.a;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        t ^ (t >> 14)
    }

    /// The next float in [0, 1), as `r()` returns it.
    pub fn next_f64(&mut self) -> f64 {
        f64::from(self.next_u32()) / 4_294_967_296.0
    }

    /// `Math.floor(r() * n)`.
    pub fn below(&mut self, n: usize) -> usize {
        (self.next_f64() * n as f64).floor() as usize
    }
}

/// `pick(xs, r)`: one element, `xs[Math.floor(r() * xs.length)]`.
pub fn pick<'a, T>(xs: &'a [T], r: &mut Rng) -> &'a T {
    &xs[r.below(xs.len())]
}

/// `shuffle(xs, r)`: Fisher-Yates from the end, `j = Math.floor(r() * (i + 1))`.
pub fn shuffle<T: Clone>(xs: &[T], r: &mut Rng) -> Vec<T> {
    let mut out = xs.to_vec();
    for i in (1..out.len()).rev() {
        let j = r.below(i + 1);
        out.swap(i, j);
    }
    out
}

/// `mix(seed, ...salts)`: an independent stream from a seed and salts.
///
/// `s = Math.imul(s ^ (salt + 0x9e3779b9 + (s << 6) + (s >>> 2)), 0x85ebca6b) >>> 0`,
/// where `s << 6` is a signed 32-bit value and the sum is exact before `^`
/// takes its low 32 bits.
pub fn mix(seed: i64, salts: &[i64]) -> u32 {
    let mut s = to_u32(seed);
    for &salt in salts {
        let shifted = i64::from((s << 6) as i32);
        let sum = salt.wrapping_add(0x9e37_79b9).wrapping_add(shifted).wrapping_add(i64::from(s >> 2));
        s = (s ^ (sum as u32)).wrapping_mul(0x85eb_ca6b);
    }
    s
}
