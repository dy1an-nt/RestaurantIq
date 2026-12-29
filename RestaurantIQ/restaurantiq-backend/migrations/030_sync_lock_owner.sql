-- 030_sync_lock_owner.sql
-- Record which attempt holds a sync lock.
--
-- A lock older than the stale window can be taken over. Without an owner, the
-- attempt that lost it would still clear locked_at when it finished, freeing the
-- lock under the new holder and letting a third sync start alongside it.
-- acquireLock now writes a fresh token here and releaseLock only matches a row
-- that still carries it.
--
-- Deploy order
-- ------------
-- Apply before deploying the backend that writes the column.
--
-- Rollback
-- --------
-- Deploy the previous backend first, then:
--   ALTER TABLE integration_sync_status DROP COLUMN IF EXISTS locked_by;
--
-- Idempotent.

BEGIN;

ALTER TABLE integration_sync_status
  ADD COLUMN IF NOT EXISTS locked_by UUID;

COMMIT;
