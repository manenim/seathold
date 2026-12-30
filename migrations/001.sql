CREATE TABLE IF NOT EXISTS sh_events(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text UNIQUE NOT NULL,
  expires timestamptz NOT NULL DEFAULT clock_timestamp()+interval '30 minutes',
  shift_seconds integer NOT NULL DEFAULT 0 CHECK(shift_seconds BETWEEN 0 AND 36000)
);
CREATE INDEX IF NOT EXISTS sh_expiry ON sh_events(expires);
CREATE TABLE IF NOT EXISTS sh_seats(
  event uuid REFERENCES sh_events ON DELETE CASCADE,
  seat text NOT NULL, PRIMARY KEY(event,seat)
);
CREATE TABLE IF NOT EXISTS sh_holds(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event uuid NOT NULL, seat text NOT NULL, buyer text NOT NULL,
  state text NOT NULL CHECK(state IN ('held','confirmed','cancelled','expired')),
  created timestamptz NOT NULL, expires timestamptz NOT NULL CHECK(expires>created),
  FOREIGN KEY(event,seat) REFERENCES sh_seats ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS sh_owner ON sh_holds(event,seat) WHERE state IN ('held','confirmed');
CREATE TABLE IF NOT EXISTS sh_history(
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  hold_id uuid NOT NULL REFERENCES sh_holds ON DELETE CASCADE,
  state text NOT NULL, recorded timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sh_history_hold ON sh_history(hold_id);
CREATE INDEX IF NOT EXISTS sh_lookup ON sh_holds(event,seat);
CREATE TABLE IF NOT EXISTS sh_receipts(
  event uuid REFERENCES sh_events ON DELETE CASCADE, key text, fingerprint text NOT NULL,
  status integer, response jsonb, PRIMARY KEY(event,key)
);
