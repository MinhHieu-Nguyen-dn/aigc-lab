-- Lease owner tokens: release and commit are compare-and-set on the token, so an executor
-- whose lease expired can no longer release a newer holder's lease or overwrite its result.
ALTER TABLE run_results ADD COLUMN lease_token TEXT;
ALTER TABLE translation_jobs ADD COLUMN lease_token TEXT;
