BEGIN;
\if :cleanup
DELETE FROM biometric_consents WHERE employee_id IN (
    'd0000000-0000-4000-8000-000000000001','d0000000-0000-4000-8000-000000000002',
    'd0000000-0000-4000-8000-000000000003','d0000000-0000-4000-8000-000000000004'
);
DELETE FROM employees WHERE id IN (
    'd0000000-0000-4000-8000-000000000001','d0000000-0000-4000-8000-000000000002',
    'd0000000-0000-4000-8000-000000000003','d0000000-0000-4000-8000-000000000004'
);
DELETE FROM departments WHERE id='d0000000-0000-4000-8000-000000000005';
DELETE FROM positions WHERE id='d0000000-0000-4000-8000-000000000006';
\else
INSERT INTO departments(id,name) VALUES('d0000000-0000-4000-8000-000000000005','Vector integration fixtures');
INSERT INTO positions(id,title,level) VALUES('d0000000-0000-4000-8000-000000000006','Vector integration fixture',1);
INSERT INTO employees(id,first_name,last_name,email,internal_number,hire_date,department_id,position_id,
                      face_embedding,face_embedding_model_version)
SELECT ('d0000000-0000-4000-8000-00000000000'||n)::uuid, 'Fixture', 'Vector',
       'vector-'||n||'@example.test', '7105', DATE '2025-01-01',
       'd0000000-0000-4000-8000-000000000005','d0000000-0000-4000-8000-000000000006',
       (ARRAY[x,y]||array_fill(0.0,ARRAY[126]))::vector, version
FROM (VALUES (1,0.0,1.0,'integration-v1'),(2,0.8,0.6,'integration-v1'),
             (3,1.0,0.0,'other-version'),(4,1.0,0.0,'integration-v1')) AS fixture(n,x,y,version);
INSERT INTO biometric_consents(employee_id,scope,legal_basis,status,granted_at,expires_at)
SELECT ('d0000000-0000-4000-8000-00000000000'||n)::uuid,'face_search','Synthetic fixture',
       'granted',now(), now()+CASE WHEN n=4 THEN interval '-1 day' ELSE interval '1 day' END
FROM generate_series(1,4) n;
\endif
COMMIT;
