-- Chores can have a due date and time, so the app can show "Due Fri 6:00 PM" and, later,
-- push notifications can remind people. NULL means the chore has no due time.
-- (When a chore was added is already stored in chore_items.created_at.)

ALTER TABLE chore_items ADD COLUMN due_at timestamptz;
