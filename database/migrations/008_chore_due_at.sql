-- Chore deadlines: each chore can have an optional due date and time. NULL means no deadline.
-- IF NOT EXISTS so this applies cleanly even if another branch already added the same column.
ALTER TABLE chore_items ADD COLUMN IF NOT EXISTS due_at timestamptz;
