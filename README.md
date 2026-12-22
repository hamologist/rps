# rps-backend

A Rock-Paper-Scissors game server written in Go. Players pick a username, share a game with a friend, and play over a WebSocket, with no accounts or sign-up. It's a single program that keeps its data in a SQLite file, so there's nothing else to set up.

**Building a client?** See the [API guide](docs/API.md), which starts with a complete working example.

## Quick start

With Docker:

```sh
docker compose -f docker/deploy/compose.yaml up -d --build
```

Or with Go 1.26 and a C compiler, which the SQLite driver needs (on Debian or Ubuntu: `apt-get install gcc libc6-dev`):

```sh
go run ./cmd/rps-backend
```

Either way, the server listens on port 8080. Create a player to check that it works:

```sh
curl -X POST localhost:8080/players -d '{"username":"alice"}'
```

```json
{"id":"d18248b9-…","discriminator":6830,"display_name":"alice#6830","secret":"56KjtJcz…"}
```

## Configuration

Set options with environment variables or command-line flags. If you set both, the flag wins.

| Variable | Flag | Default | Description |
|---|---|---|---|
| `RPS_PORT` | `-port` | `8080` | Port to listen on, on all network interfaces |
| `RPS_DB_PATH` | `-db-path` | `./rps.db` | SQLite file, created if it doesn't exist |
| `RPS_ALLOWED_ORIGINS` | `-allowed-origins` | *(none)* | Websites that may use the server from a browser, separated by commas, such as `https://rps.example.com`. `*` allows any. Pages on the server's own origin always work |
| `RPS_PLAYER_TTL` | `-player-ttl` | `24h` | Delete players after this long without activity |
| `RPS_GAME_TTL` | `-game-ttl` | `24h` | Delete games after this long without activity |
| `RPS_SWEEP_INTERVAL` | `-sweep-interval` | `1m` | How often to look for expired players and games |
| `RPS_AUTH_TIMEOUT` | `-auth-timeout` | `10s` | How long a new WebSocket has to authenticate |
| `RPS_PING_INTERVAL` | `-ping-interval` | `30s` | Time between WebSocket pings, and how long a client has to answer one |
| `RPS_LOG_LEVEL` | `-log-level` | `info` | `debug`, `info`, `warn` or `error` |

Write durations like `90s`, `15m` or `48h`. The server won't start if a value is invalid.

## Deployment

The Compose file in `docker/deploy` runs the server as a non-root user, restarts it if it fails, checks its health, and keeps the database in the `rps-data` volume. To allow a website to connect, set `RPS_ALLOWED_ORIGINS` in your shell or in `docker/deploy/.env`. For other options, add them under `environment` in the Compose file.

Every push to `main` that passes the tests also publishes this image as `ghcr.io/hamologist/rps-backend:sha-<commit>`, so a server can run it without building it.

Without Docker, build a binary and run it:

```sh
go build -o rps-backend ./cmd/rps-backend
./rps-backend
```

Before you put a server on the internet:

- **Use HTTPS.** The server doesn't handle TLS, and players send their secrets in requests. Put it behind a reverse proxy that does. The proxy needs to support WebSockets and pass on the original `Host` header, or list your site in `RPS_ALLOWED_ORIGINS`.
- **Limit requests.** The server has no rate limiting, so set that up in the proxy too.
- **Run one instance.** Live connections are held in memory, so players on different instances wouldn't see each other's moves.
- **Stop the server before copying the database.** While it's running, recent changes may be in `rps.db-wal` instead of `rps.db`.

For monitoring, `GET /healthz` returns `200` when the server and its database are working. `rps-backend healthcheck` makes the same check from the command line, and exits with `0` if the server is healthy.

## Development

```sh
docker compose up       # run with hot reload on port 8080
go test -race ./...     # run the tests
go vet ./...
```

The development setup reads settings from a `.env` file in the repository root, if there is one. For example, `RPS_ALLOWED_ORIGINS=http://localhost:5173` lets a local frontend connect.

| Path | Contents |
|---|---|
| `cmd/rps-backend` | The program's entry point |
| `internal/httpapi` | HTTP endpoints |
| `internal/ws` | WebSocket connections: reading, writing and pings. Also the end-to-end tests |
| `internal/hub` | What each WebSocket action does, and who gets told about it |
| `internal/rules` | The rules of the game, with no I/O |
| `internal/store` | Database schema and queries |
| `internal/sweeper` | Removal of expired players and games |
| `internal/config` | Settings |
| `internal/clock` | The current time, replaceable in tests |
