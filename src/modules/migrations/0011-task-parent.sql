-- A subtask stores its parent's id in data.parentId. The board counts subtasks per listed task and reads them per task.
CREATE INDEX IF NOT EXISTS pact_tasks_parent ON pact.tasks((data->>'parentId')) WHERE data->>'parentId' IS NOT NULL;
