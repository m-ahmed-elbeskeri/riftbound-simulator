"""
Entity networks for the Riftbound bot: a small transformer over the cards on
the table, trained here with PyTorch and run by the bot in plain JavaScript
(sim/entitynet.ts), which mirrors every operation below exactly.

  python python/entity_net.py --data runs/.../data --out models/x --init models/x --epochs 6

Reads the binary dataset written by sim/entitydata.ts, trains a value network
(who wins from here) and a policy network (which move the search or the
expert picked), and writes each as JSON the bot loads: value.json, policy.json.

Architecture (both networks share the encoder design, not the weights):
  token_i = Emb[name_i] + W_f feats_i          one per card on the table
  x = [CLS, token_1..n]; 2 pre-LayerNorm transformer blocks; final LayerNorm
  pooled = [out_CLS, mean(out_1..n)]
  value  = MLP([pooled, normalised summary features])
  policy = per move: q = W_r row + Emb[source] + (Emb[t1]+Emb[t2])/2 + Dest[d]
           a = attention(q over the board tokens); logit = MLP([q, a, pooled])
"""
import argparse, json, math, os, sys, time
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

D, HEADS, LAYERS, FF, HID = 64, 4, 2, 128, 64


def chunk_dirs(spec):
    """A dataset is one folder, a folder of chunk folders, or a comma-separated list of either."""
    out = []
    for part in spec.split(","):
        if os.path.exists(os.path.join(part, "meta.json")):
            out.append(part)
        elif os.path.isdir(part):
            out += sorted(os.path.join(part, d) for d in os.listdir(part) if os.path.exists(os.path.join(part, d, "meta.json")))
    return out


def load(spec):
    """Load and merge chunks: vocabularies are merged by name, offsets shifted."""
    dirs = chunk_dirs(spec)
    if not dirs:
        raise SystemExit(f"no dataset chunks in {spec}")
    parts = [load_one(d) for d in dirs]
    # Chunks written before an entity feature was added have fewer columns:
    # line every chunk up on the newest list by name, missing columns at zero.
    feats = max((m["entityFeatures"] for m, _, _ in parts), key=len)
    for m, v, p in parts:
        if m["entityFeatures"] != feats:
            for d in (v, p):
                d["feats"] = widen_columns(d["feats"], m["entityFeatures"], feats)
    meta = dict(parts[-1][0]); meta["entityFeatures"] = feats; meta["nEntityFeatures"] = len(feats)
    vocab = list(meta["vocab"]); pos = {n: i for i, n in enumerate(vocab)}
    def remap(m, names):
        table = np.empty(len(m["vocab"]), np.int32)
        for i, n in enumerate(m["vocab"]):
            if n not in pos:
                pos[n] = len(vocab); vocab.append(n)
            table[i] = pos[n]
        return table[names] if len(names) else names
    V, P = [], []
    for m, v, p in parts:
        v = dict(v); p = dict(p)
        v["names"] = remap(m, v["names"]); p["names"] = remap(m, p["names"])
        p["tags"] = p["tags"].copy()
        p["tags"][:, :3] = remap(m, p["tags"][:, :3].reshape(-1)).reshape(-1, 3)
        V.append(v); P.append(p)
    def merge(sets, offs):
        out = {}
        for k in sets[0]:
            if k in offs:
                acc, base = [np.zeros(1, np.int32)], 0
                for s_ in sets:
                    acc.append(s_[k][1:] + base); base += int(s_[k][-1])
                out[k] = np.concatenate(acc)
            else:
                out[k] = np.concatenate([s_[k] for s_ in sets])
        return out
    v = merge(V, {"off"}); p = merge(P, {"off", "moff"})
    meta = dict(meta); meta["vocab"] = vocab
    return meta, v, p


