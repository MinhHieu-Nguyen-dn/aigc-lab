-- What a share link was made from, so its content can be edited later: JSON
-- {"tasks":[{"taskId","fields","results":[{"runId","modelKey"}]}]}. NULL for links made before
-- this column existed; their selection is recovered from the frozen snapshot when edited.
ALTER TABLE task_shares ADD COLUMN selection TEXT;
ALTER TABLE project_shares ADD COLUMN selection TEXT;
