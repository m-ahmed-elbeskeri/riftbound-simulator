"""The trained network as the viewer's bot (`net:<checkpoint>`, and with play-time search
`net+search:sims=N,worlds=K@<checkpoint>`, `sim/viewer/netbot.ts`): one long-lived process that
loads Torch and a checkpoint once, then follows the viewer's games and answers its bot's decisions.

    python -m rift.netplay --checkpoint ../runs/ppo/b8-2026-11-07/u300.pt [--device cpu|cuda|auto]
    python -m rift.netplay --tiny out.pt [--mismatch]    # a small untrained checkpoint, for tests

The viewer starts it; a person never needs to. Run from `python/`, with `RB_PY_DLL` set.

**Each game is followed in Rust** (`rb_py.LiveGame`): dealt from the viewer's seed, decks and
battlefields, then every move the viewer applies, the person's and the bot's, is applied here
too, as its engine actions. That keeps the observation's memory (`port/OBS.md`): the recent
events, the cards seen, how long the opponent's hidden cards were held, which a state alone does
not have. The TypeScript engine is the oracle (`engine/CLAUDE.md`), so every move carries the
viewer's state hash and a different hash here stops that game for good: the error names the
step, and the Rust state is written beside it for `sim/cli/summary-diff.ts`.

**A decision** is the network's greedy move, as `rift.evaluate --modes greedy` plays (argmax of
the policy), on the observation `VecEnv` would give, after-state tables included when the network
reads them. A game dealt with `search` settings is played by B6's search instead (`rift.search`,
`LiveGame.search`), as `rift.evaluate --agent net+search:...` plays a `VecEnv` game: the same
settings, the same trees in Rust, the worlds sampled from what the deciding seat could know. A move
with one legal option needs neither. **A battlefield** is the network's pick on `MatchEnv`'s
question before a single game (`rb_py.battlefield_question`), never searched.

**The protocol**: one JSON object a line each way. The first line out is `{"ready": true, ...}`, or
`{"ready": false, "error": ...}` for a checkpoint this build refuses, and the process exits. Then
each request `{"id": n, "op": ...}` gets `{"id": n, "ok": true, ...}` or `{"id": n, "ok": false,
"error": ...}`, in order:

| op | Takes | Answers |
|---|---|---|
| `new` | `game`, `decks` (p1's and p2's as JSON text), `seed`, `picks` (two battlefield ids or nulls), `search` (optional: settings as `net+search:` takes them, `"sims=256,worlds=16"`, or `""` for the defaults) | `hash`, `search` (the settings, or null) |
| `apply` | `game`, `actions` (one move's, JSON text), `hash` (the viewer's after it) | `hash` |
| `choose` | `game`, `seat` | `pick`, `count`, `o` (the legal-move list's hash), `actions` (canonical JSON), `p` (the pick's share of the policy, or of the search's), `win` (P(win): the network's, or the search's for its pick), `seconds`, `sims` (0 unsearched) |
| `battlefield` | `mine`, `theirs` (JSON text), `seed` | `battlefield`, `options` |
| `close` | `game` | |
| `quit` | | and the process exits; so does a closed stdin |
"""
import argparse
import json
import math
import os
import sys
import time
from types import SimpleNamespace

import numpy as np
import torch

from .checkpoint import atomic_save, identity
from .env import load_rb_py
from .evaluate import network_from_checkpoint
from .league import play_network, state_copy
from .net import NetConfig, RiftNet
from .search import SPEC_PREFIX, parse_spec, run_job

#: Where a mismatch writes the Rust state, beside the viewer's own (`netbot.ts`).
DUMPS = os.path.join(os.path.dirname(__file__), "..", "..", "runs", "netplay")
#: The tests' network: `test_ppo.TINY_NET`, reading the after-state tables as u300 does.
TINY = dict(width=32, layers=1, heads=2, ff_mult=2, effect_width=16, effect_layers=1, effect_heads=2, policy_heads=2)


