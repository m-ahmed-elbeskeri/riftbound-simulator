# Vendored engine

- Source: https://github.com/nwc232/RiftboundPlayer
- Commit: a9acaff24a19dc26ea62ee3b0d9ab25117e8e918 (2026-09-16)
- License: MIT (see `LICENSE` in this folder)
- Excluded from the copy: `.git`, `node_modules`, `docs/board.webp`

## Local patches

1. `src/legal.ts`: `function candidates` → `export function candidates`.
   The simulator's move layer needs the raw candidate list so it can filter out
   impossible moves cheaply and plan rune payments before asking `applyAction`.
   Nothing about the function's behaviour changes.

## Updating

Copy a newer upstream over this folder, re-apply the patch above, then run
`npm run test:engine` and `npm test` from the repo root. If a deck or card id
changed upstream, logged games that use it will no longer replay.
