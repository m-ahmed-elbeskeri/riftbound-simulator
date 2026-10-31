//! A fast 128-bit hash of bytes, for telling positions apart within one decision: not
//! stored, not compared across runs, not cryptographic. Two lanes so that a collision
//! between two positions is not worth thinking about.

/// Takes bytes through `std::io::Write`, so `serde_json::to_writer` can feed it.
#[derive(Debug, Clone, Copy)]
pub struct Fx128 {
    a: u64,
    b: u64,
}

impl Default for Fx128 {
    fn default() -> Self {
        Fx128 { a: 0x243f_6a88_85a3_08d3, b: 0x1319_8a2e_0370_7344 }
    }
}

impl Fx128 {
    #[inline]
    fn word(&mut self, x: u64) {
        self.a = (self.a.rotate_left(5) ^ x).wrapping_mul(0x517c_c1b7_2722_0a95);
        self.b = (self.b ^ x).wrapping_mul(0x9e37_79b9_7f4a_7c15).rotate_left(29);
    }

    pub fn bytes(&mut self, data: &[u8]) {
        let mut chunks = data.chunks_exact(8);
        for chunk in &mut chunks {
            self.word(u64::from_le_bytes(chunk.try_into().expect("eight bytes")));
        }
        let rest = chunks.remainder();
        if !rest.is_empty() {
            let mut last = [0u8; 8];
            last[..rest.len()].copy_from_slice(rest);
            self.word(u64::from_le_bytes(last) ^ ((rest.len() as u64) << 56));
        }
    }

    /// Values, in native order: the hash only lives inside one process.
    pub fn i16s(&mut self, data: &[i16]) {
        let mut chunks = data.chunks_exact(4);
        for c in &mut chunks {
            self.word(u64::from(c[0] as u16) | (u64::from(c[1] as u16) << 16) | (u64::from(c[2] as u16) << 32) | (u64::from(c[3] as u16) << 48));
        }
        for &x in chunks.remainder() {
            self.word(u64::from(x as u16) | (1 << 40));
        }
    }

    pub fn finish128(&self) -> u128 {
        // Mix once more, since the last word has touched few bits of the lanes.
        let a = (self.a ^ (self.a >> 29)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        let b = (self.b ^ (self.b >> 31)).wrapping_mul(0x94d0_49bb_1331_11eb);
        (u128::from(a ^ (a >> 32)) << 64) | u128::from(b ^ (b >> 29))
    }
}

impl std::io::Write for Fx128 {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.bytes(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}
