//! `sim/entitynet.ts`: the entity networks (`python/entity_net.py`) in Rust, the
//! same operations in the same order, so the floats agree with TypeScript's bit for
//! bit.
//!
//! The one liberty is the order of the loops, which never changes a number: every
//! output of a matrix product is still its bias plus its terms added in input order,
//! but the terms of all outputs are added one input at a time, which vectorises
//! without reordering any sum (and without fused multiply-add, which rounds
//! differently, and which nothing here enables). Weights are held by column for this.

use std::path::Path;

use rb_data::{IndexMap, Str};
use serde_json::Value;

use crate::entities::{move_tag, EntitySet, MoveTag, ENTITY_FEATURES, HIDDEN, N_ENTITY_FEATURES};
use crate::jsmath;
use crate::nn::{numbers, sigmoid};

/// A linear layer: `cols[i * out + o]` is the weight from input `i` to output `o`.
#[derive(Debug, Clone)]
struct Linear {
    cols: Vec<f64>,
    b: Vec<f64>,
    out: usize,
}

#[derive(Debug, Clone)]
struct Norm {
    w: Vec<f64>,
    b: Vec<f64>,
}

#[derive(Debug, Clone)]
struct Block {
    ln1: Norm,
    q: Linear,
    k: Linear,
    v: Linear,
    o: Linear,
    ln2: Norm,
    f1: Linear,
    f2: Linear,
}

#[derive(Debug, Clone)]
struct Encoder {
    emb: Vec<f64>,
    feat: Linear,
    cls: Vec<f64>,
    blocks: Vec<Block>,
    lnf: Norm,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NetKind {
    Value,
    Policy,
}

/// `EntityNet`.
#[derive(Debug, Clone)]
pub struct EntityNet {
    pub kind: NetKind,
    pub d: usize,
    pub heads: usize,
    vocab: IndexMap<Str, usize>,
    hidden: usize,
    enc: Encoder,
    h1: Linear,
    h2: Linear,
    gmean: Vec<f64>,
    gstd: Vec<f64>,
    row: Option<Linear>,
    dest: Vec<f64>,
    ak: Option<Linear>,
    rmean: Vec<f64>,
    rstd: Vec<f64>,
}

fn weight<'a>(w: &'a Value, name: &str) -> Result<&'a Value, String> {
    w.get(name).ok_or_else(|| format!("a network file has no '{name}'"))
}

/// `flat`: one level of nesting flattened; a flat list stays as it is.
fn flat(x: &Value) -> Vec<f64> {
    match x.as_array() {
        Some(rows) if rows.first().is_some_and(Value::is_array) => rows.iter().flat_map(numbers).collect(),
        _ => numbers(x),
    }
}

/// Row-major `out x in` to by-column.
fn to_cols(rows: &[f64], out: usize, inp: usize) -> Vec<f64> {
    let mut cols = vec![0.0; rows.len()];
    for o in 0..out {
        for i in 0..inp {
            cols[i * out + o] = rows[o * inp + i];
        }
    }
    cols
}

fn lin_rows(w: &Value, name: &str) -> Result<(Vec<f64>, Vec<f64>, usize, usize), String> {
    let m = weight(w, &format!("{name}.weight"))?;
    let rows = m.as_array().ok_or_else(|| format!("{name}.weight is not a matrix"))?;
    let out = rows.len();
    let inp = rows.first().and_then(Value::as_array).map_or(0, Vec::len);
    Ok((flat(m), flat(weight(w, &format!("{name}.bias"))?), out, inp))
}

fn lin(w: &Value, name: &str) -> Result<Linear, String> {
    let (rows, b, out, inp) = lin_rows(w, name)?;
    Ok(Linear { cols: to_cols(&rows, out, inp), b, out })
}

fn norm(w: &Value, name: &str) -> Result<Norm, String> {
    Ok(Norm { w: flat(weight(w, &format!("{name}.weight"))?), b: flat(weight(w, &format!("{name}.bias"))?) })
}

