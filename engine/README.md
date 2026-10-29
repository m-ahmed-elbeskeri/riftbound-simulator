# Riftbound Engine

[![CI](https://github.com/nwc232/RiftboundPlayer/actions/workflows/ci.yml/badge.svg)](https://github.com/nwc232/RiftboundPlayer/actions/workflows/ci.yml)

A rules engine and browser client for the Riftbound trading card game. The engine follows the official Core Rules and works out which moves are legal, so the game only lets you make legal plays. It supports 2 to 4 players, on one screen or online.

**[Play it in your browser](https://nwc232.github.io/RiftboundPlayer/)** (players share one screen, nothing to install)

![Two players' boards facing each other across the battlefields during a game](docs/board.webp)

## Features

- Five playable 40-card decks, built from 94 real cards
- 1v1, three-player and four-player games
- Priority, the chain, showdowns, combat and triggered abilities
- Online multiplayer where the server only sends each player what they're allowed to see
- A game log that can be exported and replayed exactly, which makes bugs easy to reproduce

## Tech stack

TypeScript, React, Vite, Node.js, WebSockets, Vitest, Docker, GitHub Actions

## Running it locally

You'll need Node 22 or newer.

```bash
npm install
npm run ui       # play in the browser at localhost:5173
npm run server   # host an online game at localhost:8787
npm test
```

To play with someone remotely, run `npm run server` and expose it with a tunnel like `cloudflared tunnel --url http://localhost:8787`.

`npm run demo` starts a command-line version of the engine. [docs/engine-walkthrough.md](docs/engine-walkthrough.md) uses it to walk through specific rules.

## How it works

- The engine is a pure function, `applyAction(state, action)`, that returns the next game state. It doesn't use anything from Node, so the same code runs in the browser. That's why the demo above works without a server.
- The UI never decides what's legal. It asks the engine for the list of legal moves.
- Card abilities are stored as data instead of code. That keeps the game state serializable, so it can be sent over the network, saved or replayed.
- In online games, the server filters the game state for each player before sending it, so a client never receives the other player's hand.

## Testing

There are over 1,300 tests. `npm run soak` also plays 520 random games and checks that the game state is valid after every move. On every push, CI builds the Docker image and plays a game against it.

## Status

Still in active development. Next up is saving games to a database, then user accounts. Some rules aren't implemented yet, and the known gaps are listed in [reference/mechanic-survey.md](reference/mechanic-survey.md).

## Card data and license

Card data comes from the community [RiftboundCardDatabase](https://github.com/vikkumar2021/RiftboundCardDatabase) project, not Riot's API. Riftbound and its card names, text and images belong to Riot Games. This is an unofficial fan project and isn't endorsed by Riot. The code is MIT licensed, see [LICENSE](LICENSE).
