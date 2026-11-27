-- Guardian: tablas base. Funciona igual en PostgreSQL y en PGlite.

CREATE TABLE IF NOT EXISTS audit_events (
  seq        BIGSERIAL PRIMARY KEY,
  id         UUID NOT NULL UNIQUE,
  ts         TEXT NOT NULL,                 -- ISO exacto usado en el hash
  type       TEXT NOT NULL,
  task_id    TEXT NOT NULL,
  data       JSONB NOT NULL,
  prev_hash  CHAR(64) NOT NULL,
  hash       CHAR(64) NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_events_task_idx ON audit_events (task_id);
CREATE INDEX IF NOT EXISTS audit_events_type_idx ON audit_events (type);

-- La auditoría es de solo anexar: la base de datos rechaza UPDATE, DELETE y TRUNCATE.
CREATE OR REPLACE FUNCTION guardian_audit_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_events es de solo anexar (operación % rechazada)', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_events_no_update ON audit_events;
CREATE TRIGGER audit_events_no_update BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION guardian_audit_immutable();
DROP TRIGGER IF EXISTS audit_events_no_truncate ON audit_events;
CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION guardian_audit_immutable();

-- La cadena de hashes la exige la base: cada evento debe apuntar al último.
CREATE OR REPLACE FUNCTION guardian_audit_chain() RETURNS trigger AS $$
DECLARE last_hash CHAR(64);
BEGIN
  PERFORM pg_advisory_xact_lock(7777);
  SELECT hash INTO last_hash FROM audit_events ORDER BY seq DESC LIMIT 1;
  IF last_hash IS NULL THEN
    last_hash := repeat('0', 64);
  END IF;
  IF NEW.prev_hash <> last_hash THEN
    RAISE EXCEPTION 'cadena de auditoría rota: prev_hash no coincide con el último evento';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_events_chain ON audit_events;
CREATE TRIGGER audit_events_chain BEFORE INSERT ON audit_events
  FOR EACH ROW EXECUTE FUNCTION guardian_audit_chain();

CREATE TABLE IF NOT EXISTS proposals (
  task_id         TEXT PRIMARY KEY,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  task            TEXT NOT NULL,
  proposal        JSONB NOT NULL,
  proposal_hash   CHAR(64) NOT NULL,
  approval_level  TEXT NOT NULL CHECK (approval_level IN ('standard', 'elevated')),
  uncovered_files JSONB NOT NULL DEFAULT '[]',
  controls        JSONB NOT NULL DEFAULT '[]',
  status          TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
  decided_at      TIMESTAMPTZ,
  applied         JSONB,
  rolled_back_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS proposals_status_idx ON proposals (status);
