Frozen benchmark bot for the v2 plan (frozen 2026-10-29). Never overwrite these files.

What it is: the exit-v9 champion (models/exit9 best-*, promoted 2026-10-02, the same
files as models/current on 2026-10-29), played by Gumbel search with 96 simulations.
Tier ladder (2026-09-29, random = 1000): about 1610 Elo.

Agent spec:
  gumbel:ms=2200,sims=96@value=models/benchmark-v9/best-value.json;policy=models/benchmark-v9/best-policy.json
Network only (the bar the new network must clear on its own):
  policy@value=models/benchmark-v9/best-value.json;policy=models/benchmark-v9/best-policy.json

md5
  fb126b3d0e5579efccd2c0a2603dd98e  best-value.json
  95414b688a68b34931204bb4a633a6ca  best-policy.json
