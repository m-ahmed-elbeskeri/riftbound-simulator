---
name: radiance-set-goal
description: Radiance (RAD) set fully implemented, all 167 cards; how the card data was sourced and its quirks
metadata:
  node_type: memory
  type: project
  originSessionId: dbcb91d3-5c06-4733-8f30-ce39d22bbc4c
  modified: 2026-10-14T19:59:34.097Z
---

User, 2026-10-13: "can you add the rest of the cards from radiance the new set". Done 2026-10-14: all 166 new cards (167 with card 44, added 2026-10-29) in eight `*-rad` groups, implemented and reviewed (status in `runs/card-todo/STATUS.md`). Follows [[all-colours-goal]].

**Card 44 (Hunting Blind)** only appeared in the sources after release; added 2026-10-29. The official gallery now lives at playriftbound.com/en-us/card-gallery/ (the old riftbound.leagueoflegends.com URL redirects there; fetch it with a browser user agent and follow redirects). Its __NEXT_DATA__ still holds the full list.

**Data facts worth not rediscovering:**
- The official gallery's `_next/data` endpoint times out; the card list is embedded in the gallery page's `__NEXT_DATA__`. Its Radiance type/domain/tag fields are wrong on about sixty cards; piltoverarchive's public list (`/api/external/v1/cards?sets=RAD`) is right on those. riftcodex has no Radiance.
- The gallery text can also be wrong (Runeblade Anvil showed a Chaos rune; the printed card has Fury). When the two sources disagree on text, the gallery record's own card image settles it.
- New Core Rules (2026-10-09) renumber part of section 4, so they live beside the old file as `engine/reference/riftbound-core-rules-2026-10-09.md`, cited "R830.1 (2026-10-09)". Extract rules PDFs with PyMuPDF by word position (pdftotext misaligns the number column).
- Builder: `runs/card-todo/radiance/build-radiance.mjs` (errata and gallery slips are in its ERRATA and TYPOS tables).

**After Radiance:** GitHub Actions training ([[github-actions-training-goal]]), then the Legend gate and tournament ([[legend-tournament-plan]]; gate round 3 not yet played, nine Radiance Legends not yet gated).