def load_one(dirpath):
    meta = json.load(open(os.path.join(dirpath, "meta.json")))
    rd = lambda name, dt: np.fromfile(os.path.join(dirpath, name), dtype=dt)
    Fn, G, R = meta["nEntityFeatures"], len(meta["globalFeatures"]), meta["rowSize"]
    v = dict(names=rd("val_ent_names.i32", np.int32), feats=rd("val_ent_feats.f32", np.float32).reshape(-1, Fn),
             off=rd("val_ent_off.i32", np.int32), glob=rd("val_glob.f32", np.float32).reshape(-1, G), y=rd("val_y.f32", np.float32))
    p = dict(names=rd("pol_ent_names.i32", np.int32), feats=rd("pol_ent_feats.f32", np.float32).reshape(-1, Fn),
             off=rd("pol_ent_off.i32", np.int32), glob=rd("pol_glob.f32", np.float32).reshape(-1, G),
             moff=rd("pol_move_off.i32", np.int32), rows=rd("pol_rows.f32", np.float32).reshape(-1, R),
             tags=rd("pol_tags.i32", np.int32).reshape(-1, 4), target=rd("pol_target.f32", np.float32), weight=rd("pol_weight.f32", np.float32))
    return meta, v, p


class Encoder(nn.Module):
    def __init__(self, vocab, nfeat):
        super().__init__()
        self.emb = nn.Embedding(vocab, D)
        self.feat = nn.Linear(nfeat, D)
        self.cls = nn.Parameter(torch.zeros(D))
        self.blocks = nn.ModuleList()
        for _ in range(LAYERS):
            self.blocks.append(nn.ModuleDict(dict(
                ln1=nn.LayerNorm(D), q=nn.Linear(D, D), k=nn.Linear(D, D), v=nn.Linear(D, D), o=nn.Linear(D, D),
                ln2=nn.LayerNorm(D), f1=nn.Linear(D, FF), f2=nn.Linear(FF, D))))
        self.lnf = nn.LayerNorm(D)
        nn.init.normal_(self.emb.weight, std=0.02)

    def forward(self, names, feats, mask):
        # names (B,N) int, feats (B,N,F), mask (B,N) bool true = real token
        B, N = names.shape
        x = self.emb(names) + self.feat(feats)
        x = torch.cat([self.cls.expand(B, 1, D), x], 1)
        m = torch.cat([torch.ones(B, 1, dtype=torch.bool, device=mask.device), mask], 1)
        bias = torch.zeros(B, 1, 1, N + 1, device=x.device).masked_fill(~m[:, None, None, :], -1e9)
        dh = D // HEADS
        for b in self.blocks:
            h = b["ln1"](x)
            q = b["q"](h).view(B, -1, HEADS, dh).transpose(1, 2)
            k = b["k"](h).view(B, -1, HEADS, dh).transpose(1, 2)
            v = b["v"](h).view(B, -1, HEADS, dh).transpose(1, 2)
            att = torch.softmax(q @ k.transpose(-1, -2) / math.sqrt(dh) + bias, -1)
            x = x + b["o"]((att @ v).transpose(1, 2).reshape(B, -1, D))
            x = x + b["f2"](F.relu(b["f1"](b["ln2"](x))))
        out = self.lnf(x)
        tok = out[:, 1:]
        cnt = mask.sum(1, keepdim=True).clamp(min=1).float()
        mean = (tok * mask[..., None]).sum(1) / cnt
        return out, torch.cat([out[:, 0], mean], 1)


class ValueNet(nn.Module):
    def __init__(self, vocab, nfeat, nglob):
        super().__init__()
        self.enc = Encoder(vocab, nfeat)
        self.h1 = nn.Linear(2 * D + nglob, HID)
        self.h2 = nn.Linear(HID, 1)
        self.register_buffer("gmean", torch.zeros(nglob))
        self.register_buffer("gstd", torch.ones(nglob))

    def forward(self, names, feats, mask, glob):
        _, pooled = self.enc(names, feats, mask)
        g = (glob - self.gmean) / self.gstd
        return self.h2(F.relu(self.h1(torch.cat([pooled, g], 1)))).squeeze(1)


