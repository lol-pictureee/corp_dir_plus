BEGIN;
DROP TABLE favorites, biometric_processing_events, biometric_consents, audit_logs, sessions, users;
ALTER TABLE departments DROP CONSTRAINT departments_manager_id_fkey;
DROP TABLE employees, positions, departments;
COMMIT;
