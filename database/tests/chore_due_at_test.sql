BEGIN;
-- a list in the demo household
INSERT INTO chore_lists (id, household_id, title) VALUES
('20000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', 'House chores');

-- a chore without a due time: due_at is NULL, created_at is filled in
INSERT INTO chore_items (list_id, body) VALUES ('20000000-0000-0000-0000-000000000002', 'Sweep');
DO $$ BEGIN
  IF (SELECT due_at FROM chore_items WHERE body = 'Sweep') IS NOT NULL THEN
    RAISE EXCEPTION 'FAIL: a chore without a due time should have due_at NULL';
  END IF;
  IF (SELECT created_at FROM chore_items WHERE body = 'Sweep') IS NULL THEN
    RAISE EXCEPTION 'FAIL: created_at should be filled in';
  END IF;
END $$;

-- a chore with a due time keeps the exact moment, whatever time zone it was written in
INSERT INTO chore_items (list_id, body, due_at)
VALUES ('20000000-0000-0000-0000-000000000002', 'Trash', '2026-11-21T10:00:00-08:00');
DO $$ BEGIN
  IF (SELECT due_at FROM chore_items WHERE body = 'Trash') <> '2026-11-21T18:00:00Z'::timestamptz THEN
    RAISE EXCEPTION 'FAIL: due_at should keep the exact moment';
  END IF;
END $$;

-- checking it off leaves the due time alone
UPDATE chore_items SET is_done = true, done_at = now() WHERE body = 'Trash';
DO $$ BEGIN
  IF (SELECT due_at FROM chore_items WHERE body = 'Trash') IS NULL THEN
    RAISE EXCEPTION 'FAIL: checking a chore off should keep its due time';
  END IF;
END $$;
ROLLBACK;