class PolicyNet(nn.Module):
    def __init__(self, vocab, nfeat, nrow):
        super().__init__()
        self.enc = Encoder(vocab, nfeat)
        self.row = nn.Linear(nrow, D)
        self.dest = nn.Embedding(5, D)  # none, base, battlefield 1-3 (Baron Pit makes a third)
        self.ak = nn.Linear(D, D)
        self.h1 = nn.Linear(4 * D, HID)
        self.h2 = nn.Linear(HID, 1)
        self.register_buffer("rmean", torch.zeros(nrow))
        self.register_buffer("rstd", torch.ones(nrow))

    def forward(self, names, feats, mask, rows, tags, move_board):
        # rows (M,R), tags (M,4), move_board (M,) index of the board each move belongs to
        out, pooled = self.enc(names, feats, mask)
        E = self.enc.emb
        q = self.row((rows - self.rmean) / self.rstd) + E(tags[:, 0]) + 0.5 * (E(tags[:, 1]) + E(tags[:, 2])) + self.dest(tags[:, 3])
        tok = out[move_board, 1:]                     # (M,N,D)
        keys = self.ak(tok)
        s = (keys @ q[:, :, None]).squeeze(2) / math.sqrt(D)
        s = s.masked_fill(~mask[move_board], -1e9)
        a = (torch.softmax(s, 1)[:, :, None] * tok).sum(1)
        a = a * mask[move_board].any(1, keepdim=True)  # no board tokens: no attention read
        return self.h2(F.relu(self.h1(torch.cat([q, a, pooled[move_board]], 1)))).squeeze(1)


def pad_boards(names, feats, off, idx, dev):
    lens = off[idx + 1] - off[idx]
    N = max(1, int(lens.max()))
    B = len(idx)
    n = np.zeros((B, N), np.int64); f = np.zeros((B, N, feats.shape[1]), np.float32); m = np.zeros((B, N), bool)
    for j, i in enumerate(idx):
        a, b = off[i], off[i + 1]
        n[j, : b - a] = names[a:b]; f[j, : b - a] = feats[a:b]; m[j, : b - a] = True
    return torch.from_numpy(n).to(dev), torch.from_numpy(f).to(dev), torch.from_numpy(m).to(dev)


def widen_columns(x, old_names, new_names):
    """Columns of x reordered to new_names by name; names x lacks are zero."""
    pos = {n: i for i, n in enumerate(old_names)}
    missing = [n for n in old_names if n not in set(new_names)]
    if missing:
        raise SystemExit(f"entity features {missing} are gone from the newer data; can't line the chunks up")
    out = np.zeros((x.shape[0], len(new_names)), x.dtype)
    for j, n in enumerate(new_names):
        if n in pos:
            out[:, j] = x[:, pos[n]]
    return out


def widen_embedding(sd_key, sd, old_vocab, new_vocab):
    w = sd[sd_key]
    out = torch.zeros(len(new_vocab), w.shape[1])
    torch.nn.init.normal_(out, std=0.02)
    pos = {n: i for i, n in enumerate(old_vocab)}
    for i, n in enumerate(new_vocab):
        if n in pos:
            out[i] = w[pos[n]]
    sd[sd_key] = out


def export(model, kind, vocab, path, meta_extra):
    sd = {k: v.detach().cpu().numpy().astype(np.float64).round(7).tolist() for k, v in model.state_dict().items()}
    json.dump(dict(kind=kind, arch=dict(D=D, heads=HEADS, layers=LAYERS, ff=FF, hid=HID), vocab=vocab, **meta_extra, weights=sd), open(path, "w"))


def load_init(model, path, vocab, entity_features):
    j = json.load(open(path))
    sd = {k: torch.tensor(v, dtype=torch.float32) for k, v in j["weights"].items()}
    if j["vocab"] != vocab:
        widen_embedding("enc.emb.weight", sd, j["vocab"], vocab)
    # A network from before a feature was added: its known inputs keep their
    # weights, the new ones start at zero, so it begins exactly where it was.
    old = j.get("entityFeatures", entity_features)
    if old != entity_features:
        w = sd["enc.feat.weight"].numpy()
        sd["enc.feat.weight"] = torch.from_numpy(widen_columns(w, old, entity_features))
    model.load_state_dict(sd)