/// `widenFeat`: a network trained before an entity feature was added reads today's
/// rows: its known columns keep their weights, new ones start at zero.
fn feat_layer(w: &Value, names: Option<&Vec<Value>>) -> Result<Linear, String> {
    let (rows, b, out, inp) = lin_rows(w, "enc.feat")?;
    let names: Option<Vec<&str>> = names.map(|list| list.iter().filter_map(Value::as_str).collect());
    let Some(names) = names.filter(|n| n.as_slice() != ENTITY_FEATURES.as_slice()) else {
        return Ok(Linear { cols: to_cols(&rows, out, inp), b, out });
    };
    let mut wide = vec![0.0; out * N_ENTITY_FEATURES];
    for o in 0..out {
        for (c, n) in ENTITY_FEATURES.iter().enumerate() {
            // `new Map(names.map(...))`: the last of a repeated name wins.
            if let Some(k) = names.iter().rposition(|x| x == n) {
                wide[o * N_ENTITY_FEATURES + c] = rows[o * inp + k];
            }
        }
    }
    Ok(Linear { cols: to_cols(&wide, out, N_ENTITY_FEATURES), b, out })
}

impl EntityNet {
    /// `loadEntityNet`, from the parsed file.
    pub fn from_json(j: &Value) -> Result<EntityNet, String> {
        let kind = match j.get("kind").and_then(Value::as_str) {
            Some("entity-value") => NetKind::Value,
            Some("entity-policy") => NetKind::Policy,
            other => return Err(format!("not an entity network: kind {other:?}")),
        };
        let arch = weight(j, "arch")?;
        let number = |key: &str| arch.get(key).and_then(Value::as_u64).map(|x| x as usize).ok_or_else(|| format!("arch.{key}"));
        let (d, heads, layers) = (number("D")?, number("heads")?, number("layers")?);
        let w = weight(j, "weights")?;
        let mut blocks = Vec::with_capacity(layers);
        for l in 0..layers {
            let p = format!("enc.blocks.{l}");
            blocks.push(Block {
                ln1: norm(w, &format!("{p}.ln1"))?,
                q: lin(w, &format!("{p}.q"))?,
                k: lin(w, &format!("{p}.k"))?,
                v: lin(w, &format!("{p}.v"))?,
                o: lin(w, &format!("{p}.o"))?,
                ln2: norm(w, &format!("{p}.ln2"))?,
                f1: lin(w, &format!("{p}.f1"))?,
                f2: lin(w, &format!("{p}.f2"))?,
            });
        }
        let mut vocab: IndexMap<Str, usize> = IndexMap::default();
        for (i, name) in weight(j, "vocab")?.as_array().ok_or("vocab")?.iter().enumerate() {
            // A repeated name keeps its last index, as `new Map(...)` does.
            vocab.insert(name.as_str().ok_or("a vocabulary entry")?.into(), i);
        }
        let hidden = vocab.get(HIDDEN).copied().unwrap_or(0);
        let enc = Encoder {
            emb: flat(weight(w, "enc.emb.weight")?),
            feat: feat_layer(w, j.get("entityFeatures").and_then(Value::as_array))?,
            cls: flat(weight(w, "enc.cls")?),
            blocks,
            lnf: norm(w, "enc.lnf")?,
        };
        let mut net = EntityNet {
            kind,
            d,
            heads,
            vocab,
            hidden,
            enc,
            h1: lin(w, "h1")?,
            h2: lin(w, "h2")?,
            gmean: Vec::new(),
            gstd: Vec::new(),
            row: None,
            dest: Vec::new(),
            ak: None,
            rmean: Vec::new(),
            rstd: Vec::new(),
        };
        match kind {
            NetKind::Value => {
                net.gmean = flat(weight(w, "gmean")?);
                net.gstd = flat(weight(w, "gstd")?);
            }
            NetKind::Policy => {
                net.row = Some(lin(w, "row")?);
                net.dest = flat(weight(w, "dest.weight")?);
                net.ak = Some(lin(w, "ak")?);
                net.rmean = flat(weight(w, "rmean")?);
                net.rstd = flat(weight(w, "rstd")?);
            }
        }
        Ok(net)
    }

