"""Behaviour cloning (plan/PLAN.md B4): `python -m rift.bc --config <file> [--resume]`.

Cross-entropy over legal actions toward the bot's move, value toward the winner, from the
shards of `rb-bc-log` (port/BC.md). Validation is whole shards held out, and a shard holds
whole games, so it is split by game; a check at the start refuses a game on both sides.
Run from the repository root.

Keys a config may hold, with their defaults, are `DEFAULTS` below. Any other is refused.
"""
import argparse
import gc
import json
import math
import os
import sys
import time

import numpy as np
import psutil
import torch
import torch.nn.functional as F
import yaml

from .checkpoint import atomic_save, identity
from .bcdata import Decisions, batches_of, read_header, shards_in, to_device
from .env import load_rb_py
from .net import NetConfig, RiftNet

DEFAULTS = {
    "run_dir": "runs/bc/run",
    "dll": None,
    "device": "cuda",
    "seed": 1,
    "net": {"preset": "small"},
    # Each: name, path, shards_per_group, keep (the share of its decisions a group reads),
    # value_weight, policy_weight, val_every.
    "sources": [],
    # Every Nth shard of each source (the first, then N on) is validation.
    "val_every": 10,
    # Decisions of validation the periodic check reads; the final check reads them all.
    "val_decisions": 20000,
    "batch": 384,
    # Decisions x longest decision: what a batch costs the GPU.
    "tokens": 40000,
    "bucket": 12288,
    "eval_batch": 512,
    "eval_tokens": 120000,
    "amp": True,
    "lr": 3.0e-4,
    "lr_final": 2.0e-5,
    "warmup_steps": 300,
    "weight_decay": 0.01,
    "grad_clip": 1.0,
    "value_weight": 0.5,
    # Share of one-move decisions kept: they teach the policy nothing and the value little.
    "forced_keep": 0.1,
    # Whichever comes first. The learning rate follows max_minutes.
    "max_minutes": 120,
    "max_steps": None,
    # After training: the value head again on games kept out of training. `value_refit: true` on
    # a source sets those games apart, with shards_per_group 0 and val_every 0.
    "value_refit_keep": 0.25,
    "value_refit_steps": 3000,
    "value_refit_lr": 1.0e-3,
    "eval_minutes": 10,
    "checkpoint_minutes": 10,
    "log_steps": 100,
    # While the GPU is full: how long to wait between tries.
    "oom_wait_seconds": 60,
    # Below this much free RAM, stop touching memory until it comes back: the PC is shared,
    # and a PPO run stops itself when free RAM runs out.
    "ram_low_mb": 300,
    "torch_threads": 2,
    # What `rift.bc_warmstart` reads, beside each source's `generate`.
    "profile": "bc-fast",
    "profile_inherits": "fast",
    "check": {},
}


def read_config(path):
    with open(path, encoding="utf8") as f:
        given = yaml.safe_load(f) or {}
    unknown = set(given) - set(DEFAULTS)
    if unknown:
        raise SystemExit(f"{path}: no such setting: {sorted(unknown)}")
    return {**DEFAULTS, **given}


def split_shards(cfg, fingerprint=None, after=False):
    """Per source: training shards and validation shards. Refuses a game on both sides, and a
    shard stamped with another observation or card table: its numbers would mean other cards.
    A shard with no stamp is from before stamps, and only warned about."""
    train, val = {}, {}
    seen = {}
    unstamped = 0
    for s, source in enumerate(cfg["sources"]):
        paths = shards_in(source["path"])
        if not paths:
            raise SystemExit(f"{source['path']}: no shards")
        every = source.get("val_every", cfg["val_every"])
        held = set(paths[::every]) if every else set()
        train[s] = [p for p in paths if p not in held]
        val[s] = [p for p in paths if p in held]
        for path in paths:
            side = path in held
            header = read_header(path)[0]
            if after and not header.get("after"):
                raise SystemExit(f"{path} was logged without after-state, and this network reads it: `after: true` in its `generate`")
            stamp = header.get("obs_fingerprint")
            if stamp is None:
                unstamped += 1
            elif fingerprint is not None and stamp != fingerprint:
                raise SystemExit(f"{path} was written for another card table or observation ({stamp}, this build is {fingerprint}): generate it again")
            for game in header["games"]:
                key = (source["path"], game["index"])
                if seen.setdefault(key, side) != side:
                    raise SystemExit(f"game {key} is on both sides of the validation split")
    if unstamped:
        print(f"{unstamped} shards carry no card table stamp: read as this build's", flush=True)
    return train, val


