# API guide

How to build a client for the RPS backend. To run or configure a server, see the [README](../README.md).

- [Quick start](#quick-start)
- [Concepts](#concepts)
- [HTTP API](#http-api)
- [WebSocket protocol](#websocket-protocol)
- [Actions](#actions)
- [Events](#events)
- [Game snapshot](#game-snapshot)
- [Game lifecycle](#game-lifecycle)
- [WebSocket errors](#websocket-errors)
- [Disconnects and close codes](#disconnects-and-close-codes)
- [Expiry](#expiry)
- [Limits](#limits)

## Quick start

You create players and games over HTTP, then play over a WebSocket. This script does all of it, playing one round as both players. Start a server on port 8080, save the script as `play.mjs`, and run `node play.mjs` (Node.js 22 or newer, no packages needed).

```js
const HTTP = "http://localhost:8080";
const WS = "ws://localhost:8080/ws";

async function post(path, body) {
  const res = await fetch(HTTP + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error.code);
  return data;
}

// Opens a WebSocket and returns a function that sends an action and resolves
// with the payload of its reply. Events go to onEvent.
async function open(onEvent) {
  const ws = new WebSocket(WS);
  const pending = new Map();
  let nextId = 1;

  ws.onmessage = ({ data }) => {
    const { type, request_id, payload } = JSON.parse(data);
    const request = pending.get(request_id);
    if (!request) return onEvent(type, payload);
    pending.delete(request_id);
    if (type === "error") request.reject(new Error(payload.code));
    else request.resolve(payload);
  };
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });

  const send = (action, payload) =>
    new Promise((resolve, reject) => {
      const request_id = String(nextId++);
      pending.set(request_id, { resolve, reject });
      ws.send(JSON.stringify({ action, request_id, payload }));
    });
  send.close = () => ws.close();
  return send;
}

// 1. Create two players, and a game hosted by Alice.
const alice = await post("/players", { username: "alice" });
const bob = await post("/players", { username: "bob" });
const game = await post("/games", { player_id: alice.id, player_secret: alice.secret });

// 2. Each player opens a WebSocket, authenticates and connects to the game.
async function join(player, onEvent) {
  const send = await open(onEvent);
  await send("player::authenticate", { player_id: player.id, player_secret: player.secret });
  await send("game::connect", { game_id: game.id, game_secret: game.secret });
  return send;
}

let roundOver;
const finished = new Promise((resolve) => (roundOver = resolve));
const aliceSend = await join(alice, (type, payload) => {
  console.log("alice received", type);
  if (type === "game::state" && payload.status === "COMPLETE") roundOver(payload);
});
const bobSend = await join(bob, () => {});

// 3. Both move. The second move ends the round.
await aliceSend("game::move", { move: "ROCK" });
await bobSend("game::move", { move: "SCISSORS" });

const { game_state, host, guest } = await finished;
console.log(`${host.display_name} ${host.move} vs ${guest.display_name} ${guest.move}: ${game_state}`);
aliceSend.close();
bobSend.close();
```

It prints something like this (the numbers after the names are random):

```
alice received game::opponent_connected
alice received game::state
alice received game::state
alice received game::state
alice#0007 ROCK vs bob#4120 SCISSORS: HOST_WON
```

## Concepts

**Player.** An anonymous, temporary identity. Usernames aren't unique, so each player also gets a number, as in `alice#0007`.

**Game.** A series of rounds between the **host**, who created it, and the **guest**, the first other player to connect. Scores carry over from round to round. These two roles are called **seats**, `HOST` and `GUEST`, and a player keeps their seat for the life of the game.

**Credentials.** Players and games each have an `id` and a `secret`. The server returns a secret once, when the player or game is created, and it can't be recovered, so store it. To invite an opponent, send them the game's `id` and `secret`, for example in a link. Anyone who has both can take the guest seat while it's empty.

**Connection.** A player has at most one live WebSocket, and a WebSocket is attached to at most one game. Games are stored on the server, so losing a connection never changes or forfeits a game.

## HTTP API

Request and response bodies are JSON. Errors have this shape:

```json
{ "error": { "code": "invalid_username", "message": "username must be 1-32 characters of ..." } }
```

Check `code` in your client; `message` is for people and may change. Any endpoint that takes a body can also return:

| Status | Code | Cause |
|---|---|---|
| 400 | `bad_request` | The body isn't valid JSON, has a field of the wrong type, or is over 4096 bytes |
| 500 | `internal` | Server error |

An unknown path (`404`) or wrong method (`405`) returns plain text, not JSON.

### `POST /players`

Creates a player.

```json
{ "username": "alice" }
```

`username` must be 1–32 characters from `A-Z a-z 0-9 _ . -`. Spaces around it are removed.

Returns `201`:

```json
{
  "id": "6f1c2a52-6d0e-4c55-9a43-0c7f5f1f3b7e",
  "discriminator": 7,
  "display_name": "alice#0007",
  "secret": "56KjtJczASBLpoSsRj7Ix38833gScLVH01jwjIBb68g"
}
```

`discriminator` is a random number from 0 to 9999, unique among players with the same username.

| Status | Code | Cause |
|---|---|---|
| 400 | `invalid_username` | The username is missing or breaks the rules above |
| 409 | `username_exhausted` | All 10,000 discriminators for this username are in use |

### `POST /players/verify`

Checks saved player credentials, for example when your app starts. A successful check counts as [activity](#expiry), so it also keeps the player from expiring.

```json
{ "player_id": "6f1c2a52-…", "player_secret": "56KjtJcz…" }
```

Returns `200` with the player's `id`, `discriminator` and `display_name`.

| Status | Code | Cause |
|---|---|---|
| 401 | `invalid_credentials` | The secret is wrong, or the player doesn't exist or has expired. Create a new player |

### `POST /games`

Creates a game with the caller as host. The request body and the `401` error are the same as for `POST /players/verify`.

Returns `201`:

```json
{ "id": "a03e9d1b-…", "secret": "Xh2PqLr0…" }
```

This doesn't attach the host to the game. They still need to send [`game::connect`](#gameconnect), like the guest.

### `POST /games/verify`

Checks a game's credentials without needing a player. For example, when someone opens an invite link, you can show who invited them, or that the link no longer works, before they pick a username.

```json
{ "game_id": "a03e9d1b-…", "game_secret": "Xh2PqLr0…" }
```

Returns `200`:

```json
{
  "id": "a03e9d1b-…",
  "status": "WAITING_FOR_GUEST_TO_JOIN",
  "host_display_name": "alice#0007"
}
```

| Field | Notes |
|---|---|
| `status` | Where the game is in its [lifecycle](#game-lifecycle). A new player can join only when this is `WAITING_FOR_GUEST_TO_JOIN` |
| `host_display_name` | `null` if the host's player has expired |

A full or closed game still returns `200`, because its credentials are valid. This doesn't reserve the guest seat, so [`game::connect`](#gameconnect) can still fail if someone else joins first. It also doesn't count as [activity](#expiry).

| Status | Code | Cause |
|---|---|---|
| 401 | `invalid_game_credentials` | The secret is wrong, or the game doesn't exist or has expired |

### `GET /healthz`

Returns `200` with `{ "status": "ok" }`, or `503` with code `unavailable` if the server can't reach its database.

### Browser clients

A page served from a different origin than the API can only use it if the server's `RPS_ALLOWED_ORIGINS` setting includes that origin. Otherwise the browser blocks HTTP responses, and the WebSocket handshake fails with `403`. Clients that send no `Origin` header, such as most non-browser clients, aren't restricted.

## WebSocket protocol

Connect to `/ws`, then send [`player::authenticate`](#playerauthenticate). If you haven't authenticated within 10 seconds, the server closes the connection.

You send **actions**, one JSON object per text frame:

```json
{ "action": "game::move", "request_id": "3", "payload": { "move": "ROCK" } }
```

| Field | Notes |
|---|---|
| `action` | Required. One of the [actions](#actions) below |
| `request_id` | Optional string of your choice, copied into the reply |
| `payload` | An object. Leave it out for actions that don't take one |

The server sends **replies** to your actions and **events** about things that happen, both in this form:

```json
{ "type": "game::move::ok", "request_id": "3", "payload": {} }
```

- Every action gets exactly one reply: `<action>::ok`, or [`error`](#websocket-errors). A failed action changes nothing.
- Actions are processed in order, and a reply always arrives before any events its action causes for you.
- Events never have a `request_id`. Give every action one, and you can tell the two apart.
- `payload` is always present, and is `{}` when there's nothing to say.

The server pings every 30 seconds and drops connections that don't answer. Most WebSocket libraries answer for you as long as you keep reading.

## Actions

| Action | Does | Needs |
|---|---|---|
| [`player::authenticate`](#playerauthenticate) | Ties the connection to a player | |
| [`game::connect`](#gameconnect) | Joins or returns to a game | Authentication |
| [`game::move`](#gamemove) | Locks in a move | An attached game |
| [`game::rematch`](#gamerematch) | Asks for another round, or accepts one | An attached game |
| [`game::rematch_decline`](#gamerematch_decline) | Turns down a rematch | An attached game |
| [`game::leave`](#gameleave) | Ends the game for both players | An attached game |

The errors listed under each action are in addition to the [general ones](#websocket-errors). Unless noted, the `::ok` payload is `{}`.

### `player::authenticate`

```json
{ "player_id": "6f1c2a52-…", "player_secret": "56KjtJcz…" }
```

The reply payload has the player's `player_id` and `display_name`.

If the player already has another connection, that one receives `connection::replaced` and is closed with code `4000`. Authenticating doesn't return you to a game you were in; send `game::connect` for that.

**Errors:** `invalid_credentials`, `already_authenticated`

### `game::connect`

```json
{ "game_id": "a03e9d1b-…", "game_secret": "Xh2PqLr0…" }
```

The reply payload is a [game snapshot](#game-snapshot).

- If you're already the host or guest, you return to your seat. This is how you resume after a disconnect.
- If you're new and the guest seat is empty, you become the guest and the game becomes `ACTIVE`.
- If you were attached to a different game, you're detached from it. That game stays open, and you can return to it later.

Connecting to the game you're already attached to just returns a fresh snapshot.

**Errors:** `invalid_game_credentials`, `game_full`, `game_closed`

### `game::move`

```json
{ "move": "ROCK" }
```

`move` is `ROCK`, `PAPER` or `SCISSORS`, in capitals. You can't change it once it's accepted. When both players have moved, the round ends and the game becomes `COMPLETE`.

**Errors:** `invalid_move`, `already_locked_in`, `invalid_state` (the game isn't `ACTIVE`)

### `game::rematch`

No payload. When the game is `COMPLETE`, this asks your opponent for another round. If they've already asked you, it accepts, and a new round starts with the scores kept.

You can ask while your opponent is disconnected. They'll see the request in the snapshot's `status` when they return.

**Errors:** `rematch_already_issued`, `invalid_state` (the round isn't over)

### `game::rematch_decline`

No payload. Turns down your opponent's request. The game goes back to `COMPLETE`, and either player can ask again.

**Errors:** `invalid_state` (your opponent hasn't asked for a rematch)

### `game::leave`

No payload. Closes the game permanently for both players. Your connection stays open, so you can connect to another game.

To step away without ending the game, close the WebSocket instead.

## Events

| Event | Payload | Sent when |
|---|---|---|
| `game::state` | [Snapshot](#game-snapshot) | The game changed, or your opponent connected |
| `game::opponent_connected` | `{ "seat": "GUEST" }` | Your opponent connected to the game |
| `game::opponent_disconnected` | `{ "seat": "GUEST" }` | Your opponent's connection was lost, or they switched to another game |
| `game::rematch_requested` | `{ "by": "GUEST" }` | Your opponent asked for a rematch |
| `game::rematch_declined` | `{ "by": "GUEST" }` | Your opponent declined your rematch |
| `game::closed` | `{ "reason": "left", "by": "GUEST" }` | Your opponent left (`left`) or their player expired (`player_expired`). You're no longer attached to the game |
| `connection::replaced` | `{}` | Your player authenticated on another connection. This one is about to close |

`seat` and `by` are always your opponent's seat.

Every event about a game is followed by a `game::state`, **except** `game::opponent_disconnected`. So you can draw your whole interface from the latest snapshot and use the other events for notifications, as long as you mark your opponent as offline yourself when they disconnect.

## Game snapshot

A snapshot is the full state of a game as one player sees it. This is Alice's view when Bob has moved and she hasn't:

```json
{
  "game_id": "a03e9d1b-…",
  "status": "ACTIVE",
  "game_state": "WAITING_FOR_MOVES",
  "you": "HOST",
  "host": {
    "player_id": "6f1c2a52-…",
    "display_name": "alice#0007",
    "connected": true,
    "locked_in": false,
    "move": null,
    "wins": 2
  },
  "guest": {
    "player_id": "9b2d4c10-…",
    "display_name": "bob#4120",
    "connected": true,
    "locked_in": true,
    "move": null,
    "wins": 1
  },
  "draws": 0
}
```

| Field | Notes |
|---|---|
| `status` | Where the game is in its [lifecycle](#game-lifecycle) |
| `game_state` | Result of the current round: `WAITING_FOR_MOVES`, `HOST_WON`, `GUEST_WON` or `DRAW` |
| `you` | Your seat |
| `guest` | `null` until a guest joins |
| `connected` | Whether that player was connected to this game when the snapshot was made |
| `locked_in` | Whether that player has moved this round |
| `move` | That player's move, or `null` if they haven't moved or it's hidden from you |
| `wins`, `draws` | Totals for the whole game |

Your opponent's `move` is hidden while the game is `ACTIVE`, so use `locked_in` to show that they're ready. Moves stay visible after a round until the next one starts.

## Game lifecycle

```
          ┌───────────────────────────┐
          │ WAITING_FOR_GUEST_TO_JOIN │
          └─────────────┬─────────────┘
                        │ a guest connects
                        ▼
                   ┌──────────┐
      ┌──────────► │  ACTIVE  │
      │            └────┬─────┘
      │                 │ both players have moved
      │                 ▼
      │            ┌──────────┐
      │            │ COMPLETE │ ◄──────────┐
      │            └────┬─────┘            │
      │                 │ rematch asked    │
      │                 ▼                  │
      │      ┌──────────────────────┐      │
      └──────┤ HOST_ISSUED_REMATCH  ├──────┘
    accepted │ GUEST_ISSUED_REMATCH │ declined
             └──────────────────────┘
```

A game in any of these states becomes `CLOSED` when a player leaves or [expires](#expiry). A closed game can't be reopened or connected to.

## WebSocket errors

```json
{ "type": "error", "request_id": "3", "payload": { "code": "already_locked_in", "message": "..." } }
```

As with HTTP, check `code`, not `message`. An error never closes the connection.

These can be returned for any action:

| Code | Cause |
|---|---|
| `bad_request` | The message isn't a text frame holding a valid JSON object with an `action`, or a payload has the wrong type. There may be no `request_id` in the reply |
| `unknown_action` | There's no such action |
| `not_authenticated` | You need to send `player::authenticate` first |
| `not_in_game` | The action needs an attached game. Your game may have just been closed |
| `internal` | Server error |

These are specific to certain actions:

| Code | Cause |
|---|---|
| `invalid_credentials` | The player secret is wrong, or the player doesn't exist or has expired |
| `already_authenticated` | This connection already has a player. Open another to switch players |
| `invalid_game_credentials` | The game secret is wrong, or the game doesn't exist or has expired |
| `game_full` | Two other players hold the seats |
| `game_closed` | The game has ended |
| `invalid_move` | `move` is missing or isn't one of the three allowed values |
| `already_locked_in` | You've already moved this round |
| `rematch_already_issued` | You've already asked, and your opponent hasn't answered |
| `invalid_state` | The game's current `status` doesn't allow this action |

## Disconnects and close codes

To resume after losing a connection, open a new one, send `player::authenticate`, then `game::connect` with the same game credentials. The snapshot in the reply includes anything you missed.

| Code | Meaning | What to do |
|---|---|---|
| `1000` | Normal close, including a server shutdown | Reconnect, waiting longer after each failed attempt |
| `1006` | Connection lost. Your WebSocket library reports this itself; the server doesn't send it | Same as `1000` |
| `1009` | You sent a message over 4096 bytes | Fix the client |
| `4000` | The player connected somewhere else | Don't reconnect automatically, or the two connections will keep replacing each other |
| `4001` | You didn't authenticate in time | Reconnect and authenticate straight away |
| `4002` | The player expired | Create a new player |
| `4003` | The game you were attached to expired | Reconnect, then create or join another game |
| `4004` | You read messages too slowly, and more than 32 were waiting | Reconnect, and keep reading from the socket |

## Expiry

Players and games are deleted after 24 hours without activity. For a player, activity means a successful `POST /players/verify`, `POST /games` or any WebSocket action. For a game, it means any successful `game::` action by either player. `POST /games/verify` doesn't count as activity for the game or its host. **An open connection doesn't count as activity**, so an idle player can expire while connected.

- **When a player expires**, their open games are closed and their connection ends with code `4002`. Opponents who are connected receive `game::closed` with reason `player_expired`.
- **When a game expires**, connections attached to it end with code `4003`, without a `game::closed` event.

## Limits

| Limit | Default | Server setting |
|---|---|---|
| HTTP body or WebSocket message you send | 4096 bytes | Fixed |
| Time to authenticate a new WebSocket | 10 seconds | `RPS_AUTH_TIMEOUT` |
| Time between pings, and to answer one | 30 seconds | `RPS_PING_INTERVAL` |
| Player inactivity | 24 hours | `RPS_PLAYER_TTL` |
| Game inactivity | 24 hours | `RPS_GAME_TTL` |

Settings can differ between servers, so ask whoever runs yours. The server has no rate limits, and the API isn't versioned.