    pub fn load(path: impl AsRef<Path>) -> Result<EntityNet, String> {
        let path = path.as_ref();
        let text = std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
        let j: Value = serde_json::from_str(&text).map_err(|e| format!("{}: {e}", path.display()))?;
        EntityNet::from_json(&j).map_err(|e| format!("{}: {e}", path.display()))
    }

    fn id(&self, name: &Str) -> usize {
        self.vocab.get(name).copied().unwrap_or(self.hidden)
    }
}

/// `apply`: `out[o] = b[o] + sum over i of w[o][i] * x[i]`, added in input order.
#[inline(always)]
fn apply(l: &Linear, x: &[f64], out: &mut [f64]) {
    out[..l.out].copy_from_slice(&l.b);
    let out = &mut out[..l.out];
    for (i, col) in l.cols.chunks_exact(l.out).enumerate() {
        let xi = x[i];
        for (z, w) in out.iter_mut().zip(col) {
            *z += *w * xi;
        }
    }
}

#[inline(always)]
fn layer_norm(n: &Norm, x: &[f64], out: &mut [f64]) {
    let d = x.len();
    let mut mean = 0.0;
    for &v in x {
        mean += v;
    }
    mean /= d as f64;
    let mut v = 0.0;
    for &xi in x {
        let c = xi - mean;
        v += c * c;
    }
    let inv = 1.0 / (v / d as f64 + 1e-5).sqrt();
    for i in 0..d {
        out[i] = (x[i] - mean) * inv * n.w[i] + n.b[i];
    }
}

/// `if (h[i] < 0) h[i] = 0`: `-0` and NaN stay as they are.
#[inline(always)]
fn relu(h: &mut [f64]) {
    for v in h {
        if *v < 0.0 {
            *v = 0.0;
        }
    }
}

struct Encoded {
    /// Token states after the final LayerNorm: `(n + 1) x D`, CLS first.
    out: Vec<f64>,
    n: usize,
    /// The pooled vector, `2D`.
    pooled: Vec<f64>,
}

