//! Regret matching on a payoff table (plan/PLAN.md B6, step 3): two players choosing
//! at once, a row player maximizing and a column player minimizing the same number.
//! Each iteration plays both strategies, adds what each option would have gained to
//! its regret, and moves toward the regrets. In a zero-sum table the **average**
//! strategies approach an equilibrium. No randomness: same table, same answer.

/// The average strategies and the row player's value under them.
#[derive(Debug, Clone, PartialEq)]
pub struct Solved {
    pub rows: Vec<f64>,
    pub columns: Vec<f64>,
    pub value: f64,
}

fn normalize_positive(regret: &[f64], out: &mut [f64]) {
    let mut sum = 0.0;
    for (o, &r) in out.iter_mut().zip(regret) {
        *o = r.max(0.0);
        sum += *o;
    }
    if sum > 0.0 {
        out.iter_mut().for_each(|o| *o /= sum);
    } else {
        let even = 1.0 / out.len() as f64;
        out.iter_mut().for_each(|o| *o = even);
    }
}

/// Solve `payoff[row][column]`, the row player's payoff. A table with no rows or
/// columns gives empty strategies.
pub fn regret_match(payoff: &[Vec<f64>], iterations: usize) -> Solved {
    let n = payoff.len();
    let m = payoff.first().map_or(0, Vec::len);
    if n == 0 || m == 0 {
        return Solved { rows: vec![1.0; n.min(1)], columns: vec![1.0; m.min(1)], value: 0.0 };
    }
    let (mut row_regret, mut column_regret) = (vec![0.0; n], vec![0.0; m]);
    let (mut row_sum, mut column_sum) = (vec![0.0; n], vec![0.0; m]);
    let (mut sigma_r, mut sigma_c) = (vec![0.0; n], vec![0.0; m]);
    let (mut u_r, mut u_c) = (vec![0.0; n], vec![0.0; m]);
    for _ in 0..iterations.max(1) {
        normalize_positive(&row_regret, &mut sigma_r);
        normalize_positive(&column_regret, &mut sigma_c);
        u_r.iter_mut().for_each(|x| *x = 0.0);
        u_c.iter_mut().for_each(|x| *x = 0.0);
        for (i, row) in payoff.iter().enumerate() {
            for (j, &x) in row.iter().enumerate() {
                u_r[i] += sigma_c[j] * x;
                u_c[j] += sigma_r[i] * x;
            }
        }
        let value: f64 = sigma_r.iter().zip(&u_r).map(|(s, u)| s * u).sum();
        for i in 0..n {
            // Regret matching plus: a negative regret forgets itself.
            row_regret[i] = (row_regret[i] + u_r[i] - value).max(0.0);
            row_sum[i] += sigma_r[i];
        }
        for j in 0..m {
            column_regret[j] = (column_regret[j] + value - u_c[j]).max(0.0);
            column_sum[j] += sigma_c[j];
        }
    }
    let total: f64 = row_sum.iter().sum();
    row_sum.iter_mut().for_each(|x| *x /= total);
    let total: f64 = column_sum.iter().sum();
    column_sum.iter_mut().for_each(|x| *x /= total);
    let mut value = 0.0;
    for (i, row) in payoff.iter().enumerate() {
        for (j, &x) in row.iter().enumerate() {
            value += row_sum[i] * column_sum[j] * x;
        }
    }
    Solved { rows: row_sum, columns: column_sum, value }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn near(a: &[f64], b: &[f64], tolerance: f64) -> bool {
        a.len() == b.len() && a.iter().zip(b).all(|(x, y)| (x - y).abs() < tolerance)
    }

    #[test]
    fn matching_pennies_is_even() {
        let t = vec![vec![1.0, 0.0], vec![0.0, 1.0]];
        let s = regret_match(&t, 2000);
        assert!(near(&s.rows, &[0.5, 0.5], 0.02), "{s:?}");
        assert!(near(&s.columns, &[0.5, 0.5], 0.02), "{s:?}");
        assert!((s.value - 0.5).abs() < 0.01, "{s:?}");
    }

    #[test]
    fn rock_paper_scissors_is_a_third_each() {
        let t = vec![vec![0.5, 0.0, 1.0], vec![1.0, 0.5, 0.0], vec![0.0, 1.0, 0.5]];
        let s = regret_match(&t, 4000);
        let third = 1.0 / 3.0;
        assert!(near(&s.rows, &[third; 3], 0.03), "{s:?}");
        assert!(near(&s.columns, &[third; 3], 0.03), "{s:?}");
    }

    #[test]
    fn a_dominated_option_goes_away() {
        // Row 1 beats row 0 whatever the column does, column 0 beats column 1 for its player.
        let t = vec![vec![0.2, 0.3], vec![0.4, 0.9]];
        let s = regret_match(&t, 1000);
        assert!(s.rows[1] > 0.98, "{s:?}");
        assert!(s.columns[0] > 0.98, "{s:?}");
        assert!((s.value - 0.4).abs() < 0.01, "{s:?}");
    }

    #[test]
    fn an_unbalanced_game_reaches_its_known_mix() {
        // Row plays 0 with p so that 2p = 1 - p, and the value is 2/3.
        let t = vec![vec![1.0, 0.0], vec![0.0, 2.0]];
        let s = regret_match(&t, 8000);
        assert!(near(&s.rows, &[2.0 / 3.0, 1.0 / 3.0], 0.02), "{s:?}");
        assert!(near(&s.columns, &[2.0 / 3.0, 1.0 / 3.0], 0.02), "{s:?}");
        assert!((s.value - 2.0 / 3.0).abs() < 0.02, "{s:?}");
    }

    #[test]
    fn the_same_table_gives_the_same_bits() {
        let t = vec![vec![0.31, 0.77, 0.12], vec![0.5, 0.2, 0.9], vec![0.61, 0.33, 0.4]];
        assert_eq!(regret_match(&t, 64), regret_match(&t, 64));
    }

    #[test]
    fn one_option_each() {
        let s = regret_match(&[vec![0.7]], 8);
        assert_eq!(s.rows, vec![1.0]);
        assert_eq!(s.columns, vec![1.0]);
        assert!((s.value - 0.7).abs() < 1e-12);
    }
}