class Refused(Exception):
    """A request this process will not answer; the game it names stays as it was."""


class Server:
    def __init__(self, rb_py, net, device):
        self.rb = rb_py
        self.net = net
        self.after = bool(net.cfg.after_state)
        self.ctx = SimpleNamespace(chunk=256, device=device, amp=False, rng=np.random.default_rng(0))
        self.games = {}
        #: Each game's search settings, or None for the network alone.
        self.search = {}
        #: A game whose mirror went out of step, and why: nothing more is done with it.
        self.broken = {}

    def game(self, req):
        name = req["game"]
        if name in self.broken:
            raise Refused(self.broken[name])
        if name not in self.games:
            raise Refused(f"no game {name}")
        return self.games[name]

    def pick(self, obs):
        picks, logp, value = play_network(self.net, obs, np.array([0]), self.ctx, greedy=True)
        return int(picks[0]), float(math.exp(logp[0])), 1.0 / (1.0 + math.exp(-float(value[0])))

    def searched(self, game, seat, settings):
        """B6's search of the decision, from `seat`'s view: the pick, its share of what the
        worlds would play, the search's P(win) for it, and how many simulations ran."""
        job = game.search(seat, **settings)
        results, _ = run_job(self.net, job, self.ctx.chunk, self.ctx.device, self.ctx.amp)
        r = results[0]
        pick = int(r["pick"])
        win = r["q"][pick] if r["visits"][pick] > 0 else r["root_value"]
        if r["errors"]:
            print(f"netplay: the search hit {r['errors']} engine errors: {r['first_error']}", file=sys.stderr)
        return pick, float(r["policy"][pick]), float(win), int(r["sims"])

    def handle(self, req):
        op = req.get("op")
        if op == "new":
            a, b = req["decks"]
            picks = tuple(req.get("picks") or (None, None))
            search = req.get("search")
            settings = None if search is None else parse_spec(SPEC_PREFIX + (":" + search if search else ""))
            game = self.rb.LiveGame(a, b, int(req["seed"]), picks=picks, after=self.after)
            self.games[req["game"]] = game
            self.search[req["game"]] = settings
            self.broken.pop(req["game"], None)
            return dict(hash=game.hash(), search=settings)
        if op == "apply":
            game = self.game(req)
            got = game.apply(req["actions"])
            want = req.get("hash")
            if want is not None and want != got:
                os.makedirs(DUMPS, exist_ok=True)
                dump = os.path.abspath(os.path.join(DUMPS, f"{req['game']}-step{game.steps}-rust.json"))
                with open(dump, "w", encoding="utf-8") as f:
                    f.write(game.state_json())
                why = f"the Rust mirror of game {req['game']} went out of step at move {game.steps}: the viewer's state hash is {want}, Rust's {got}. The Rust state is in {dump}"
                self.broken[req["game"]] = why
                raise Refused(why)
            return dict(hash=got)
        if op == "choose":
            game = self.game(req)
            started = time.perf_counter()
            settings = self.search.get(req["game"])
            obs = game.observe(req.get("seat"))
            moves = game.moves()
            o = game.legal_summary()["o"]
            sims = 0
            if len(moves) == 1:
                pick, p, win = 0, 1.0, None
            elif settings is None:
                pick, p, win = self.pick(obs)
            else:
                pick, p, win, sims = self.searched(game, req.get("seat"), settings)
            return dict(pick=pick, count=len(moves), o=o, actions=moves[pick]["actions"], p=p, win=win, seconds=round(time.perf_counter() - started, 4), sims=sims)
        if op == "battlefield":
            obs, options = self.rb.battlefield_question(req["mine"], req["theirs"], int(req["seed"]), after=self.after)
            pick = 0 if len(options) == 1 else self.pick(obs)[0]
            return dict(battlefield=options[pick], options=options)
        if op == "close":
            self.games.pop(req["game"], None)
            self.search.pop(req["game"], None)
            self.broken.pop(req["game"], None)
            return {}
        raise Refused(f"no op {op}")


