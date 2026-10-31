"""Real games from VecEnv with the untrained network choosing every move, timed
(plan/PLAN.md B3, port/OBS.md).

    python -m rift.smoke --dll <target dir>/<profile>/rb_py.dll --games 256 --seconds 60

Run from `python/`. Inference is one forward pass per step on the GPU, at a batch
that fits this PC's 4 GB. Prints games/s including inference, the time per part,
and the peak GPU memory.
"""
import argparse
import json
import time

import numpy as np
import torch

from .env import load_rb_py, observation_tensors
from .net import NetConfig, RiftNet


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dll", default=None)
    ap.add_argument("--games", type=int, default=256)
    ap.add_argument("--seconds", type=float, default=60.0)
    ap.add_argument("--preset", default="default")
    ap.add_argument("--threads", type=int, default=8)
    ap.add_argument("--decks", default="pool")
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--device", default="cuda" if torch.cuda.is_available() else "cpu")
    ap.add_argument("--no-amp", action="store_true")
    ap.add_argument("--chunk", type=int, default=256, help="games per forward pass (RiftNet.act)")
    ap.add_argument("--after", action="store_true", help="the network reads after-state, and the environment fills it")
    args = ap.parse_args()

    rb_py = load_rb_py(args.dll)
    schema, table = rb_py.obs_schema(), rb_py.card_table()
    torch.manual_seed(args.seed)
    device = args.device
    cfg = NetConfig.preset(args.preset)
    cfg.after_state = args.after
    net = RiftNet(schema, table, cfg).to(device).eval()
    print(f"network: preset {args.preset}, {net.parameter_count() / 1e6:.2f}M parameters, on {device}")
    if device == "cuda":
        torch.cuda.reset_peak_memory_stats()
    use_amp = device == "cuda" and not args.no_amp

    env = rb_py.VecEnv(args.games, seed=args.seed, decks=args.decks, threads=args.threads, after=args.after)
    times = dict(observe=0.0, tensors=0.0, network=0.0, step=0.0)
    decisions = 0
    finished = 0
    reasons = {}
    turns = []
    steps_per_game = []
    legal_max = 0
    start = time.perf_counter()
    first_step = None
    finish_times = []
    with torch.inference_mode():
        # The card table is encoded once, before the clock that matters.
        net.cards.table_vectors()
        while time.perf_counter() - start < args.seconds:
            t0 = time.perf_counter()
            obs = env.observe()
            waiting = np.nonzero(obs["awaiting"])[0]
            t1 = time.perf_counter()
            tensors = observation_tensors(obs, device, waiting)
            t2 = time.perf_counter()
            with torch.autocast("cuda", dtype=torch.float16, enabled=use_amp):
                policy, _ = net.act(tensors, chunk=args.chunk)
            picks = torch.distributions.Categorical(logits=policy.float()).sample().cpu().numpy()
            t3 = time.perf_counter()
            # Every game normally waits, and then a list says the same thing faster.
            done = env.step(picks.tolist() if len(waiting) == args.games else dict(zip(waiting.tolist(), picks.tolist())))
            t4 = time.perf_counter()
            if first_step is None:
                first_step = (t4 - t0) * 1000
            times["observe"] += t1 - t0
            times["tensors"] += t2 - t1
            times["network"] += t3 - t2
            times["step"] += t4 - t3
            decisions += len(waiting)
            legal_max = max(legal_max, policy.shape[1])
            for game in done:
                finished += 1
                finish_times.append(t4 - start)
                reasons[game["reason"]] = reasons.get(game["reason"], 0) + 1
                turns.append(game["turn"])
                steps_per_game.append(game["steps"])
    elapsed = time.perf_counter() - start
    peak = torch.cuda.max_memory_allocated() / 1e6 if device == "cuda" else 0.0
    report = {
        "games_in_parallel": args.games,
        "preset": args.preset,
        "seconds": round(elapsed, 1),
        "games_finished": finished,
        "games_per_second": round(finished / elapsed, 2),
        # The early part of a run only finishes the short games: the second half is the steady rate.
        "games_per_second_second_half": round(sum(1 for t in finish_times if t >= elapsed / 2) / (elapsed / 2), 2),
        "decisions_per_second": round(decisions / elapsed, 1),
        "ms_per_step": {k: round(1000 * v / max(1, decisions / max(1, args.games)), 1) for k, v in times.items()},
        "end_reasons": reasons,
        "mean_decisions_per_game": round(float(np.mean(steps_per_game)), 1) if steps_per_game else None,
        "mean_turns": round(float(np.mean(turns)), 1) if turns else None,
        "peak_gpu_mb": round(peak),
        "first_step_ms": round(first_step or 0),
        "most_actions_in_a_batch": legal_max,
    }
    print(json.dumps(report, indent=1))


if __name__ == "__main__":
    main()
