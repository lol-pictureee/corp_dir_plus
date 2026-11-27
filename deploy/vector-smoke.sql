BEGIN;
CREATE TEMP TABLE vector_fixture (id integer PRIMARY KEY, v vector(128), model text, allowed boolean);
INSERT INTO vector_fixture VALUES
  (1, (ARRAY[1.0,0.0] || array_fill(0.0,ARRAY[126]))::vector, 'v1', true),
  (2, (ARRAY[0.8,0.6] || array_fill(0.0,ARRAY[126]))::vector, 'v1', true),
  (3, (ARRAY[1.0,0.0] || array_fill(0.0,ARRAY[126]))::vector, 'v0', true),
  (4, (ARRAY[1.0,0.0] || array_fill(0.0,ARRAY[126]))::vector, 'v1', false),
  (5, (ARRAY[0.0,1.0] || array_fill(0.0,ARRAY[126]))::vector, 'v1', true);
DO $$
DECLARE
  got integer[];
  scores numeric[];
BEGIN
  SELECT array_agg(id ORDER BY sim DESC,id), array_agg(round((sim*100)::numeric,2) ORDER BY sim DESC,id)
  INTO got,scores
  FROM (
    SELECT id,greatest(0,least(1,1-(v <=> (SELECT v FROM vector_fixture WHERE id=1)))) AS sim
    FROM vector_fixture WHERE model='v1' AND allowed
  ) scored
  WHERE sim>=0.50;
  IF got IS DISTINCT FROM ARRAY[1,2] OR scores IS DISTINCT FROM ARRAY[100.00,80.00]::numeric[] THEN
    RAISE EXCEPTION 'Unexpected cosine order or scores';
  END IF;
END $$;
ROLLBACK;