#[inline(always)]
fn encode_body(net: &EntityNet, e: &EntitySet) -> Encoded {
    let d = net.d;
    let heads = net.heads;
    let enc = &net.enc;
    let n = e.names.len();
    let tokens = n + 1;
    let mut x = vec![0.0; tokens * d];
    x[..d].copy_from_slice(&enc.cls);
    let mut fr = [0.0f64; N_ENTITY_FEATURES];
    let mut tmp = vec![0.0; d];
    for t in 0..n {
        let id = net.id(&e.names[t]);
        for (k, v) in fr.iter_mut().enumerate() {
            *v = f64::from(e.feats[t * N_ENTITY_FEATURES + k]);
        }
        apply(&enc.feat, &fr, &mut tmp);
        let emb = &enc.emb[id * d..(id + 1) * d];
        let row = &mut x[(t + 1) * d..(t + 2) * d];
        for i in 0..d {
            row[i] = tmp[i] + emb[i];
        }
    }
    let mut h = vec![0.0; tokens * d];
    let mut q = vec![0.0; tokens * d];
    let mut k = vec![0.0; tokens * d];
    let mut v = vec![0.0; tokens * d];
    let mut att = vec![0.0; tokens * d];
    let dh = d / heads;
    let scale = 1.0 / (dh as f64).sqrt();
    let mut s = vec![0.0; tokens];
    // `k` by column within a head, so a query's scores are added term by term.
    let mut k_cols = vec![0.0; dh * tokens];
    let mut ff = vec![0.0; enc.blocks.first().map_or(0, |b| b.f1.out)];
    let mut row = vec![0.0; d];
    for b in &enc.blocks {
        for t in 0..tokens {
            layer_norm(&b.ln1, &x[t * d..(t + 1) * d], &mut h[t * d..(t + 1) * d]);
        }
        for t in 0..tokens {
            let ht = &h[t * d..(t + 1) * d];
            apply(&b.q, ht, &mut q[t * d..(t + 1) * d]);
            apply(&b.k, ht, &mut k[t * d..(t + 1) * d]);
            apply(&b.v, ht, &mut v[t * d..(t + 1) * d]);
        }
        for hd in 0..heads {
            let o0 = hd * dh;
            for u in 0..tokens {
                for c in 0..dh {
                    k_cols[c * tokens + u] = k[u * d + o0 + c];
                }
            }
            for t in 0..tokens {
                s.fill(0.0);
                let qt = &q[t * d + o0..t * d + o0 + dh];
                for (c, col) in k_cols.chunks_exact(tokens).enumerate() {
                    let qc = qt[c];
                    for (su, ku) in s.iter_mut().zip(col) {
                        *su += qc * *ku;
                    }
                }
                let mut mx = f64::NEG_INFINITY;
                for su in s.iter_mut() {
                    *su *= scale;
                    if *su > mx {
                        mx = *su;
                    }
                }
                let mut sum = 0.0;
                for su in s.iter_mut() {
                    *su = jsmath::exp(*su - mx);
                    sum += *su;
                }
                let a = &mut att[t * d + o0..t * d + o0 + dh];
                a.fill(0.0);
                for u in 0..tokens {
                    let su = s[u];
                    let vu = &v[u * d + o0..u * d + o0 + dh];
                    for (z, vv) in a.iter_mut().zip(vu) {
                        *z += su * *vv;
                    }
                }
                for z in a.iter_mut() {
                    *z /= sum;
                }
            }
        }
        for t in 0..tokens {
            apply(&b.o, &att[t * d..(t + 1) * d], &mut row);
            let xt = &mut x[t * d..(t + 1) * d];
            for i in 0..d {
                xt[i] += row[i];
            }
        }
        for t in 0..tokens {
            layer_norm(&b.ln2, &x[t * d..(t + 1) * d], &mut h[t * d..(t + 1) * d]);
            apply(&b.f1, &h[t * d..(t + 1) * d], &mut ff);
            relu(&mut ff);
            apply(&b.f2, &ff, &mut row);
            let xt = &mut x[t * d..(t + 1) * d];
            for i in 0..d {
                xt[i] += row[i];
            }
        }
    }
    let mut out = vec![0.0; tokens * d];
    for t in 0..tokens {
        layer_norm(&enc.lnf, &x[t * d..(t + 1) * d], &mut out[t * d..(t + 1) * d]);
    }
    let mut pooled = vec![0.0; 2 * d];
    pooled[..d].copy_from_slice(&out[..d]);
    if n > 0 {
        for t in 1..tokens {
            for i in 0..d {
                pooled[d + i] += out[t * d + i];
            }
        }
        for i in 0..d {
            pooled[d + i] /= n as f64;
        }
    }
    Encoded { out, n, pooled }
}

#[inline(always)]
fn value_body(net: &EntityNet, e: &EntitySet, glob: &[f64]) -> f64 {
    let enc = encode_body(net, e);
    let g = net.gmean.len();
    let mut z = vec![0.0; enc.pooled.len() + g];
    z[..enc.pooled.len()].copy_from_slice(&enc.pooled);
    for i in 0..g {
        z[enc.pooled.len() + i] = (glob.get(i).copied().unwrap_or(0.0) - net.gmean[i]) / net.gstd[i];
    }
    let mut h = vec![0.0; net.h1.out];
    apply(&net.h1, &z, &mut h);
    relu(&mut h);
    let mut last = [0.0];
    apply(&net.h2, &h, &mut last);
    sigmoid(last[0])
}

