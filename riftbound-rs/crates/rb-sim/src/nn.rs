//! `sim/nn.ts`: the small multilayer perceptron of the older value and policy
//! files, forward only, and `softmax`. Training stays in TypeScript and Python.

use serde_json::Value;

use crate::jsmath;

/// `Mlp`: `weights[l][o * in + i]`, `biases[l][o]`.
#[derive(Debug, Clone)]
pub struct Mlp {
    pub sizes: Vec<usize>,
    pub weights: Vec<Vec<f64>>,
    pub biases: Vec<Vec<f64>>,
    pub mean: Vec<f64>,
    pub std: Vec<f64>,
}

/// A JSON array of numbers.
pub(crate) fn numbers(v: &Value) -> Vec<f64> {
    v.as_array().map_or_else(Vec::new, |xs| xs.iter().map(|x| x.as_f64().unwrap_or(f64::NAN)).collect())
}

impl Mlp {
    pub fn from_json(v: &Value) -> Option<Mlp> {
        let list = |key: &str| -> Option<Vec<Vec<f64>>> { Some(v.get(key)?.as_array()?.iter().map(numbers).collect()) };
        Some(Mlp {
            sizes: v.get("sizes")?.as_array()?.iter().map(|x| x.as_u64().unwrap_or(0) as usize).collect(),
            weights: list("weights")?,
            biases: list("biases")?,
            mean: numbers(v.get("mean")?),
            std: numbers(v.get("std")?),
        })
    }

    /// `widenInputs`: the same network over a new input list. Inputs are matched by
    /// name, and a new input starts with zero weight, so the widened network computes
    /// exactly what the old one did.
    pub fn widen_inputs(&self, old_names: &[String], new_names: &[String]) -> Mlp {
        let from: Vec<Option<usize>> = new_names.iter().map(|n| old_names.iter().position(|o| o == n)).collect();
        let nin = new_names.len();
        let old_in = self.sizes[0];
        let h = self.sizes[1];
        let mut w0 = vec![0.0; nin * h];
        for o in 0..h {
            for i in 0..nin {
                if let Some(j) = from[i] {
                    w0[o * nin + i] = self.weights[0][o * old_in + j];
                }
            }
        }
        let mut sizes = vec![nin];
        sizes.extend_from_slice(&self.sizes[1..]);
        let mut weights = vec![w0];
        weights.extend_from_slice(&self.weights[1..]);
        Mlp {
            sizes,
            weights,
            biases: self.biases.clone(),
            mean: from.iter().map(|j| j.map_or(0.0, |j| self.mean[j])).collect(),
            std: from.iter().map(|j| j.map_or(1.0, |j| self.std[j])).collect(),
        }
    }

    /// The forward pass: standardised input, tanh hidden layers, a raw last layer.
    fn forward(&self, x: &[f64]) -> f64 {
        let n0 = self.sizes[0];
        let mut prev: Vec<f64> = (0..n0).map(|i| (x.get(i).copied().unwrap_or(0.0) - self.mean[i]) / self.std[i]).collect();
        let layers = self.weights.len();
        for l in 0..layers {
            let nin = self.sizes[l];
            let nout = self.sizes[l + 1];
            let w = &self.weights[l];
            let b = &self.biases[l];
            let last = l == layers - 1;
            let mut out = vec![0.0; nout];
            for o in 0..nout {
                let mut z = b[o];
                let row = o * nin;
                for i in 0..nin {
                    z += w[row + i] * prev[i];
                }
                out[o] = if last { z } else { jsmath::tanh(z) };
            }
            prev = out;
        }
        prev[0]
    }

    /// `mlpPredict`: P(win).
    pub fn predict(&self, x: &[f64]) -> f64 {
        sigmoid(self.forward(x))
    }

    /// `mlpLogit`: the move's score.
    pub fn logit(&self, x: &[f64]) -> f64 {
        self.forward(x)
    }
}

/// `1 / (1 + Math.exp(-z))`.
#[inline]
pub fn sigmoid(z: f64) -> f64 {
    1.0 / (1.0 + jsmath::exp(-z))
}

/// `softmax` in `sim/nn.ts` and `softmaxOf` in `sim/agents/index.ts`.
pub fn softmax(zs: &[f64]) -> Vec<f64> {
    let mx = jsmath::max_of(zs);
    let es: Vec<f64> = zs.iter().map(|&z| jsmath::exp(z - mx)).collect();
    let mut s = 0.0;
    for &e in &es {
        s += e;
    }
    es.iter().map(|&e| e / s).collect()
}