def train(args):
    dev = "cuda" if torch.cuda.is_available() else "cpu"
    meta, v, p = load(args.data)
    vocab, Fn, G, R = meta["vocab"], meta["nEntityFeatures"], len(meta["globalFeatures"]), meta["rowSize"]
    os.makedirs(args.out, exist_ok=True)
    rng = np.random.default_rng(args.seed)
    torch.manual_seed(args.seed)
    extra = dict(entityFeatures=meta["entityFeatures"], globalFeatures=meta["globalFeatures"], rowNames=meta["rowNames"])
    report = {}

    # ---- value ----
    nv = len(v["y"])
    if nv > 0 and not args.policy_only:
        net = ValueNet(len(vocab), Fn, G).to(dev)
        init = os.path.join(args.init, "value.json") if args.init else None
        if init and os.path.exists(init):
            load_init(net, init, vocab, meta["entityFeatures"])
        else:
            net.gmean.copy_(torch.from_numpy(v["glob"].mean(0))); net.gstd.copy_(torch.from_numpy(v["glob"].std(0).clip(1e-3)))
        order = rng.permutation(nv); cut = int(nv * 0.9); tr, ho = order[:cut], order[cut:]
        opt = torch.optim.AdamW(net.parameters(), lr=args.lr, weight_decay=1e-4)
        t0 = time.time()
        for ep in range(args.epochs):
            net.train(); rng.shuffle(tr); tot = 0.0
            for s in range(0, len(tr), args.batch):
                idx = tr[s:s + args.batch]
                n, f, m = pad_boards(v["names"], v["feats"], v["off"], idx, dev)
                g = torch.from_numpy(v["glob"][idx]).to(dev); y = torch.from_numpy(v["y"][idx]).to(dev)
                loss = F.binary_cross_entropy_with_logits(net(n, f, m, g), y)
                opt.zero_grad(); loss.backward(); nn.utils.clip_grad_norm_(net.parameters(), 1.0); opt.step(); tot += loss.item() * len(idx)
            print(f"  value epoch {ep + 1}/{args.epochs}: train loss {tot / max(1, len(tr)):.4f}", flush=True)
        net.eval(); ll = 0.0; acc = 0
        with torch.no_grad():
            for s in range(0, len(ho), args.batch):
                idx = ho[s:s + args.batch]
                n, f, m = pad_boards(v["names"], v["feats"], v["off"], idx, dev)
                g = torch.from_numpy(v["glob"][idx]).to(dev); y = torch.from_numpy(v["y"][idx]).to(dev)
                z = net(n, f, m, g); ll += F.binary_cross_entropy_with_logits(z, y, reduction="sum").item()
                acc += ((torch.sigmoid(z) >= 0.5) == (y >= 0.5)).sum().item()
        report["value"] = dict(logLoss=ll / max(1, len(ho)), accuracy=acc / max(1, len(ho)), seconds=round(time.time() - t0, 1))
        export(net.cpu(), "entity-value", vocab, os.path.join(args.out, "value.json"), extra)

    # ---- policy ----
    npol = len(p["moff"]) - 1
    if npol > 0 and not args.value_only:
        net = PolicyNet(len(vocab), Fn, R).to(dev)
        init = os.path.join(args.init, "policy.json") if args.init else None
        if init and os.path.exists(init):
            load_init(net, init, vocab, meta["entityFeatures"])
        else:
            net.rmean.copy_(torch.from_numpy(p["rows"].mean(0))); net.rstd.copy_(torch.from_numpy(p["rows"].std(0).clip(1e-3)))
        order = rng.permutation(npol); cut = int(npol * 0.9); tr, ho = order[:cut], order[cut:]
        opt = torch.optim.AdamW(net.parameters(), lr=args.lr, weight_decay=1e-4)

        def batch_loss(idx):
            n, f, m = pad_boards(p["names"], p["feats"], p["off"], idx, dev)
            mo = [np.arange(p["moff"][i], p["moff"][i + 1]) for i in idx]
            board = np.concatenate([np.full(len(a), j) for j, a in enumerate(mo)])
            allm = np.concatenate(mo)
            rows = torch.from_numpy(p["rows"][allm]).to(dev); tags = torch.from_numpy(p["tags"][allm].astype(np.int64)).to(dev)
            logits = net(n, f, m, rows, tags, torch.from_numpy(board).to(dev))
            tgt = torch.from_numpy(p["target"][allm]).to(dev)
            b = torch.from_numpy(board).to(dev)
            mx = torch.full((len(idx),), -1e9, device=dev).scatter_reduce(0, b, logits, "amax")
            ex = torch.exp(logits - mx[b])
            lse = torch.log(torch.zeros(len(idx), device=dev).scatter_add(0, b, ex)) + mx
            ce = -(tgt * (logits - lse[b]))
            per = torch.zeros(len(idx), device=dev).scatter_add(0, b, ce)
            w = torch.from_numpy(p["weight"][idx]).to(dev)
            # agreement: argmax logit vs argmax target per decision
            agree = 0
            with torch.no_grad():
                for j in range(len(idx)):
                    sel = b == j
                    agree += int(torch.argmax(logits[sel]) == torch.argmax(tgt[sel]))
            return (per * w).sum() / w.sum(), agree

        t0 = time.time()
        for ep in range(args.epochs):
            net.train(); rng.shuffle(tr); tot = 0.0
            for s in range(0, len(tr), args.batch):
                idx = tr[s:s + args.batch]
                loss, _ = batch_loss(idx)
                opt.zero_grad(); loss.backward(); nn.utils.clip_grad_norm_(net.parameters(), 1.0); opt.step(); tot += loss.item() * len(idx)
            print(f"  policy epoch {ep + 1}/{args.epochs}: train cross-entropy {tot / max(1, len(tr)):.4f}", flush=True)
        net.eval(); ce = 0.0; agree = 0
        with torch.no_grad():
            for s in range(0, len(ho), args.batch):
                idx = ho[s:s + args.batch]
                l, a = batch_loss(idx); ce += l.item() * len(idx); agree += a
        report["policy"] = dict(crossEntropy=ce / max(1, len(ho)), agreement=agree / max(1, len(ho)), seconds=round(time.time() - t0, 1))
        export(net.cpu(), "entity-policy", vocab, os.path.join(args.out, "policy.json"), extra)

    json.dump(report, open(os.path.join(args.out, "train-report.json"), "w"))
    print("REPORT " + json.dumps(report), flush=True)


