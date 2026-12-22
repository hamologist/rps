CREATE TABLE players (
    id             TEXT PRIMARY KEY,
    base_name      TEXT NOT NULL,
    discriminator  INTEGER NOT NULL CHECK (discriminator BETWEEN 0 AND 9999),
    secret_hash    TEXT NOT NULL,
    last_active_at INTEGER NOT NULL, -- milliseconds since 1970
    UNIQUE (base_name, discriminator)
);

CREATE INDEX idx_players_last_active ON players(last_active_at);
