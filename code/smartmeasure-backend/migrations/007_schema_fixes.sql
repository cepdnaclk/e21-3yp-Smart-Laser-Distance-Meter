-- Migration 007: Bring databases created before 001_base_schema.sql up to date.
-- Safe to re-run, and a no-op on databases built from the current 001.
--   psql "$DATABASE_URL" -f migrations/007_schema_fixes.sql
--
-- REQUIRED before deploying the matching backend: /sync/upload now uses
-- INSERT ... ON CONFLICT (user_id, local_id), which needs the unique index below.

BEGIN;

-- 1. Timestamps: TIMESTAMP -> TIMESTAMPTZ. Existing values were written by NOW()
--    in the database session's zone, which is UTC on RDS and Railway.
--    Only columns that are still TIMESTAMP are converted, so re-running is safe.
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND data_type = 'timestamp without time zone'
      AND (table_name, column_name) IN (
        ('users', 'created_at'),
        ('projects', 'created_at'),
        ('projects', 'updated_at'),
        ('project_collaborators', 'joined_at'),
        ('project_presence', 'last_seen_at'))
  LOOP
    EXECUTE format(
      'ALTER TABLE %I ALTER COLUMN %I TYPE TIMESTAMPTZ USING %I AT TIME ZONE ''UTC''',
      c.table_name, c.column_name, c.column_name);
  END LOOP;
END $$;

-- 2. One cloud project per (user, local project). Fails with a clear error if
--    duplicates already exist: find them with
--      SELECT user_id, local_id, array_agg(id) FROM projects
--      WHERE local_id IS NOT NULL GROUP BY 1, 2 HAVING count(*) > 1;
--    and delete the extra copies, then re-run this migration.
DROP INDEX IF EXISTS idx_projects_user;
CREATE UNIQUE INDEX IF NOT EXISTS uq_projects_user_local ON projects (user_id, local_id);

-- 3. Deleting a project must also delete its furniture. Migration 005 created
--    this foreign key without ON DELETE CASCADE.
ALTER TABLE furniture_items
  DROP CONSTRAINT IF EXISTS furniture_items_project_id_fkey,
  ADD  CONSTRAINT furniture_items_project_id_fkey
       FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE;

-- 4. Lookup indexes for upload/download.
CREATE INDEX IF NOT EXISTS idx_shapes_project        ON shapes (project_id);
CREATE INDEX IF NOT EXISTS idx_shape_points_shape    ON shape_points (shape_id);
CREATE INDEX IF NOT EXISTS idx_wall_real_mm_shape    ON wall_real_mm (shape_id);
CREATE INDEX IF NOT EXISTS idx_wall_angles_shape     ON wall_angles (shape_id);
CREATE INDEX IF NOT EXISTS idx_wall_lengths_shape    ON wall_lengths (shape_id);
CREATE INDEX IF NOT EXISTS idx_room_objects_project  ON room_objects (project_id);
CREATE INDEX IF NOT EXISTS idx_furniture_project     ON furniture_items (project_id);

COMMIT;
