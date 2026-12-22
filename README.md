# rps-backend

A Go server that runs Rock-Paper-Scissors games between anonymous, temporary players. Players and games are created over HTTP, all gameplay happens over a WebSocket at `/ws`, and state is stored in SQLite. It runs as a single process with no other services to set up.

- **Building a client?** Read the [API integration guide](docs/API.md). It covers every endpoint, message, event and error.
- **Running the server?** Read on.

## Prerequisites

- Go 1.26
- A C compiler and C library headers. The SQLite driver ([`mattn/go-sqlite3`](https://github.com/mattn/go-sqlite3)) uses CGO, so builds need `CGO_ENABLED=1`, which is Go's default when a C compiler is on `PATH`. On Debian/Ubuntu: `apt-get install -y gcc libc6-dev`.
- Docker, for the containerized development and deployment setups (optional).

## Running locally

```sh
go run ./cmd/rps-backend                                  # start the server on :8080
go run ./cmd/rps-backend -port 9000 -db-path /tmp/rps.db  # override settings with flags
```

To build a binary instead:

```sh
go build -o rps-backend ./cmd/rps-backend
./rps-backend
```

The binary has two subcommands:

| Command | What it does |
|---|---|
| `rps-backend [serve] [flags]` | Runs the server. `serve` is the default and can be left out |
| `rps-backend healthcheck [flags]` | Requests `http://127.0.0.1:<port>/healthz` and exits `0` if the server answers `200`, non-zero otherwise. Reads the port from the same settings as `serve`. The Docker images use it as their health check |

The server creates the SQLite database on first start, and applies the schema on every start. The database runs in WAL mode, so `rps.db-wal` and `rps.db-shm` files appear next to it; copy all three together when backing up a stopped server.

On `SIGINT` or `SIGTERM` the server stops accepting connections, closes open WebSockets with code `1000`, and exits.

## Configuration

Each setting is read from an environment variable and can be overridden by a command-line flag. The flag name is the variable name without the `RPS_` prefix, in lowercase-kebab (`RPS_DB_PATH` → `-db-path`). Flags take precedence over environment variables.

| Env var | Flag | Default | Meaning |
|---|---|---|---|
| `RPS_PORT` | `-port` | `8080` | Listen port. The server binds all interfaces (`0.0.0.0`) |
| `RPS_DB_PATH` | `-db-path` | `./rps.db` | SQLite database file |
| `RPS_ALLOWED_ORIGINS` | `-allowed-origins` | *(empty)* | Comma-separated browser origins allowed to call the server, e.g. `http://localhost:5173`. Empty means same-origin only; `*` allows any origin. Applies to both CORS and the WebSocket origin check |
| `RPS_PLAYER_TTL` | `-player-ttl` | `24h` | How long a player can be inactive before it is deleted |
| `RPS_GAME_TTL` | `-game-ttl` | `24h` | How long a game can be inactive before it is deleted |
| `RPS_SWEEP_INTERVAL` | `-sweep-interval` | `1m` | How often expired players and games are removed |
| `RPS_AUTH_TIMEOUT` | `-auth-timeout` | `10s` | How long a new WebSocket has to authenticate before it is closed |
| `RPS_PING_INTERVAL` | `-ping-interval` | `30s` | WebSocket ping period. A ping not answered within one interval drops the connection |
| `RPS_LOG_LEVEL` | `-log-level` | `info` | `debug`, `info`, `warn` or `error`. Logs go to stderr |

Durations use Go's [`time.ParseDuration`](https://pkg.go.dev/time#ParseDuration) syntax (`90s`, `15m`, `48h`) and must be positive. An invalid value stops the server at startup with exit code `2`.

## Docker

### Development (hot reload)

```sh
docker compose up
```

This builds `docker/dev/Dockerfile`, mounts the repository at `/app`, and runs [air](https://github.com/air-verse/air), which rebuilds and restarts the server whenever a `.go` or `.sql` file changes. The server listens on port `8080` with debug logging. The database is kept at `/data/rps.db` in the `dev-data` volume.

To let a frontend dev server connect, set `RPS_ALLOWED_ORIGINS` in your shell or in a `.env` file at the repository root.

### Deployment

```sh
docker compose -f docker/deploy/compose.yaml up -d --build
```

This builds a multi-stage image: the binary is compiled with CGO on `golang:1.26-bookworm` and runs as a non-root user on `gcr.io/distroless/base-debian12`. The container listens on port `8080`, stores its database in the `rps-data` volume, restarts unless stopped, and reports healthy once `/healthz` responds. `RPS_ALLOWED_ORIGINS` is passed through from the shell that runs `docker compose`.

To run the image without Compose, mount a volume at `/data`:

```sh
docker build -f docker/deploy/Dockerfile -t rps-backend .
docker run -d -p 8080:8080 -v rps-data:/data -e RPS_ALLOWED_ORIGINS=https://rps.example.com rps-backend
```

## API overview

| Surface | Endpoint | Purpose |
|---|---|---|
| HTTP | `POST /players` | Create an anonymous player and receive its secret |
| HTTP | `POST /players/verify` | Check that stored player credentials are still valid |
| HTTP | `POST /games` | Create a game and receive its secret to share with an opponent |
| HTTP | `GET /healthz` | Health check, including the database |
| WebSocket | `GET /ws` | Authenticate, join a game, play rounds, rematch and leave |

A typical game: create two players; one creates a game and shares its ID and secret with the other; both open `/ws`, send `player::authenticate`, then `game::connect`; each sends `game::move` to play a round, and either can start another round with `game::rematch`.

See the [API integration guide](docs/API.md) for message formats, events, the game state machine, errors and close codes.

## Development

```sh
go vet ./...
go test -race ./...
```

The tests cover the game rules, the SQLite store, the HTTP API and end-to-end WebSocket games, including expiry. They need no external services. Each test uses its own temporary database.

### Project layout

| Path | Contents |
|---|---|
| `cmd/rps-backend` | Entry point: the `serve` and `healthcheck` subcommands |
| `internal/config` | Environment variable and flag parsing |
| `internal/rules` | Game rules: round resolution, status transitions, move visibility. No I/O |
| `internal/store` | SQLite access, embedded schema, secret hashing |
| `internal/httpapi` | HTTP endpoints and CORS |
| `internal/ws` | WebSocket transport: upgrade, read/write/ping loops, envelope decoding |
| `internal/hub` | Live connections, per-game locking, WebSocket action handling and broadcasts |
| `internal/sweeper` | Periodic removal of expired players and games |
| `internal/clock` | Clock interface, with a fake for tests |
| `docker/dev`, `docker/deploy` | Development and production images |
