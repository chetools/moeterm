-- MoeTerm multiplayer classroom telemetry schema (zero PII, anonymous callsigns)
CREATE TABLE IF NOT EXISTS rooms (
  code TEXT PRIMARY KEY,
  unit TEXT NOT NULL DEFAULT 'unit200',
  round_mode TEXT NOT NULL DEFAULT 'MAN',
  disturbance_seq INTEGER NOT NULL DEFAULT 0,
  disturbance_kind TEXT,
  disturbance_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS operators (
  room_code TEXT NOT NULL,
  callsign TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'MAN',
  pv REAL,
  sp REAL,
  op_pct REAL,
  margin REAL,
  iae REAL,
  tripped INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (room_code, callsign)
);

CREATE INDEX IF NOT EXISTS idx_operators_room_updated
  ON operators (room_code, updated_at);
