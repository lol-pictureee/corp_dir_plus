\getenv app_password APP_DB_PASSWORD
\getenv cv_password CV_DB_PASSWORD

BEGIN;
SELECT 'CREATE ROLE directory_app LOGIN' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname='directory_app') \gexec
SELECT 'CREATE ROLE directory_cv LOGIN' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname='directory_cv') \gexec
SELECT format('ALTER ROLE directory_app PASSWORD %L', :'app_password') \gexec
SELECT format('ALTER ROLE directory_cv PASSWORD %L', :'cv_password') \gexec

REVOKE CONNECT, TEMP ON DATABASE directory FROM PUBLIC;
GRANT CONNECT ON DATABASE directory TO directory_app, directory_cv;
GRANT USAGE ON SCHEMA public TO directory_app, directory_cv;
REVOKE ALL ON TABLE employees, departments, positions, users, sessions,
    audit_logs, biometric_consents, biometric_processing_events, favorites FROM directory_app;
GRANT SELECT, INSERT, UPDATE ON TABLE employees, departments, positions, users, biometric_consents TO directory_app;
GRANT SELECT, INSERT ON TABLE audit_logs TO directory_app;
GRANT SELECT, INSERT, DELETE ON TABLE sessions, favorites TO directory_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE biometric_processing_events TO directory_app;
GRANT USAGE ON SEQUENCE audit_logs_id_seq TO directory_app;
GRANT SELECT, INSERT ON TABLE calls, call_invites, call_attendance TO directory_app;
GRANT UPDATE (ended_at) ON calls TO directory_app;
GRANT UPDATE (left_at) ON call_attendance TO directory_app;
GRANT SELECT (id,is_active,department_id,face_embedding,face_embedding_created_at,face_embedding_model_version),
    UPDATE (face_embedding,face_embedding_created_at,face_embedding_model_version) ON employees TO directory_cv;
GRANT SELECT (employee_id,scope,status,expires_at,updated_at) ON biometric_consents TO directory_cv;
COMMIT;
