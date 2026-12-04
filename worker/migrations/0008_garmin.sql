-- Garmin Connect, held by the Worker (worker/garmin.ts). Garmin has no public
-- API for personal apps, so the rider signs in once on their own computer
-- (garmin-mcp-auth / python-garminconnect) and pastes the token file into
-- Settings. These tokens never leave the server.
CREATE TABLE garmin_auth (
  user_id          TEXT    PRIMARY KEY,
  di_token         TEXT    NOT NULL,
  di_refresh_token TEXT    NOT NULL,
  di_client_id     TEXT    NOT NULL,
  display_name     TEXT,
  full_name        TEXT,
  connected_at     INTEGER NOT NULL, -- ms since epoch
  last_error       TEXT
);

-- One row per rider per day of recovery data (sleep, HRV, resting HR, Body
-- Battery, stress, training readiness), already boiled down to the numbers
-- RideBox uses. A cache: it refills from Garmin when missing or stale.
CREATE TABLE garmin_daily (
  user_id    TEXT    NOT NULL,
  day        TEXT    NOT NULL, -- YYYY-MM-DD, the rider's calendar day
  json       TEXT    NOT NULL,
  fetched_at INTEGER NOT NULL, -- ms since epoch
  PRIMARY KEY (user_id, day)
);