def network_state(net, schema, table, preset, overrides, **extra):
    """The network as `rift.train` and `rift.evaluate` read it: `config`, `identity` and `net`.
    So a warm start is `init_from: <this file>` in a PPO config with the same `net` section."""
    weights = {name: value.detach().cpu().clone() for name, value in net.state_dict().items()}
    return dict(format="rift-bc/1", config={"net": {"preset": preset, "overrides": overrides}}, identity=identity(schema, table), net=weights, **extra)


class ShardCycle:
    """A source's shards, shuffled, again and again."""

    def __init__(self, paths, rng):
        self.paths = list(paths)
        self.order = []
        self.rng = rng
        self.passes = 0

    def take(self, n):
        out = []
        for _ in range(n):
            if not self.paths:
                break
            if not self.order:
                self.order = [self.paths[i] for i in self.rng.permutation(len(self.paths))]
                self.passes += 1
            out.append(self.order.pop())
        return out


def lr_at(cfg, step, seconds):
    if step < cfg["warmup_steps"]:
        return cfg["lr"] * (step + 1) / cfg["warmup_steps"]
    progress = min(1.0, seconds / (cfg["max_minutes"] * 60))
    return cfg["lr_final"] + 0.5 * (cfg["lr"] - cfg["lr_final"]) * (1 + math.cos(math.pi * progress))


def weights_for(data, cfg):
    """Per decision, how much it counts toward the policy and toward the value."""
    pw = np.array([s.get("policy_weight", 1.0) for s in cfg["sources"]], dtype=np.float32)[data.source]
    vw = np.array([s.get("value_weight", 1.0) for s in cfg["sources"]], dtype=np.float32)[data.source]
    return pw, vw


def losses(net, batch, labels, wins, policy_weight, value_weight):
    """Cross-entropy over legal actions and the value's, as means over what they count on."""
    out = net(batch, heads="policy_value", cut=True)
    logits = out["policy"].float()
    teach = (labels < logits.shape[1]) & (policy_weight > 0) & batch["action_mask"].sum(1).gt(1)
    if teach.any():
        ce = F.cross_entropy(logits[teach], labels[teach], reduction="none")
        policy_loss = (ce * policy_weight[teach]).sum() / policy_weight[teach].sum()
    else:
        policy_loss = logits.sum() * 0.0 if torch.isfinite(logits).all() else out["value"].sum() * 0.0
    keep = value_weight > 0
    if keep.any():
        value_loss = (F.binary_cross_entropy_with_logits(out["value"].float()[keep], wins[keep], reduction="none") * value_weight[keep]).sum() / value_weight[keep].sum()
    else:
        value_loss = out["value"].sum() * 0.0
    return policy_loss, value_loss, out


