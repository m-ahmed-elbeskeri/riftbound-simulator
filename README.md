# The first builder fit (2026-12-28)

`builder.pt`: the deck builder fitted on the deck finder's first two runs (`rift.builder_fit`, plan/STATUS.md, C11,
"First fit"), from the warm start. `builder-fit.json`: its numbers and samples. To use it, put both in
`runs/builder/finder/` and give `BUILDER=runs/builder/finder/builder.pt` to `python/rift/cloud/finder-job.sh`:

    git show origin/builder-fit-1:builder.pt > runs/builder/finder/builder.pt
