//! The harness as a test, for agents that share a Cargo target directory:
//! `cargo run -p rb-diff` writes one `rb-diff.exe` that every checkout
//! overwrites, while a test binary's name carries a hash of its own checkout.
//!
//! ```text
//! RB_DIFF_ARGS="golden --dir C:/Users/A/Downloads/riftbound-simulator/port/golden --show 5" \
//!   cargo test --release -p rb-diff --test harness -- --ignored --nocapture
//! ```

#[test]
#[ignore = "runs the harness; set RB_DIFF_ARGS"]
fn harness() {
    let args = std::env::var("RB_DIFF_ARGS").expect("set RB_DIFF_ARGS, e.g. \"states --dir <repo>/port/golden\"");
    let mut argv = vec!["rb-diff".to_owned()];
    argv.extend(args.split_whitespace().map(str::to_owned));
    rb_diff::cli::run(argv);
}
