-- Solo para el modo servidor (PostgreSQL real). Ejecutar como superusuario
-- después de las migraciones. La app se conecta como guardian_app, que puede
-- leer y anexar a la auditoría pero NUNCA modificarla ni borrarla, ni siquiera
-- desactivando los triggers (no es dueña de las tablas).
--
--   psql -v app_password="'...'" -f server-roles.sql

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'guardian_app') THEN
    CREATE ROLE guardian_app LOGIN;
  END IF;
END $$;
ALTER ROLE guardian_app PASSWORD :app_password;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM guardian_app;
GRANT USAGE ON SCHEMA public TO guardian_app;
GRANT SELECT, INSERT ON audit_events TO guardian_app;
GRANT USAGE ON SEQUENCE audit_events_seq_seq TO guardian_app;
GRANT SELECT, INSERT, UPDATE ON proposals TO guardian_app;
GRANT SELECT ON guardian_migrations TO guardian_app;