#[inline(always)]
fn policy_body(net: &EntityNet, e: &EntitySet, rows: &[Vec<f64>], tags: &[MoveTag]) -> Vec<f64> {
    let d = net.d;
    let row_layer = net.row.as_ref().expect("a policy network");
    let ak = net.ak.as_ref().expect("a policy network");
    let Encoded { out, n, pooled } = encode_body(net, e);
    let emb = &net.enc.emb;
    // Keys for the board tokens, once per decision; by column, for the same reason as above.
    let mut kr = vec![0.0; d];
    let mut key_cols = vec![0.0; d * n];
    for t in 0..n {
        apply(ak, &out[(t + 1) * d..(t + 2) * d], &mut kr);
        for c in 0..d {
            key_cols[c * n + t] = kr[c];
        }
    }
    let r_len = net.rmean.len();
    let mut r = vec![0.0; r_len];
    let mut q = vec![0.0; d];
    let mut z = vec![0.0; 4 * d];
    let mut p = vec![0.0; n.max(1)];
    let mut h = vec![0.0; net.h1.out];
    let root_d = (d as f64).sqrt();
    let blank = MoveTag { source: Str::new(), targets: Vec::new(), dest: -1 };
    let empty = Str::new();
    let mut logits = Vec::with_capacity(rows.len());
    for (m, rowv) in rows.iter().enumerate() {
        for i in 0..r_len {
            r[i] = (rowv.get(i).copied().unwrap_or(0.0) - net.rmean[i]) / net.rstd[i];
        }
        apply(row_layer, &r, &mut q);
        let tag = tags.get(m).unwrap_or(&blank);
        let s0 = net.id(&tag.source);
        let t1 = net.id(tag.targets.first().unwrap_or(&empty));
        let t2 = net.id(tag.targets.get(1).unwrap_or(&empty));
        let dd = (tag.dest + 1) as usize;
        for i in 0..d {
            q[i] = q[i] + emb[s0 * d + i] + 0.5 * (emb[t1 * d + i] + emb[t2 * d + i]) + net.dest[dd * d + i];
        }
        z.fill(0.0);
        z[..d].copy_from_slice(&q);
        if n > 0 {
            p.fill(0.0);
            for (c, col) in key_cols.chunks_exact(n).enumerate() {
                let qc = q[c];
                for (pt, kt) in p.iter_mut().zip(col) {
                    *pt += *kt * qc;
                }
            }
            let mut mx = f64::NEG_INFINITY;
            for pt in p.iter_mut() {
                *pt /= root_d;
                if *pt > mx {
                    mx = *pt;
                }
            }
            let mut sum = 0.0;
            for pt in p.iter_mut() {
                *pt = jsmath::exp(*pt - mx);
                sum += *pt;
            }
            for t in 0..n {
                let share = p[t] / sum;
                let token = &out[(t + 1) * d..(t + 2) * d];
                let zd = &mut z[d..2 * d];
                for (a, b) in zd.iter_mut().zip(token) {
                    *a += share * *b;
                }
            }
        }
        z[2 * d..4 * d].copy_from_slice(&pooled);
        apply(&net.h1, &z, &mut h);
        relu(&mut h);
        let mut last = [0.0];
        apply(&net.h2, &h, &mut last);
        logits.push(last[0]);
    }
    logits
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2")]
unsafe fn value_avx2(net: &EntityNet, e: &EntitySet, glob: &[f64]) -> f64 {
    value_body(net, e, glob)
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2")]
unsafe fn policy_avx2(net: &EntityNet, e: &EntitySet, rows: &[Vec<f64>], tags: &[MoveTag]) -> Vec<f64> {
    policy_body(net, e, rows, tags)
}

/// `entityValue`: P(win) for the seat the entities and features were taken for.
pub fn entity_value(net: &EntityNet, e: &EntitySet, glob: &[f64]) -> f64 {
    #[cfg(target_arch = "x86_64")]
    if std::is_x86_feature_detected!("avx2") {
        // SAFETY: the feature was just detected.
        return unsafe { value_avx2(net, e, glob) };
    }
    value_body(net, e, glob)
}

/// `entityPolicyLogits`: one logit per candidate move.
pub fn entity_policy_logits(net: &EntityNet, e: &EntitySet, rows: &[Vec<f64>], tags: &[MoveTag]) -> Vec<f64> {
    #[cfg(target_arch = "x86_64")]
    if std::is_x86_feature_detected!("avx2") {
        // SAFETY: the feature was just detected.
        return unsafe { policy_avx2(net, e, rows, tags) };
    }
    policy_body(net, e, rows, tags)
}

/// `entityPolicyLogitsOf`.
pub fn entity_policy_logits_of(net: &EntityNet, state: &rb_data::GameState, me: rb_data::PlayerId, rows: &[Vec<f64>], last_actions: &[&rb_data::Action]) -> Vec<f64> {
    let tags: Vec<MoveTag> = last_actions.iter().map(|a| move_tag(state, a)).collect();
    entity_policy_logits(net, &crate::entities::entities(state, me), rows, &tags)
}
