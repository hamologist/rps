# rps

Rock Paper Scissors for two friends in real time. Players pick a username, share a link and play, with no accounts or sign-up. It runs on [Cloudflare Workers](https://developers.cloudflare.com/workers/).

The app is written in [Svelte](https://svelte.dev/), and one Worker serves both it and the API. The [API guide](docs/API.md) describes how they talk to each other, and starts with a complete working client.

## Development

You need [Node.js](https://nodejs.org/) 22.19 or later, but no Cloudflare account.

```sh
npm install
npm run dev         # run on port 8080, with a local database
npm test
npm run typecheck
```

Open http://localhost:8080 and start a game, then open the invite link in another tab. Each tab is its own player.

All settings are in `cloudflare.config.ts`.

## Deployment

Every merge to `main` is deployed by [GitHub Actions](.github/workflows/build.yml) once its tests pass: first the changes to the database, then the Worker. If a deploy fails, the previous version stays up, and the run can be started again from the Actions tab.

It needs two repository secrets:

| Secret | Value |
|---|---|
| `CLOUDFLARE_API_TOKEN` | An [account API token](https://developers.cloudflare.com/fundamentals/api/get-started/account-owned-tokens/) that can edit Workers Scripts, Workers Routes and D1 |
| `CLOUDFLARE_ACCOUNT_ID` | The ID of the Cloudflare account |

To deploy from your own computer instead:

```sh
npx cf auth login   # once
npm run deploy      # update the database, then the Worker
```

The game is at https://rps.hamologist.com. The deploy can't take over an address that already has a DNS record, so delete that record first. To use another address, change `domains` in `cloudflare.config.ts`.

The Worker and its database are still called `rps-backend` on Cloudflare, from before this repository had an app. Renaming the Worker would create a second one next to it.

To deploy to an account of your own, create a database with `npx cf d1 create --name rps` and put its ID in `cloudflare.config.ts` and `package.json`.

`GET /api/healthz` returns `200` when the server and its database are working. Logs are in the Cloudflare dashboard, under the Worker's Observability tab.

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
| `app/App.svelte`, `app/components/` | The screens |
| `app/game.svelte.ts` | Which screen to show, the countdown before a result, and everything a player can do |
| `app/client.ts` | HTTP, the WebSocket and reconnecting |
| `app/storage.ts` | What the browser remembers: the player, the game and an opened invite |
| `app/wording.ts` | Names and sentences, including what screen readers hear |
| `app/hands.ts`, `app/hands/` | The art |
| `server/index.ts` | HTTP endpoints, and passing WebSockets to their game |
| `server/game.ts` | The Durable Object: connections, actions, events and expiry |
| `server/rules.ts` | The rules of the game, which know nothing about Cloudflare |
| `server/players.ts` | Players in D1 |
| `server/secrets.ts` | Creating and hashing secrets |
| `migrations/` | Changes to the D1 database, in order |

The app shares most of its code with [tic-tac-toe](https://github.com/hamologist/tic-tac-toe), which started as a copy of this server.

### Using this for another game

Copy the project, replace `rules.ts`, and change the actions and snapshot in `game.ts` to match. The rest of `game.ts` stays the same for anything where a few people share something live: authenticating, seats, reconnecting, sleeping and expiry. In the app, `client.ts` and `storage.ts` stay nearly the same. Three rules keep the server working:

- Save the state before you reply, and don't `await` between loading and saving it. Then two actions can never overlap.
- Don't use `setInterval` or long timers, which stop the object from sleeping. Use its alarm.
- Before a game deletes itself, copy anything worth keeping, such as results, to D1. Objects can't be searched.