def reference(args):
    """Outputs of saved networks on the first examples of a dataset, for the JS parity test."""
    meta, v, p = load(args.data)
    out = {}
    vj = os.path.join(args.out, "value.json")
    if os.path.exists(vj):
        net = ValueNet(len(meta["vocab"]), meta["nEntityFeatures"], len(meta["globalFeatures"]))
        load_init(net, vj, meta["vocab"], meta["entityFeatures"]); net.eval()
        idx = np.arange(min(8, len(v["y"])))
        n, f, m = pad_boards(v["names"], v["feats"], v["off"], idx, "cpu")
        with torch.no_grad():
            out["value"] = torch.sigmoid(net(n, f, m, torch.from_numpy(v["glob"][idx]))).tolist()
    pj = os.path.join(args.out, "policy.json")
    if os.path.exists(pj):
        net = PolicyNet(len(meta["vocab"]), meta["nEntityFeatures"], meta["rowSize"])
        load_init(net, pj, meta["vocab"], meta["entityFeatures"]); net.eval()
        res = []
        for i in range(min(4, len(p["moff"]) - 1)):
            n, f, m = pad_boards(p["names"], p["feats"], p["off"], np.array([i]), "cpu")
            a, b = p["moff"][i], p["moff"][i + 1]
            with torch.no_grad():
                res.append(net(n, f, m, torch.from_numpy(p["rows"][a:b]), torch.from_numpy(p["tags"][a:b].astype(np.int64)), torch.zeros(b - a, dtype=torch.long)).tolist())
        out["policy"] = res
    print(json.dumps(out))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--init", default=None)
    ap.add_argument("--epochs", type=int, default=6)
    ap.add_argument("--batch", type=int, default=64)
    ap.add_argument("--lr", type=float, default=1e-3)
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--value-only", action="store_true")
    ap.add_argument("--policy-only", action="store_true")
    ap.add_argument("--reference", action="store_true")
    a = ap.parse_args()
    reference(a) if a.reference else train(a)