class Trainer:
    def __init__(self, cfg, resume):
        self.cfg = cfg
        self.run_dir = cfg["run_dir"]
        os.makedirs(self.run_dir, exist_ok=True)
        self.rb_py = load_rb_py(cfg["dll"])
        self.schema = self.rb_py.obs_schema()
        self.table = self.rb_py.card_table()
        self.device = cfg["device"] if torch.cuda.is_available() or cfg["device"] == "cpu" else "cpu"
        torch.set_num_threads(cfg["torch_threads"])
        torch.manual_seed(cfg["seed"])
        self.rng = np.random.default_rng(cfg["seed"])
        self.preset = cfg["net"].get("preset", "small")
        self.overrides = {k: v for k, v in cfg["net"].items() if k != "preset"}
        net_cfg = NetConfig.preset(self.preset)
        for key, value in self.overrides.items():
            setattr(net_cfg, key, value)
        self.net = RiftNet(self.schema, self.table, net_cfg)
        self.say(f"network: {self.net.parameter_count() / 1e6:.2f}M parameters, on {self.device}")
        fingerprint = self.rb_py.obs_fingerprint() if hasattr(self.rb_py, "obs_fingerprint") else None
        self.after = net_cfg.after_state
        self.train_shards, self.val_shards = split_shards(cfg, fingerprint, self.after)
        for s, source in enumerate(cfg["sources"]):
            self.say(f"{source['name']}: {len(self.train_shards[s])} training shards, {len(self.val_shards[s])} validation shards")
        self.cycles = {s: ShardCycle(p, self.rng) for s, p in self.train_shards.items()}
        self.source_index = {os.path.normpath(source["path"]): s for s, source in enumerate(cfg["sources"])}
        decay, plain = [], []
        for name, p in self.net.named_parameters():
            (plain if p.ndim < 2 or "norm" in name or "name" in name or "token" in name else decay).append(p)
        self.optimizer = torch.optim.AdamW([dict(params=decay, weight_decay=cfg["weight_decay"]), dict(params=plain, weight_decay=0.0)], lr=cfg["lr"], betas=(0.9, 0.999), eps=1e-8)
        self.amp = cfg["amp"] and self.device == "cuda"
        self.scaler = torch.amp.GradScaler("cuda", enabled=self.amp)
        self.step = 0
        self.samples = 0
        self.seconds = 0.0
        self.tokens = cfg["tokens"]
        self.batch = cfg["batch"]
        self.best = None
        self.value_mean = None
        self.waited = 0.0
        self.oom_count = 0
        self.log = open(os.path.join(self.run_dir, "log.jsonl"), "a", encoding="utf8")
        self.val_quick = None
        self.to_gpu_when_it_fits()
        if resume:
            self.load(resume)

    def to_gpu_when_it_fits(self):
        """The GPU may be full of someone else's run: wait for it, up to the time limit."""
        began = time.perf_counter()
        while True:
            try:
                self.net.to(self.device)
                return
            except torch.cuda.OutOfMemoryError:
                gc.collect()
                torch.cuda.empty_cache()
                if time.perf_counter() - began > self.cfg["max_minutes"] * 60:
                    raise
                self.say(f"the GPU is full, waiting {self.cfg['oom_wait_seconds']}s")
                time.sleep(self.cfg["oom_wait_seconds"])

    def say(self, message):
        print(time.strftime("%H:%M:%S"), message, flush=True)

    def record(self, kind, **values):
        self.log.write(json.dumps(dict(kind=kind, step=self.step, seconds=round(self.seconds, 1), samples=self.samples, **values)) + "\n")
        self.log.flush()

    def source_of(self, path):
        return self.source_index[os.path.normpath(os.path.dirname(path))]

    def load_group(self):
        """Many games, a few decisions each. Every decision of a game shares its winner, and
        a group with few games and all their decisions teaches the value head who won those
        games: it scored 0.19 in training and 1.09 on validation, against 0.69 for a constant,
        and read what it had memorised as confidence. So `keep` of each source's decisions."""
        paths = []
        share = {}
        for s, source in enumerate(self.cfg["sources"]):
            taken = self.cycles[s].take(source.get("shards_per_group", 1))
            paths.extend(taken)
            share[s] = source.get("keep", 1.0)
        forced = self.cfg["forced_keep"]

        def select(path, legal):
            chance = share[self.source_of(path)] * np.where(legal > 1, 1.0, forced)
            return self.rng.random(len(legal)) < chance

        return Decisions(paths, self.source_of, select, after=self.after)

    def save(self, name, keep_trainer=True):
        extra = dict(step=self.step, samples=self.samples, seconds=self.seconds, bc_config=self.cfg, best=self.best, value_mean=self.value_mean)
        if keep_trainer:
            cuda = torch.cuda.get_rng_state_all() if self.device == "cuda" else None
            extra.update(optimizer=self.optimizer.state_dict(), scaler=self.scaler.state_dict(), rng_numpy=self.rng.bit_generator.state, rng_torch=torch.get_rng_state(), rng_cuda=cuda, cycles={s: dict(order=c.order, passes=c.passes) for s, c in self.cycles.items()})
        atomic_save(network_state(self.net, self.schema, self.table, self.preset, self.overrides, **extra), os.path.join(self.run_dir, name))

    def load(self, path):
        state = torch.load(path, map_location="cpu", weights_only=False)
        self.net.load_state_dict(state["net"])
        self.optimizer.load_state_dict(state["optimizer"])
        self.scaler.load_state_dict(state["scaler"])
        self.rng.bit_generator.state = state["rng_numpy"]
        torch.set_rng_state(state["rng_torch"])
        if state["rng_cuda"] is not None and self.device == "cuda":
            torch.cuda.set_rng_state_all(state["rng_cuda"])
        for s, saved in state["cycles"].items():
            self.cycles[s].order = list(saved["order"])
            self.cycles[s].passes = saved["passes"]
        self.step, self.samples, self.seconds = state["step"], state["samples"], state["seconds"]
        self.best, self.value_mean = state["best"], state["value_mean"]
        self.say(f"resumed {path} at step {self.step}, {self.seconds / 60:.1f} minutes in")

    def yield_ram(self):
        """Wait, up to the time limit, while the PC is out of memory."""
        waited = False
        while psutil.virtual_memory().available < self.cfg["ram_low_mb"] * 1e6 and not self.out_of_time():
            if not waited:
                self.say(f"under {self.cfg['ram_low_mb']} MB of RAM free: waiting")
                waited = True
            time.sleep(15)
        if waited:
            self.say("RAM is back: going on")

    def run_batch(self, data, at, wins, policy_weight, value_weight, lr):
        """One optimizer step. Out of memory: smaller batches, then waiting. True if it ran."""
        cfg = self.cfg
        at_now = [at]
        while at_now:
            part = at_now.pop()
            try:
                batch = to_device(data.arrays(part), self.device)
                labels = torch.from_numpy(data.column("label")[part].astype(np.int64)).to(self.device)
                won = torch.from_numpy(wins[part]).to(self.device)
                pw = torch.from_numpy(policy_weight[part]).to(self.device)
                vw = torch.from_numpy(value_weight[part]).to(self.device)
                for group in self.optimizer.param_groups:
                    group["lr"] = lr
                self.optimizer.zero_grad(set_to_none=True)
                with torch.autocast("cuda", dtype=torch.float16, enabled=self.amp):
                    policy_loss, value_loss, _ = losses(self.net, batch, labels, won, pw, vw)
                    loss = policy_loss + cfg["value_weight"] * value_loss
                if not torch.isfinite(loss):
                    raise RuntimeError(f"loss is {loss.item()} at step {self.step}")
                self.scaler.scale(loss).backward()
                self.scaler.unscale_(self.optimizer)
                grad = torch.nn.utils.clip_grad_norm_(self.net.parameters(), cfg["grad_clip"])
                self.scaler.step(self.optimizer)
                self.scaler.update()
                self.step += 1
                self.samples += len(part)
                self.running["policy"] += policy_loss.item()
                self.running["value"] += value_loss.item()
                self.running["grad"] += float(grad)
                self.running["n"] += 1
                del batch, labels, won, pw, vw, loss, policy_loss, value_loss
            except torch.cuda.OutOfMemoryError:
                self.optimizer.zero_grad(set_to_none=True)
                batch = labels = won = pw = vw = loss = policy_loss = value_loss = None
                gc.collect()
                torch.cuda.empty_cache()
                self.oom_count += 1
                self.tokens = max(4000, int(self.tokens * 0.8))
                self.batch = max(32, int(self.batch * 0.8))
                if len(part) > 32:
                    self.say(f"out of memory at {len(part)} decisions: splitting, batches now at most {self.batch} decisions and {self.tokens} tokens")
                    half = len(part) // 2
                    at_now += [part[:half], part[half:]]
                else:
                    wait = cfg["oom_wait_seconds"]
                    self.say(f"out of memory at {len(part)} decisions: the GPU is full, waiting {wait}s")
                    self.record("oom_wait", seconds_waiting=wait)
                    time.sleep(wait)
                    self.waited += wait
                    at_now.append(part)
                    if self.out_of_time():
                        return False
        return True

    def out_of_time(self):
        cfg = self.cfg
        gap = time.perf_counter() - self.tick
        now = self.seconds + (gap if gap <= 900 else 0)
        return now >= cfg["max_minutes"] * 60 or (cfg["max_steps"] is not None and self.step >= cfg["max_steps"])

    def clock(self):
        """A gap this long between two ticks is the PC stalling or asleep, not training:
        it would eat the time limit and jump the learning rate."""
        now = time.perf_counter()
        gap = now - self.tick
        if gap > 900:
            self.say(f"the clock jumped {gap:.0f}s: not counted")
            self.record("stall", gap=gap)
        else:
            self.seconds += gap
        self.tick = now

    @torch.no_grad()
    def evaluate(self, data, at, label):
        """Top-1 agreement and value quality on these decisions, per source and in all."""
        cfg = self.cfg
        self.net.eval()
        logit_v = np.zeros(len(at), dtype=np.float32)
        top_row = np.zeros(len(at), dtype=np.int64)
        ce = np.zeros(len(at), dtype=np.float32)
        at = np.asarray(at)
        position = np.zeros(len(data), dtype=np.int64)
        position[at] = np.arange(len(at))
        labels = data.column("label")
        order = batches_of(data.sizes, at, cfg["eval_batch"], cfg["eval_tokens"], max(cfg["eval_batch"] * 8, 1024), np.random.default_rng(0))
        for part in order:
            pending = [part]
            while pending:
                piece = pending.pop()
                try:
                    batch = to_device(data.arrays(piece), self.device)
                    with torch.autocast("cuda", dtype=torch.float16, enabled=self.amp):
                        out = self.net(batch, heads="policy_value", cut=True)
                    logits = out["policy"].float()
                    picked = logits.argmax(1)
                    lab = torch.from_numpy(labels[piece].astype(np.int64)).to(self.device)
                    in_range = lab < logits.shape[1]
                    nll = torch.full((len(piece),), float("nan"), device=self.device)
                    if in_range.any():
                        nll[in_range] = F.cross_entropy(logits[in_range], lab[in_range], reduction="none")
                    idx = position[piece]
                    logit_v[idx] = out["value"].float().cpu().numpy()
                    top_row[idx] = picked.cpu().numpy()
                    ce[idx] = nll.cpu().numpy()
                    del batch, out, logits
                except torch.cuda.OutOfMemoryError:
                    gc.collect()
                    torch.cuda.empty_cache()
                    if len(piece) > 16:
                        half = len(piece) // 2
                        pending += [piece[:half], piece[half:]]
                    else:
                        self.say("out of memory evaluating: the GPU is full, waiting")
                        time.sleep(cfg["oom_wait_seconds"])
                        pending.append(piece)
        self.net.train()
        result = {}
        lab, legal, source = labels[at], data.column("legal")[at], data.source[at]
        target = data.seat_won()[at]
        p = 1 / (1 + np.exp(-logit_v.astype(np.float64)))
        base = self.value_mean if self.value_mean is not None else 0.5
        for s, source_cfg in [(None, None)] + list(enumerate(cfg["sources"])):
            mine = np.ones(len(at), dtype=bool) if s is None else source == s
            if not mine.any():
                continue
            real = mine & (legal > 1)
            row = dict(decisions=int(mine.sum()), real=int(real.sum()))
            row["top1_real"] = float((top_row[real] == lab[real]).mean()) if real.any() else None
            row["top1_all"] = float((top_row[mine] == lab[mine]).mean())
            good = real & np.isfinite(ce)
            row["policy_loss_real"] = float(ce[good].mean()) if good.any() else None
            row["past_cap"] = int((lab[mine] >= 96).sum())
            q = np.clip(p[mine], 1e-6, 1 - 1e-6)
            z = target[mine]
            row["brier"] = float(((q - z) ** 2).mean())
            row["log_loss"] = float((-(z * np.log(q) + (1 - z) * np.log(1 - q))).mean())
            row["brier_constant"] = float(((base - z) ** 2).mean())
            row["log_loss_constant"] = float((-(z * np.log(base) + (1 - z) * np.log(1 - base))).mean())
            decided = z != 0.5
            row["value_accuracy"] = float(((q[decided] > 0.5) == (z[decided] > 0.5)).mean()) if decided.any() else None
            row["value_base"] = float(base)
            result["all" if s is None else source_cfg["name"]] = row
        self.record("eval", label=label, result=result)
        whole = result["all"]
        self.say(f"{label}: top-1 {whole['top1_real']:.3f} on {whole['real']} real decisions, policy loss {whole['policy_loss_real']:.3f}; value Brier {whole['brier']:.4f} (constant {whole['brier_constant']:.4f}), log loss {whole['log_loss']:.4f} (constant {whole['log_loss_constant']:.4f}), accuracy {whole['value_accuracy']:.3f}")
        return result

    def quick_validation(self):
        """A fixed sample of validation games, whole games' decisions, kept in memory."""
        if self.val_quick is None:
            paths = []
            for s in self.val_shards:
                paths.extend(self.val_shards[s][:1])
            data = Decisions(paths, self.source_of, after=self.after)
            rng = np.random.default_rng(12345)
            keep = np.nonzero(data.column("legal") > 1)[0]
            sample = np.sort(rng.permutation(keep)[: self.cfg["val_decisions"]])
            self.val_quick = (data, sample)
        return self.val_quick

    def refit_value(self):
        """The value head again, from nothing, with the body frozen, on games the body never
        trained on (sources with `value_refit: true`). 15,000 games are 15,000 win or loss labels,
        and a network of this size learns those games: its log loss on validation fell to 0.53
        and rose past a constant's 0.69 while the policy kept improving. On unseen games what
        the body remembers does not help, so the head can only learn what generalises."""
        cfg = self.cfg
        refit = [s for s, source in enumerate(cfg["sources"]) if source.get("value_refit")]
        paths = [p for s in refit for p in self.train_shards[s]]
        if not paths:
            return None
        began = time.perf_counter()
        share = cfg["value_refit_keep"]
        forced = cfg["forced_keep"]
        data = Decisions(paths, self.source_of, lambda path, legal: self.rng.random(len(legal)) < share * np.where(legal > 1, 1.0, forced), after=self.after)
        wins = data.seat_won()
        features = np.zeros((len(data), self.net.value[0].in_features), dtype=np.float32)
        captured = []
        hook = self.net.value.register_forward_pre_hook(lambda module, args: captured.append(args[0]))
        self.net.eval()
        with torch.no_grad():
            for at in batches_of(data.sizes, np.arange(len(data)), cfg["eval_batch"], cfg["eval_tokens"], cfg["eval_batch"] * 8, self.rng):
                captured.clear()
                with torch.autocast("cuda", dtype=torch.float16, enabled=self.amp):
                    self.net(to_device(data.arrays(at), self.device), heads="policy_value", cut=True)
                features[at] = captured[0].float().cpu().numpy()
        hook.remove()
        games = data.column("game_index")
        del data
        for layer in self.net.value:
            if hasattr(layer, "reset_parameters"):
                layer.reset_parameters()
        # A held-out fifth of these games says when to stop.
        names = np.unique(games)
        held = np.isin(games, self.rng.permutation(names)[: max(1, len(names) // 5)])
        x = torch.from_numpy(features).to(self.device)
        z = torch.from_numpy(wins).to(self.device)
        fit, stop = torch.from_numpy(np.nonzero(~held)[0]).to(self.device), torch.from_numpy(np.nonzero(held)[0]).to(self.device)
        optimizer = torch.optim.AdamW(self.net.value.parameters(), lr=cfg["value_refit_lr"], weight_decay=0.05)
        steps = cfg["value_refit_steps"]
        best, best_state = float("inf"), None
        self.net.train()
        for step in range(steps):
            at = fit[torch.randint(len(fit), (1024,), device=self.device)]
            loss = F.binary_cross_entropy_with_logits(self.net.value(x[at]).squeeze(-1), z[at])
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            optimizer.step()
            if (step + 1) % 100 == 0:
                with torch.no_grad():
                    score = F.binary_cross_entropy_with_logits(self.net.value(x[stop]).squeeze(-1), z[stop]).item()
                if score < best:
                    best, best_state = score, {k: v.detach().clone() for k, v in self.net.value.state_dict().items()}
        self.net.value.load_state_dict(best_state)
        result = dict(games=len(names), decisions=len(games), held_out_log_loss=best, took=time.perf_counter() - began)
        self.say(f"value head refitted on {len(names)} unseen games, {len(games)} decisions: held-out log loss {best:.4f}, {result['took']:.0f}s")
        self.record("value_refit", **result)
        del x, z, features
        return result

    def final_validation(self, suffix=""):
        """Every validation shard, a source at a time."""
        out = {}
        for s, source in enumerate(self.cfg["sources"]):
            paths = self.val_shards[s]
            for at in range(0, len(paths), 4):
                data = Decisions(paths[at:at + 4], self.source_of, after=self.after)
                result = self.evaluate(data, np.arange(len(data)), f"final {source['name']} {at // 4}")
                row = result[source["name"]]
                out.setdefault(source["name"], []).append(row)
                del data
        combined = {}
        for name, rows in out.items():
            total = sum(r["decisions"] for r in rows)
            real = sum(r["real"] for r in rows)
            mix = dict(decisions=total, real=real)
            for key in ("top1_real", "policy_loss_real"):
                mix[key] = sum(r[key] * r["real"] for r in rows if r[key] is not None) / max(real, 1)
            for key in ("top1_all", "brier", "log_loss", "brier_constant", "log_loss_constant", "value_accuracy"):
                mix[key] = sum(r[key] * r["decisions"] for r in rows if r[key] is not None) / max(total, 1)
            mix["past_cap"] = sum(r["past_cap"] for r in rows)
            mix["value_base"] = rows[0]["value_base"]
            combined[name] = mix
        self.record("final", result=combined)
        with open(os.path.join(self.run_dir, f"final{suffix}.json"), "w", encoding="utf8") as f:
            json.dump(dict(step=self.step, samples=self.samples, seconds=self.seconds, oom=self.oom_count, waited=self.waited, result=combined), f, indent=1)
        for name, mix in combined.items():
            self.say(f"final {name}: {mix}")
        return combined

    def run(self):
        cfg = self.cfg
        self.tick = time.perf_counter()
        self.running = dict(policy=0.0, value=0.0, grad=0.0, n=0)
        last_eval = self.seconds
        last_save = self.seconds
        last_log = time.perf_counter()
        self.net.train()
        samples_at_log = self.samples
        while not self.out_of_time():
            data = self.load_group()
            wins = data.seat_won()
            policy_weight, value_weight = weights_for(data, cfg)
            if self.value_mean is None:
                counted = value_weight > 0
                self.value_mean = float(wins[counted].mean()) if counted.any() else 0.5
            order = self.rng.permutation(len(data))
            plan = batches_of(data.sizes, order, self.batch, self.tokens, cfg["bucket"], self.rng)
            for at in plan:
                if self.out_of_time():
                    break
                self.clock()
                lr = lr_at(cfg, self.step, self.seconds)
                if not self.run_batch(data, at, wins, policy_weight, value_weight, lr):
                    break
                if self.step % cfg["log_steps"] == 0 and self.running["n"]:
                    self.yield_ram()
                    self.clock()
                    now = time.perf_counter()
                    rate = (self.samples - samples_at_log) / max(now - last_log, 1e-6)
                    n = self.running["n"]
                    gpu = torch.cuda.max_memory_allocated() / 1e6 if self.device == "cuda" else 0.0
                    self.say(f"step {self.step}, {self.samples} decisions, {rate:.0f}/s, policy {self.running['policy'] / n:.3f}, value {self.running['value'] / n:.3f}, grad {self.running['grad'] / n:.2f}, lr {lr:.2e}, batch {len(at)}, peak GPU {gpu:.0f} MB, {self.seconds / 60:.1f} min")
                    self.record("train", policy=self.running["policy"] / n, value=self.running["value"] / n, grad=self.running["grad"] / n, lr=lr, rate=rate, gpu_mb=gpu)
                    self.running = dict(policy=0.0, value=0.0, grad=0.0, n=0)
                    samples_at_log, last_log = self.samples, now
                self.clock()
                if self.seconds - last_eval >= cfg["eval_minutes"] * 60:
                    quick, sample = self.quick_validation()
                    result = self.evaluate(quick, sample, f"step {self.step}")
                    score = result["all"]["policy_loss_real"]
                    if self.best is None or score < self.best:
                        self.best = score
                        self.save("best.pt", keep_trainer=False)
                    self.clock()
                    last_eval = self.seconds
                if self.seconds - last_save >= cfg["checkpoint_minutes"] * 60:
                    self.save("latest.pt")
                    self.clock()
                    last_save = self.seconds
            del data, wins, policy_weight, value_weight
            gc.collect()
        self.clock()
        self.save("latest.pt")
        self.say(f"trained: {self.step} steps, {self.samples} decisions, {self.seconds / 60:.1f} minutes, {self.oom_count} out of memory, {self.waited:.0f}s waited")
        self.val_quick = None
        self.final_validation("-before-refit")
        if self.refit_value():
            self.final_validation()
        self.save("final.pt", keep_trainer=False)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", required=True)
    parser.add_argument("--resume", nargs="?", const="latest", default=None, help="continue from this checkpoint, the run's latest.pt by default")
    parser.add_argument("--only-final", action="store_true", help="skip training: read final.pt (or --resume's file) and run the final validation")
    parser.add_argument("--refit-value", action="store_true", help="skip training: read final.pt, refit the value head, validate, and write final.pt again")
    args = parser.parse_args()
    cfg = read_config(args.config)
    resume = None
    if args.resume:
        resume = os.path.join(cfg["run_dir"], "latest.pt") if args.resume == "latest" else args.resume
    elif not args.only_final and not args.refit_value and os.path.exists(os.path.join(cfg["run_dir"], "latest.pt")):
        raise SystemExit(f"{cfg['run_dir']} already has a run: pass --resume, or use another run_dir")
    trainer = Trainer(cfg, None if args.only_final or args.refit_value else resume)
    if args.refit_value:
        state = torch.load(resume or os.path.join(cfg["run_dir"], "final.pt"), map_location="cpu", weights_only=False)
        trainer.net.load_state_dict(state["net"])
        trainer.value_mean, trainer.step, trainer.samples, trainer.seconds, trainer.best = state.get("value_mean"), state["step"], state["samples"], state["seconds"], state.get("best")
        trainer.tick = time.perf_counter()
        trainer.refit_value()
        trainer.final_validation()
        trainer.save("final.pt", keep_trainer=False)
    elif args.only_final:
        state = torch.load(resume or os.path.join(cfg["run_dir"], "best.pt"), map_location="cpu", weights_only=False)
        trainer.net.load_state_dict(state["net"])
        trainer.value_mean = state.get("value_mean")
        trainer.tick = time.perf_counter()
        trainer.final_validation()
    else:
        trainer.run()


if __name__ == "__main__":
    sys.exit(main())
