"""The network with play-time search (plan B6), as an opponent like any other. The trees run
in Rust (`rb_sim::search`); this answers what they ask, in one batch per round across every
world of every game.

    net+search:sims=64,worlds=16
    net+search:sims=64,worlds=16,sampler=heads,table=0,surprise=0.65

`rift/README.md` has every setting. `run_job` also answers a live game's search
(`LiveGame.search`, the viewer's `net+search:...@<checkpoint>` bot in `rift.netplay`).
"""
import time

import numpy as np
import torch

from .league import Opponent

SPEC_PREFIX = "net+search"
#: Settings a spec can name, and their types. `env.search` has the defaults.
SETTINGS = {
    "sims": int,
    "worlds": int,
    "seed": int,
    "c_puct": float,
    "fpu": float,
    "surprise": float,
    "table": int,
    "rm_iterations": int,
    "ms": float,
    "sampler": str,
    "transpositions": int,
}


def parse_spec(spec):
    """`net+search:sims=N,worlds=K,...` as a dict of settings. A key it does not know is refused."""
    if spec == SPEC_PREFIX:
        return {}
    if not spec.startswith(SPEC_PREFIX + ":"):
        raise ValueError(f"not a search spec: {spec}")
    settings = {}
    for part in spec[len(SPEC_PREFIX) + 1 :].split(","):
        key, equals, value = part.partition("=")
        if not equals or key not in SETTINGS:
            raise ValueError(f"{spec}: no setting {part}. There are {sorted(SETTINGS)}")
        settings[key] = SETTINGS[key](value)
    if "transpositions" in settings:
        settings["transpositions"] = bool(settings["transpositions"])
    return settings


def run_job(net, job, chunk, device, amp):
    """Answer what a search job asks, one batch a round, until it is done: `env.search`'s job
    or a live game's (`LiveGame.search`, `rift.netplay`). Returns its results and the seconds
    spent in the network."""
    network = 0.0
    while True:
        n, obs = job.requests()
        if n == 0:
            break
        at = time.perf_counter()
        rows = np.arange(n)
        with torch.inference_mode():
            if job.wants_heads():
                policy, value, hidden, deck = net.search_heads(obs, rows, chunk=chunk, device=device, amp=amp)
                job.set_heads(hidden, deck)
            else:
                policy, value = net.act_arrays(obs, rows, chunk=chunk, device=device, amp=amp)
                policy = policy.float().cpu().numpy()
                value = value.float().cpu().numpy()
        network += time.perf_counter() - at
        job.answer(np.asarray(policy, dtype=np.float32, order="C"), np.asarray(value, dtype=np.float32, order="C"))
    return job.results(), network


class SearchOpponent(Opponent):
    """`act` searches each game's decision and plays the best move. Deterministic at a fixed
    `sims` given the deal, on a device that repeats. `summary()` says what it cost."""

    def __init__(self, net, name, settings, threads=8):
        self.net = net
        self.name = name
        self.settings = dict(settings)
        self.threads = threads
        self.reset()

    def reset(self):
        self.stats = dict(decisions=0, batches=0, requests=0, sims=0, evals=0, cache_hits=0, nodes=0, cuts=0, transpositions=0, tables=0, errors=0, mismatches=0, unmatched=0, network_s=0.0, rust_wall_s=0.0, wall_s=0.0, engine_s=0.0, encode_s=0.0, tree_s=0.0, build_s=0.0)
        self.first_error = None
        self.last = None

    def act(self, ctx, games):
        started = time.perf_counter()
        job = ctx.env.search(games.tolist(), threads=self.threads, after=self.net.cfg.after_state, **self.settings)
        results, network = run_job(self.net, job, ctx.chunk, ctx.device, ctx.amp)
        self._count(job, results, network, time.perf_counter() - started)
        self.last = results
        return np.array([r["pick"] for r in results], dtype=np.int64)

    def _count(self, job, results, network, wall):
        s = self.stats
        s["decisions"] += len(results)
        s["batches"] += job.batches
        s["requests"] += job.requests_total
        s["network_s"] += network
        s["rust_wall_s"] += job.wall_s
        s["wall_s"] += wall
        for r in results:
            if "sims" not in r:
                continue
            s["sims"] += r["sims"]
            s["evals"] += r["evals"]
            s["cache_hits"] += r["cache_hits"]
            s["nodes"] += r["nodes"]
            s["cuts"] += r["cuts"]
            s["transpositions"] += r["transpositions"]
            s["tables"] += int(r["table_root"])
            s["errors"] += r["errors"]
            s["mismatches"] += int(r["root_mismatch"])
            s["unmatched"] += r["unmatched_moves"]
            s["engine_s"] += r["engine_s"]
            s["encode_s"] += r["encode_s"]
            s["tree_s"] += r["tree_s"]
            s["build_s"] += r["build_s"]
            if self.first_error is None and r["first_error"]:
                self.first_error = r["first_error"]

    def summary(self):
        s = dict(self.stats)
        n = max(1, s["decisions"])
        wall = max(1e-9, s["wall_s"])
        cpu = max(1e-9, s["engine_s"] + s["encode_s"] + s["tree_s"] + s["build_s"])
        positions = max(1, s["evals"] + s["cache_hits"])
        s.update(
            spec=self.name,
            first_error=self.first_error,
            decisions_per_s=s["decisions"] / wall,
            sims_per_decision=s["sims"] / n,
            evals_per_decision=s["requests"] / n,
            batch_size=s["requests"] / max(1, s["batches"]),
            cache_share=s["cache_hits"] / positions,
            cuts_per_decision=s["cuts"] / n,
            share_network=s["network_s"] / wall,
            share_rust_wall=s["rust_wall_s"] / wall,
            share_engine=s["engine_s"] / cpu,
            share_encode=s["encode_s"] / cpu,
            share_tree=(s["tree_s"] + s["build_s"]) / cpu,
        )
        return s
