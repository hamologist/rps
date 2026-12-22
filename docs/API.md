# RPS Backend — API Integration Guide

This guide is for developers building a client or external service that talks to the RPS backend. It covers everything a consumer needs: the HTTP endpoints, the WebSocket protocol, every message shape, the game state machine, errors, and connection lifecycle.

To run or configure the server itself, see the [README](../README.md). If this guide and the server's behaviour disagree, the server is authoritative; please report the discrepancy.

---

## Contents

1. [Overview](#1-overview)
2. [Concepts](#2-concepts)
3. [Integration walkthrough](#3-integration-walkthrough)
4. [HTTP API](#4-http-api)
5. [WebSocket protocol](#5-websocket-protocol)
6. [Actions reference](#6-actions-reference)
7. [Events reference](#7-events-reference)
8. [Game snapshot](#8-game-snapshot)
9. [Game state machine](#9-game-state-machine)
10. [Errors](#10-errors)
11. [Connection lifecycle and close codes](#11-connection-lifecycle-and-close-codes)
12. [Expiry and activity](#12-expiry-and-activity)
13. [Limits and server settings](#13-limits-and-server-settings)
14. [Client implementation checklist](#14-client-implementation-checklist)

---

## 1. Overview

| Surface | Path | Purpose |
|---|---|---|
| HTTP | `POST /players` | Create an anonymous player and get its credentials |
| HTTP | `POST /players/verify` | Check that stored player credentials are still valid |
| HTTP | `POST /games` | Create a game (the caller becomes the **host**) |
| HTTP | `GET /healthz` | Liveness and database check |
| WebSocket | `GET /ws` | All gameplay: authenticate, join games, play, rematch, leave |

- **Base URL:** `http://<host>:<port>` (default port `8080`). WebSocket URL: `ws://<host>:<port>/ws`. If the deployment sits behind TLS, use `https://` and `wss://`.
- **Format:** all bodies and messages are UTF-8 JSON.
- **Identifiers:** player and game IDs are UUIDv4 strings.
- **Secrets:** opaque base64url strings (43 characters, no padding). They are returned **once**, at creation, and cannot be recovered. Store them for as long as you need the player or game.

## 2. Concepts

**Player.** An anonymous, temporary identity. Created over HTTP with a username, which gets a random 4-digit discriminator, e.g. `hamologist#0042`. A player is identified by `id` and proves ownership with `secret`.

**Game.** A *series of rounds* between two players, the **host** (the creator) and the **guest** (the first other player to connect). Each round, both players throw one move. Win and draw counters carry over across rematches. A game is identified by `id` and joined with its `secret`, which the host shares with the guest out-of-band (a link, a chat message, and so on). **Anyone holding the game ID and secret can claim the guest seat** while it is empty.

**Seat.** `HOST` or `GUEST`. Events and snapshots refer to players by seat.

**Connection.** A WebSocket. It must authenticate as a player, and can then be **attached** to at most one game at a time. Each player can have at most one live connection; authenticating again elsewhere replaces the old one.

**Source of truth.** Game state is persisted on the server. A dropped connection or a server restart never changes a game; reconnect, re-authenticate and re-connect to the game to resume. There is no forfeit timer.

## 3. Integration walkthrough

A complete two-player game, end to end.

### 3.1 Create two players (HTTP)

```http
POST /players
Content-Type: application/json

{ "username": "alice" }
```
```http
HTTP/1.1 201 Created
Content-Type: application/json

{ "id": "6f1c…", "discriminator": 7, "display_name": "alice#0007", "secret": "q9Zk…" }
```

Do the same for `bob`.

### 3.2 Alice creates a game (HTTP)

```http
POST /games
Content-Type: application/json

{ "player_id": "6f1c…", "player_secret": "q9Zk…" }
```
```http
HTTP/1.1 201 Created

{ "id": "a03e…", "secret": "Xh2P…" }
```

Alice shares `id` and `secret` with Bob. Creating a game does **not** attach Alice to it; she must `game::connect` like any other player.

### 3.3 Both open a WebSocket and authenticate

Within 10 seconds of opening `/ws` (by default), send:

```json
→ { "action": "player::authenticate", "request_id": "1", "payload": { "player_id": "6f1c…", "player_secret": "q9Zk…" } }
← { "type": "player::authenticate::ok", "request_id": "1", "payload": { "player_id": "6f1c…", "display_name": "alice#0007" } }
```

### 3.4 Both connect to the game

Alice (host) connects first and waits:

```json
→ { "action": "game::connect", "request_id": "2", "payload": { "game_id": "a03e…", "game_secret": "Xh2P…" } }
← { "type": "game::connect::ok", "request_id": "2", "payload": { "game_id": "a03e…", "status": "WAITING_FOR_GUEST_TO_JOIN", "you": "HOST", "guest": null, … } }
```

Bob connects, takes the guest seat, and the game becomes `ACTIVE`. Bob gets his snapshot as the reply. Alice receives:

```json
← { "type": "game::opponent_connected", "payload": { "seat": "GUEST" } }
← { "type": "game::state", "payload": { "status": "ACTIVE", "you": "HOST", … } }
```

### 3.5 Play a round

```json
Alice → { "action": "game::move", "request_id": "3", "payload": { "move": "ROCK" } }
Alice ← { "type": "game::move::ok", "request_id": "3", "payload": {} }
Both  ← { "type": "game::state", "payload": { … } }   // Bob sees host.locked_in = true, host.move = null
```

When Bob's move arrives, the round resolves. Both receive a `game::state` with `status: "COMPLETE"`, `game_state` set to `HOST_WON`, `GUEST_WON` or `DRAW`, both moves revealed and counters updated.

### 3.6 Rematch or leave

- Either player sends `game::rematch`. The other gets `game::rematch_requested` and can accept (send `game::rematch` too) or refuse (`game::rematch_decline`).
- Either player can end the game for both with `game::leave`. The game becomes `CLOSED` permanently.

## 4. HTTP API

### 4.1 Conventions

- Request bodies are JSON, limited to **4096 bytes**. Unknown fields are ignored. The `Content-Type` header is not checked, but you should send `application/json`.
- Successful responses are JSON with `Content-Type: application/json`.
- Application errors use this shape:

  ```json
  { "error": { "code": "invalid_username", "message": "human-readable text" } }
  ```

  Branch on `code`. `message` is for logs and may change.
- Routing errors come from the Go standard library and are **plain text**, not JSON: `404 Not Found` for unknown paths and `405 Method Not Allowed` (with an `Allow` header) for the wrong method on a known path.

### 4.2 `POST /players`

Creates a player.

**Request**

| Field | Type | Required | Rules |
|---|---|---|---|
| `username` | string | yes | Leading and trailing whitespace is trimmed. The result must be 1–32 characters from `A-Z a-z 0-9 _ . -` |

**Response `201 Created`**

| Field | Type | Notes |
|---|---|---|
| `id` | string (UUID) | Player ID |
| `discriminator` | integer | Random, `0`–`9999`, unique per username |
| `display_name` | string | `username#NNNN` (discriminator zero-padded to 4 digits) |
| `secret` | string | Player secret. **Returned only here** |

**Errors**

| Status | Code | When |
|---|---|---|
| 400 | `bad_request` | Body is not valid JSON, or is larger than 4096 bytes |
| 400 | `invalid_username` | Username fails validation (including empty or missing) |
| 409 | `username_exhausted` | All 10,000 discriminators for this username are taken |
| 500 | `internal` | Server error |

### 4.3 `POST /players/verify`

Checks that a stored player ID and secret are still valid, for example when a client resumes a session after being away. Counts as activity for the player, so a successful check also resets the player's inactivity timer (see [Expiry and activity](#12-expiry-and-activity)).

**Request**

| Field | Type | Required |
|---|---|---|
| `player_id` | string | yes |
| `player_secret` | string | yes |

**Response `200 OK`**

| Field | Type | Notes |
|---|---|---|
| `id` | string (UUID) | Player ID |
| `discriminator` | integer | As returned by `POST /players` |
| `display_name` | string | `username#NNNN` |

The secret is never returned.

**Errors**

| Status | Code | When |
|---|---|---|
| 400 | `bad_request` | Body is not valid JSON, or is larger than 4096 bytes |
| 401 | `invalid_credentials` | Unknown or expired player, or wrong secret (indistinguishable). Discard the stored credentials and create a new player |
| 500 | `internal` | Server error |

### 4.4 `POST /games`

Creates a game with the caller as host. Counts as activity for the player.

**Request**

| Field | Type | Required |
|---|---|---|
| `player_id` | string | yes |
| `player_secret` | string | yes |

**Response `201 Created`**

| Field | Type | Notes |
|---|---|---|
| `id` | string (UUID) | Game ID |
| `secret` | string | Game secret. **Returned only here**. Share with the intended guest |

The new game has status `WAITING_FOR_GUEST_TO_JOIN`.

**Errors**

| Status | Code | When |
|---|---|---|
| 400 | `bad_request` | Body is not valid JSON, or is larger than 4096 bytes |
| 401 | `invalid_credentials` | Unknown player or wrong secret (the two cases are deliberately indistinguishable) |
| 500 | `internal` | Server error |

### 4.5 `GET /healthz`

| Status | Body |
|---|---|
| 200 | `{ "status": "ok" }` |
| 503 | `{ "error": { "code": "unavailable", "message": "database unreachable" } }` |

### 4.6 CORS (browser clients)

CORS applies to `/players`, `/players/verify`, `/games` and `/healthz`, and is driven by the server's `RPS_ALLOWED_ORIGINS` setting:

- If the request's `Origin` is in the list (or the list contains `*`), the response carries `Access-Control-Allow-Origin: <your origin>` and `Vary: Origin`.
- `OPTIONS` preflight returns `204` with `Access-Control-Allow-Methods: GET, POST, OPTIONS` and `Access-Control-Allow-Headers: Content-Type`.
- Origins not in the list get no CORS headers (the browser blocks the response).
- Credentials (cookies) are not used, so `Access-Control-Allow-Credentials` is never sent.

Server-to-server callers that send no `Origin` header are unaffected.

## 5. WebSocket protocol

### 5.1 Connecting

- Open `GET /ws` as a standard WebSocket upgrade. No subprotocol is required.
- **Origin check:** if the handshake carries an `Origin` header, its host must match the server's own host or an entry in `RPS_ALLOWED_ORIGINS` (`*` allows any), otherwise the upgrade is rejected with `403`. Requests **without** an `Origin` header (typical for non-browser clients) are accepted.
- You must send a successful `player::authenticate` within the auth timeout (default **10 s**) or the server closes the socket with code `4001`.

### 5.2 Frames

- Send **text** frames only, one JSON envelope per frame. A binary frame gets an `error` reply with code `bad_request`, and the connection stays open.
- Each client message may be at most **4096 bytes**. A larger message causes the server to close the connection (WebSocket status `1009`, message too big).
- The server sends a WebSocket **ping** every 30 s by default. Your client must answer with a pong before the next ping is due, or the connection is dropped. Most WebSocket libraries do this automatically, as long as you keep reading from the socket.

### 5.3 Client → server envelope

```json
{ "action": "game::move", "request_id": "abc-123", "payload": { "move": "ROCK" } }
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `action` | string | yes | One of the [actions](#6-actions-reference) |
| `request_id` | string | no | Any string you choose. Echoed on the direct reply so you can match it to this request |
| `payload` | object | depends | Can be omitted (or `null`) for actions without a payload |

### 5.4 Server → client envelope

```json
{ "type": "game::move::ok", "request_id": "abc-123", "payload": {} }
```

| Field | Type | Notes |
|---|---|---|
| `type` | string | `<action>::ok`, `error`, or an [event](#7-events-reference) type |
| `request_id` | string | Present only on direct replies to a request that included a non-empty `request_id`. **Omitted** (not `""`) otherwise |
| `payload` | object | Always present; `{}` when there is nothing to report |

### 5.5 Replies vs. events

- **Every** action gets **exactly one** direct reply: either `<action>::ok` or `error`. A failed action changes nothing, with one exception described under [`game::connect`](#gameconnect).
- **Events** are pushed by the server when something happens. They never carry a `request_id`.
- Actions on one connection are processed **in order**, one at a time. A reply to action *N* always arrives before the reply to action *N+1*.
- The `::ok` reply to an action is sent **before** any events it triggers for you, such as the `game::state` that follows a successful `game::move`.
- Errors never close the connection. The only things that close it are listed in [§11](#11-connection-lifecycle-and-close-codes).

### 5.6 Precondition order

Before an action's own checks run, the server checks, in order:

1. The frame is text and parses as an envelope with a non-empty `action`. Otherwise: `bad_request`.
2. `action` is known. Otherwise: `unknown_action`.
3. The connection is authenticated, unless the action is `player::authenticate`. Otherwise: `not_authenticated`.
4. For `game::move`, `game::rematch`, `game::rematch_decline` and `game::leave`: the connection is attached to a game. Otherwise: `not_in_game`.

If the envelope itself cannot be parsed, the `error` reply has no `request_id`.

## 6. Actions reference

Action names use `::` as a separator. The reply type is always `<action>::ok`.

### `player::authenticate`

Binds the connection to a player. Must be the first successful action.

**Payload**

```json
{ "player_id": "uuid", "player_secret": "…" }
```

**Reply** `player::authenticate::ok`

```json
{ "player_id": "uuid", "display_name": "alice#0007" }
```

**Behaviour**

- If the player already has another live connection, that **older** connection receives `connection::replaced`, is detached from its game (the opponent gets `game::opponent_disconnected`), and is closed with code `4000`. The newest connection always wins.
- Authenticating does **not** reattach you to a previous game. Send `game::connect` again.

**Errors:** `bad_request` (payload is not an object), `already_authenticated` (this connection already authenticated), `invalid_credentials` (unknown player or wrong secret, including a missing payload).

### `game::connect`

Attaches the connection to a game, joining as guest if the seat is free.

**Payload**

```json
{ "game_id": "uuid", "game_secret": "…" }
```

**Reply** `game::connect::ok` with a [snapshot](#8-game-snapshot) personalised for you.

**Behaviour**

| You are… | Result |
|---|---|
| The host | Attached as `HOST`, including while the game is still `WAITING_FOR_GUEST_TO_JOIN` |
| The guest | Attached as `GUEST` again (for example after a reconnect) |
| Neither, and the guest seat is empty | You become the `GUEST`, and the status moves `WAITING_FOR_GUEST_TO_JOIN` → `ACTIVE` |
| Neither, and the guest seat is taken | Error `game_full` |

- If the connection is attached to a **different** game, it is detached from that game first. The other game is **not** closed, and its opponent gets `game::opponent_disconnected`. This happens before the seat checks, so if the new game then fails with `game_full` or `invalid_state`, the connection is left attached to **no** game. Send `game::connect` for the previous game to re-attach.
- Re-sending `game::connect` for the game you are already attached to returns a fresh snapshot and sends nothing to the opponent.
- On a new attachment, the opponent (if connected) receives `game::opponent_connected` and then a `game::state`.

**Errors:** `bad_request`, `invalid_game_credentials` (unknown game or wrong secret), `game_closed`, `game_full`, `invalid_state`.

### `game::move`

Locks in your throw for the current round.

**Payload**

```json
{ "move": "ROCK" }
```

`move` is one of `ROCK`, `PAPER`, `SCISSORS` (case-sensitive).

**Reply** `game::move::ok` with payload `{}`, then a `game::state` broadcast to every connected participant, including you.

**Behaviour:** once both moves are in, the round resolves at once: ROCK beats SCISSORS, SCISSORS beats PAPER, PAPER beats ROCK, and equal moves draw. The status becomes `COMPLETE`, `game_state` shows the result, the matching counter goes up, and both moves are revealed.

**Errors:** `invalid_move` (missing, unrecognised, or malformed payload), `invalid_state` (status is not `ACTIVE`, e.g. still waiting for the guest or the round is over), `already_locked_in` (you already moved this round).

### `game::rematch`

Issues a rematch after a completed round, or accepts the opponent's pending rematch.

**Payload:** none.

**Reply** `game::rematch::ok` with payload `{}`, then a `game::state` broadcast.

| Current status | Sent by | Result |
|---|---|---|
| `COMPLETE` | either seat | Status → `HOST_ISSUED_REMATCH` / `GUEST_ISSUED_REMATCH`. The opponent receives `game::rematch_requested` |
| Opponent's `*_ISSUED_REMATCH` | the other seat | **Accept:** status → `ACTIVE`, `game_state` → `WAITING_FOR_MOVES`, both moves cleared. Wins and draws are kept |
| Your own `*_ISSUED_REMATCH` | the issuer | Error `rematch_already_issued` |
| anything else | — | Error `invalid_state` |

You can issue a rematch while the opponent is disconnected; they will see the status in their snapshot when they reconnect.

### `game::rematch_decline`

Refuses the opponent's pending rematch.

**Payload:** none.

**Reply** `game::rematch_decline::ok` with payload `{}`. The issuer receives `game::rematch_declined`, then everyone gets a `game::state` broadcast. The status returns to `COMPLETE`, so either player may issue a new rematch later.

**Errors:** `invalid_state` (no pending rematch, or you are the one who issued it).

### `game::leave`

Ends the game permanently for both players.

**Payload:** none.

**Reply** `game::leave::ok` with payload `{}`.

**Behaviour**

- The status becomes `CLOSED`, which is terminal.
- The leaver is detached and receives **no** further game events.
- The opponent, if connected, receives `game::closed` (`reason: "left"`), then a final `game::state`, and is detached.
- The connection stays open and authenticated, so you can `game::connect` to another game.

**Errors:** `game_closed`.

> To step away **without** ending the game, just close the socket (or connect to a different game). The game is untouched and the opponent sees `game::opponent_disconnected`.

## 7. Events reference

Events are only delivered to connections attached to the relevant game (except `connection::replaced`). None carry a `request_id`.

| Type | Payload | Sent when |
|---|---|---|
| `game::state` | [snapshot](#8-game-snapshot) | After any change to a game you are attached to: opponent joins or attaches, a move, a rematch issued, accepted or declined, a close. **Not** sent when the opponent disconnects |
| `game::opponent_connected` | `{ "seat": "HOST" \| "GUEST" }` | The opponent attaches to the game |
| `game::opponent_disconnected` | `{ "seat": "HOST" \| "GUEST" }` | The opponent's socket dropped, was replaced, or they connected to a different game |
| `game::rematch_requested` | `{ "by": "HOST" \| "GUEST" }` | The opponent issued a rematch |
| `game::rematch_declined` | `{ "by": "HOST" \| "GUEST" }` | The opponent declined your rematch |
| `game::closed` | `{ "reason": "left" \| "player_expired", "by": "HOST" \| "GUEST" }` | The opponent left, or the opponent's player expired. `by` is the seat that caused the close. You are detached right after the final `game::state` |
| `connection::replaced` | `{}` | Sent to the **old** connection when the same player authenticates elsewhere. Close code `4000` follows |

**Ordering guarantees (per recipient):**

- Opponent joins: `game::opponent_connected` → `game::state`
- Rematch issued: issuer gets `game::rematch::ok` → `game::state`; the opponent gets `game::rematch_requested` → `game::state`
- Rematch declined: decliner gets `game::rematch_decline::ok` → `game::state`; the issuer gets `game::rematch_declined` → `game::state`
- Game closed: `game::closed` → `game::state` (final, with `status: "CLOSED"`)

Treat `game::state` as the authoritative view of the game and render from the latest snapshot. The other events are mostly hints for UI (toasts, sounds), with one exception: no new snapshot follows `game::opponent_disconnected`, so when you receive it, mark the opponent's `connected` as `false` yourself. The next snapshot you receive will agree.

## 8. Game snapshot

Payload of `game::state` and of the `game::connect::ok` reply. It is **personalised**: each recipient gets a version where `you` is their seat and the opponent's move is hidden while it should be.

```json
{
  "game_id": "a03e…",
  "status": "ACTIVE",
  "game_state": "WAITING_FOR_MOVES",
  "you": "HOST",
  "host":  { "player_id": "6f1c…", "display_name": "alice#0007", "connected": true, "locked_in": false, "move": null, "wins": 2 },
  "guest": { "player_id": "9b2d…", "display_name": "bob#4120",   "connected": true, "locked_in": true,  "move": null, "wins": 1 },
  "draws": 0
}
```

This is Alice's view mid-round: Bob has locked in a move, which stays hidden from her until the round resolves, and Alice has not moved yet.

| Field | Type | Meaning |
|---|---|---|
| `game_id` | string | Game ID |
| `status` | [Status](#91-enums) | Lifecycle status |
| `game_state` | [GameState](#91-enums) | Outcome of the current or most recent round |
| `you` | `"HOST"` \| `"GUEST"` | The recipient's seat |
| `host` | PlayerView \| `null` | `null` only if the host's player record has expired |
| `guest` | PlayerView \| `null` | `null` until a guest joins, or if the guest's player record has expired |
| `draws` | integer | Draws across all rounds of this game |

**PlayerView**

| Field | Type | Meaning |
|---|---|---|
| `player_id` | string | Player ID |
| `display_name` | string | e.g. `alice#0007` |
| `connected` | boolean | That player had a live connection attached to **this** game when the snapshot was built. See [§7](#7-events-reference) for keeping it current after a disconnect |
| `locked_in` | boolean | That player has thrown a move this round. Always accurate, even when `move` is hidden |
| `move` | `"ROCK"` \| `"PAPER"` \| `"SCISSORS"` \| `null` | See visibility rules below |
| `wins` | integer | Rounds won in this game |

**Move visibility**

- Your own move is always shown, or `null` if you have not moved this round.
- The opponent's move is `null` while `status` is `ACTIVE`, whether or not they have moved. Use `locked_in` to show that they are ready.
- In every other status (`COMPLETE`, `*_ISSUED_REMATCH`, `CLOSED`, …), both stored moves are shown. After a round resolves, the moves stay visible until a rematch is accepted.

Secrets are never included in snapshots.

## 9. Game state machine

### 9.1 Enums

| Enum | Values |
|---|---|
| Status | `WAITING_FOR_GUEST_TO_JOIN`, `ACTIVE`, `COMPLETE`, `HOST_ISSUED_REMATCH`, `GUEST_ISSUED_REMATCH`, `CLOSED` |
| GameState | `WAITING_FOR_MOVES`, `DRAW`, `HOST_WON`, `GUEST_WON` |
| Move | `ROCK`, `PAPER`, `SCISSORS` |
| Seat | `HOST`, `GUEST` |

### 9.2 Transitions

```
                   POST /games
                        │
                        ▼
          ┌───────────────────────────┐
          │ WAITING_FOR_GUEST_TO_JOIN │
          └─────────────┬─────────────┘
                        │ guest game::connect
                        ▼
                   ┌──────────┐ ◄─────────────────────────────┐
                   │  ACTIVE  │                               │
                   └────┬─────┘                               │
                        │ second game::move (round resolves)  │
                        ▼                                     │
                   ┌──────────┐                               │
      ┌──────────► │ COMPLETE │                               │
      │            └────┬─────┘                               │
      │                 │ game::rematch by seat X             │
      │                 ▼                                     │
      │        ┌──────────────────┐  game::rematch by the     │
      │        │ X_ISSUED_REMATCH │── other seat ─────────────┘
      │        └────────┬─────────┘  (moves reset, counters kept)
      │                 │
      └─────────────────┘ game::rematch_decline by the other seat

  Any status except CLOSED ──(game::leave, or a participant expires)──► CLOSED (terminal)
```

| From | Trigger | To |
|---|---|---|
| — | `POST /games` | `WAITING_FOR_GUEST_TO_JOIN` |
| `WAITING_FOR_GUEST_TO_JOIN` | a non-host `game::connect` | `ACTIVE` |
| `ACTIVE` | first `game::move` | `ACTIVE` (that seat is locked in) |
| `ACTIVE` | second `game::move` | `COMPLETE` (`game_state` = result) |
| `COMPLETE` | `game::rematch` by X | `X_ISSUED_REMATCH` |
| `X_ISSUED_REMATCH` | `game::rematch` by the other seat | `ACTIVE` (`game_state` = `WAITING_FOR_MOVES`) |
| `X_ISSUED_REMATCH` | `game::rematch_decline` by the other seat | `COMPLETE` |
| anything but `CLOSED` | `game::leave`, or a participant's player expires | `CLOSED` |

`CLOSED` accepts nothing: `game::connect` and `game::leave` return `game_closed`. A closed game remains readable only to connections already attached at the moment it closed (they get the final snapshot) and is deleted by game expiry.

Disconnecting **never** changes the status.

## 10. Errors

### 10.1 HTTP error codes

| Status | Code | Endpoint |
|---|---|---|
| 400 | `bad_request` | `/players`, `/players/verify`, `/games` |
| 400 | `invalid_username` | `/players` |
| 401 | `invalid_credentials` | `/players/verify`, `/games` |
| 409 | `username_exhausted` | `/players` |
| 500 | `internal` | any |
| 503 | `unavailable` | `/healthz` |

### 10.2 WebSocket error codes

WebSocket errors arrive as `{ "type": "error", "request_id": "…", "payload": { "code": "…", "message": "…" } }`.

| Code | Meaning | Typical fix |
|---|---|---|
| `bad_request` | Non-text frame, unparsable envelope, missing `action`, or a payload that is not a JSON object | Fix the message format |
| `unknown_action` | `action` is not recognised | Check spelling and the `::` separators |
| `not_authenticated` | The action needs `player::authenticate` first | Authenticate |
| `already_authenticated` | This connection already authenticated | Open a new connection to switch players |
| `invalid_credentials` | Wrong or unknown player ID or secret | Recreate the player if it has expired |
| `invalid_game_credentials` | Wrong or unknown game ID or secret | The game may have expired |
| `game_full` | Both seats are taken by other players | — |
| `game_closed` | The game is `CLOSED` | Create a new game |
| `not_in_game` | The action needs an attached game | `game::connect` first |
| `invalid_move` | `move` is missing or not `ROCK`/`PAPER`/`SCISSORS` | — |
| `invalid_state` | The action is not valid in the current status | Check `status` in the latest snapshot |
| `already_locked_in` | You already moved this round | Wait for the opponent |
| `rematch_already_issued` | You already issued the pending rematch | Wait for the opponent's response |
| `internal` | Server error | Retry, then report |

## 11. Connection lifecycle and close codes

| Close code | Meaning | Recommended client response |
|---|---|---|
| `1000` | Normal closure, including server shutdown | Reconnect with backoff |
| `1006` | Dropped without a close frame: a ping went unanswered, a write to the client failed, or the network failed. Your library reports this code locally; the server never sends it | Reconnect with backoff |
| `1009` | A client message exceeded 4096 bytes | Fix the client; do not resend |
| `4000` | Replaced by a newer connection for the same player | Do **not** auto-reconnect (that would kick the other session); tell the user |
| `4001` | Did not authenticate within the auth timeout | Reconnect and authenticate immediately |
| `4002` | The player expired | Discard stored player credentials; create a new player |
| `4003` | The attached game expired (the whole socket is closed, not just detached) | Discard the game credentials; reconnect and authenticate, then start or join another game |
| `4004` | Slow consumer: the client did not read messages fast enough (the server buffers 32) | Reconnect; make sure you read the socket continuously |

**Reconnecting after a drop:** open a new socket → `player::authenticate` → `game::connect` with the same game ID and secret. The reply snapshot holds the full current state, including any moves or rematch requests that happened while you were gone.

## 12. Expiry and activity

Players and games are temporary. The server's sweeper runs every minute (by default) and removes anything **inactive for 24 hours** (by default; both are configurable on the server).

**What counts as activity:** only *successful* actions update activity timestamps.

| Action | Refreshes player | Refreshes game |
|---|---|---|
| `POST /players` | ✓ (created) | |
| `POST /players/verify` | ✓ | |
| `POST /games` | ✓ | ✓ (created) |
| `player::authenticate` | ✓ | |
| `game::connect` | ✓ | ✓ |
| `game::move` | ✓ | ✓ |
| `game::rematch` | ✓ | ✓ |
| `game::rematch_decline` | ✓ | ✓ |
| `game::leave` | ✓ | ✓ |

An open but idle WebSocket does **not** keep a player or game alive. Pings do not count, so a connected player can still expire.

**When a player expires:**

1. Every game they were in that is not yet `CLOSED` becomes `CLOSED`. A connected opponent receives `game::closed` (`reason: "player_expired"`, `by`: the expired player's seat) plus a final `game::state`, and is detached.
2. The expired player's socket is closed with `4002`.
3. The player is deleted. Their credentials stop working (`invalid_credentials`), and their seat appears as `null` in any later snapshot of their games.

**When a game expires:** every connection attached to it is closed with `4003` (no `game::closed` event is sent first), and the game is deleted. Its credentials then return `invalid_game_credentials`.

## 13. Limits and server settings

| Limit | Value | Configurable via |
|---|---|---|
| HTTP request body | 4096 bytes | — |
| WebSocket message (client → server) | 4096 bytes | — |
| Outbound message buffer per connection | 32 messages | — |
| Username | 1–32 chars, `[A-Za-z0-9_.-]` | — |
| Discriminators per username | 10,000 (`0000`–`9999`) | — |
| Live connections per player | 1 | — |
| Games attached per connection | 1 | — |
| Auth timeout | 10 s | `RPS_AUTH_TIMEOUT` |
| Ping interval / pong deadline | 30 s | `RPS_PING_INTERVAL` |
| Player inactivity TTL | 24 h | `RPS_PLAYER_TTL` |
| Game inactivity TTL | 24 h | `RPS_GAME_TTL` |
| Expiry sweep interval | 1 min | `RPS_SWEEP_INTERVAL` |
| Allowed browser origins | same-origin only | `RPS_ALLOWED_ORIGINS` |

The values shown are server defaults; the operator of the deployment you integrate with may change them. There is no rate limiting and no API versioning; the protocol described here is the only version.

## 14. Client implementation checklist

- [ ] Persist the player `id` and `secret` from `POST /players`; they cannot be retrieved later.
- [ ] On startup or resume, call `POST /players/verify` with stored player credentials; on `401` clear them and create a new player.
- [ ] Persist the game `id` and `secret` from `POST /games` and share them with the guest. Treat them like an invite token.
- [ ] Send `player::authenticate` as soon as the socket opens.
- [ ] Use a unique `request_id` per action and match replies by it; route messages without `request_id` to your event handler.
- [ ] Read the socket continuously (otherwise close `4004`) and let your library answer pings.
- [ ] Render from the latest `game::state` / `game::connect::ok` snapshot; use the other events for notifications, except that `game::opponent_disconnected` should also mark the opponent as disconnected.
- [ ] Use `locked_in`, not `move`, to show whether the opponent has thrown.
- [ ] On an unexpected close, reconnect → authenticate → `game::connect`, but **not** after `4000`, `4002` or `4003` without user involvement.
- [ ] Handle `invalid_credentials` / `invalid_game_credentials` on reconnect as "expired": clear stored credentials and start over.
- [ ] Keep players active (play, re-authenticate, or call `POST /players/verify`) if sessions need to last longer than the inactivity TTL.
