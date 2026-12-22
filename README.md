# rps-backend

A Rock-Paper-Scissors game server that runs on [Cloudflare Workers](https://developers.cloudflare.com/workers/). Players pick a username, share a game with a friend, and play over a WebSocket, with no accounts or sign-up.

**Building a client?** See the [API guide](docs/API.md), which starts with a complete working example.

## Development

You need [Node.js](https://nodejs.org/) 22.19 or later, but no Cloudflare account.

```sh
npm install
npm run dev         # run on port 8080, with a local database
npm test
npm run typecheck
```

Create a player to check that it works:

```sh
curl -X POST localhost:8080/players -d '{"username":"alice"}'
```

## Deployment

```sh
npx cf auth login   # once
npm run deploy      # update the database, then the Worker
```

This puts the server at `https://rps-backend.<your-subdomain>.workers.dev`. To deploy to an account of your own, create a database with `npx cf d1 create --name rps-backend` and put its ID in `cloudflare.config.ts` and `package.json`.

All settings are in `cloudflare.config.ts`. A website can use the server from a browser only if it is listed in `ALLOWED_ORIGINS`.

`GET /healthz` returns `200` when the server and its database are working. Logs are in the Cloudflare dashboard, under the Worker's Observability tab.

## How it works

```
             ┌────────┐  players   ┌────┐
 browser ──► │ Worker │ ─────────► │ D1 │
             └───┬────┘            └────┘
                 │ /ws/{game_id}      ▲ checks the player
                 ▼                    │
          ┌─────────────┐             │
          │ RpsGame     │ ────────────┘
          │ (one each)  │
          └─────────────┘
```

- **Every game is its own [Durable Object](https://developers.cloudflare.com/durable-objects/)**, a small server with its own storage. It holds the game's state and both players' WebSockets, so games can't affect each other.
- **Players are in [D1](https://developers.cloudflare.com/d1/)**, a shared SQL database, because they exist before they join a game and can play in several. A game keeps a copy of its players' names.
- **Games sleep.** Between messages the object is removed from memory, with its WebSockets still open, and costs nothing. Anything it needs later must be in its storage or in a WebSocket's attachment.
- **Games delete themselves.** Each one sets an alarm when it is created, and wipes its storage after 24 hours without a move. Expired players are deleted by an hourly job.

| Path | Contents |
|---|---|
| `src/index.ts` | HTTP endpoints, and passing WebSockets to their game |
| `src/game.ts` | The Durable Object: connections, actions, events and expiry |
| `src/rules.ts` | The rules of the game, which know nothing about Cloudflare |
| `src/players.ts` | Players in D1 |
| `src/secrets.ts` | Creating and hashing secrets |
| `migrations/` | Changes to the D1 database, in order |

### Using this for another game

Copy the project, replace `rules.ts`, and change the actions and snapshot in `game.ts` to match. The rest of `game.ts` stays the same for anything where a few people share something live: authenticating, seats, reconnecting, sleeping and expiry. Three rules keep it working:

- Save the state before you reply, and don't `await` between loading and saving it. Then two actions can never overlap.
- Don't use `setInterval` or long timers, which stop the object from sleeping. Use its alarm.
- Before a game deletes itself, copy anything worth keeping, such as results, to D1. Objects can't be searched.