def write(out, value):
    out.write((json.dumps(value) + "\n").encode("utf-8"))
    out.flush()


def serve(args):
    # Only the protocol goes to stdout: anything printed by accident goes to stderr.
    out = sys.stdout.buffer
    sys.stdout = sys.stderr
    started = time.time()
    try:
        rb_py = load_rb_py(args.dll)
        if args.device == "auto":
            args.device = "cuda" if torch.cuda.is_available() else "cpu"
        if args.device == "cpu":
            torch.set_num_threads(max(1, min(args.threads, os.cpu_count() or 1)))
        if not hasattr(rb_py, "LiveGame"):
            raise SystemExit("this rb_py build has no LiveGame: rebuild rb-py (python/rift/README.md)")
        net, state = network_from_checkpoint(args.checkpoint, rb_py, args.device)
        server = Server(rb_py, net, args.device)
        # Torch's first pass takes about a second and a half on this PC: take it now, not on
        # the bot's first move.
        server.pick(rb_py.LiveGame("yi", "vex", 1, after=server.after).observe())
    except SystemExit as refusal:
        write(out, dict(ready=False, error=str(refusal)))
        return 1
    except Exception as e:  # noqa: BLE001 - whatever stops loading, the viewer shows it
        write(out, dict(ready=False, error=f"{type(e).__name__}: {e}"))
        return 1
    write(out, dict(ready=True, checkpoint=os.path.abspath(args.checkpoint), update=state.get("update"), device=args.device, after=server.after, seconds=round(time.time() - started, 2)))
    for line in sys.stdin.buffer:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except ValueError as e:
            write(out, dict(id=None, ok=False, error=f"not JSON: {e}"))
            continue
        if req.get("op") == "quit":
            write(out, dict(id=req.get("id"), ok=True))
            break
        try:
            write(out, dict(id=req.get("id"), ok=True, **server.handle(req)))
        except (Refused, ValueError, KeyError, IndexError, TypeError) as e:
            write(out, dict(id=req.get("id"), ok=False, error=str(e) if isinstance(e, (Refused, ValueError)) else f"{type(e).__name__}: {e}"))
    return 0


def make_tiny(path, rb_py, mismatch=False, seed=3):
    """An untrained network in a checkpoint `network_from_checkpoint` reads, as the cloud job's
    `network.pt` holds one. `mismatch`: its identity names an effect token this build does not
    have, so loading it is refused."""
    from .config import from_dict

    torch.manual_seed(seed)
    cfg = from_dict(dict(device="cpu", net=dict(preset="small", overrides=dict(TINY, after_state=True))))
    schema, table = rb_py.obs_schema(), rb_py.card_table()
    net = RiftNet(schema, table, NetConfig(**{**TINY, "after_state": True})).eval()
    ident = identity(schema, table)
    if mismatch:
        ident["effect_vocab"] = ident["effect_vocab"] + ["a token from another build"]
    atomic_save(dict(format="rift-ppo/1", update=0, config=cfg.raw, identity=ident, net=state_copy(net)), path)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--checkpoint", help="a checkpoint `rift.evaluate --a` accepts")
    ap.add_argument("--device", default="cpu", help="cpu, cuda, or auto: cuda if there is one")
    ap.add_argument("--threads", type=int, default=4, help="Torch threads on the CPU")
    ap.add_argument("--dll", default=None, help="rb_py.dll, or set RB_PY_DLL")
    ap.add_argument("--tiny", default=None, help="write a small untrained checkpoint here and stop")
    ap.add_argument("--mismatch", action="store_true", help="with --tiny: one this build refuses")
    args = ap.parse_args()
    if args.tiny:
        make_tiny(args.tiny, load_rb_py(args.dll), mismatch=args.mismatch)
        return 0
    if not args.checkpoint:
        ap.error("--checkpoint or --tiny")
    return serve(args)


if __name__ == "__main__":
    sys.exit(main())
