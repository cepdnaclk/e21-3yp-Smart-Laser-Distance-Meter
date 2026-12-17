-- Migration 001: Base schema (users, projects, sketch geometry, collaborators).
-- Reconstructed from the queries in src/routes/*.js. Safe to run on an empty
-- database; every statement uses IF NOT EXISTS, so re-running is harmless.
-- All timestamps are TIMESTAMPTZ so they read back correctly whatever time
-- zone the Node server runs in (projects.updated_at drives sync conflicts).
-- Run migrations in order:
--   psql "$DATABASE_URL" -f migrations/001_base_schema.sql
--   psql "$DATABASE_URL" -f migrations/003_project_presence.sql   ... up to 007

CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS projects (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  local_id    INTEGER,
  invite_code TEXT UNIQUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Unique: /sync/upload relies on it (INSERT ... ON CONFLICT) so two uploads
-- of the same local project at once cannot create two cloud copies.
CREATE UNIQUE INDEX IF NOT EXISTS uq_projects_user_local ON projects (user_id, local_id);

CREATE TABLE IF NOT EXISTS shapes (
  id          SERIAL PRIMARY KEY,
  project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  shape_index INTEGER NOT NULL DEFAULT 0,
  is_closed   BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX IF NOT EXISTS idx_shapes_project ON shapes (project_id);

CREATE TABLE IF NOT EXISTS shape_points (
  id          SERIAL PRIMARY KEY,
  shape_id    INTEGER NOT NULL REFERENCES shapes(id) ON DELETE CASCADE,
  order_index INTEGER NOT NULL,
  x           DOUBLE PRECISION NOT NULL,
  y           DOUBLE PRECISION NOT NULL
);

CREATE TABLE IF NOT EXISTS wall_real_mm (
  id         SERIAL PRIMARY KEY,
  shape_id   INTEGER NOT NULL REFERENCES shapes(id) ON DELETE CASCADE,
  wall_index INTEGER NOT NULL,
  real_mm    DOUBLE PRECISION NOT NULL
);

CREATE TABLE IF NOT EXISTS wall_angles (
  id          SERIAL PRIMARY KEY,
  shape_id    INTEGER NOT NULL REFERENCES shapes(id) ON DELETE CASCADE,
  order_index INTEGER NOT NULL,
  angle       DOUBLE PRECISION NOT NULL
);

CREATE TABLE IF NOT EXISTS wall_lengths (
  id          SERIAL PRIMARY KEY,
  shape_id    INTEGER NOT NULL REFERENCES shapes(id) ON DELETE CASCADE,
  order_index INTEGER NOT NULL,
  length      DOUBLE PRECISION NOT NULL
);

-- Doors and windows. shape_index is also added by 004 (no-op if present).
CREATE TABLE IF NOT EXISTS room_objects (
  id             SERIAL PRIMARY KEY,
  project_id     INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  object_id      TEXT NOT NULL,
  type           TEXT NOT NULL,
  wall_index     INTEGER NOT NULL,
  position_along DOUBLE PRECISION NOT NULL,
  width_mm       DOUBLE PRECISION NOT NULL,
  height_mm      DOUBLE PRECISION NOT NULL,
  elevation_mm   DOUBLE PRECISION NOT NULL DEFAULT 0,
  shape_index    INTEGER NOT NULL DEFAULT 0
);

-- can_edit is also added by 006 (no-op if present).
CREATE TABLE IF NOT EXISTS project_collaborators (
  id         SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id)    ON DELETE CASCADE,
  role       TEXT NOT NULL DEFAULT 'editor',
  status     TEXT NOT NULL DEFAULT 'pending',
  can_edit   BOOLEAN NOT NULL DEFAULT FALSE,
  joined_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (project_id, user_id)
);

-- Created here with ON DELETE CASCADE so deleting a project that has
-- furniture works; migration 005 then becomes a no-op.
CREATE TABLE IF NOT EXISTS furniture_items (
  id            SERIAL PRIMARY KEY,
  project_id    INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  shape_index   INTEGER NOT NULL DEFAULT 0,
  furniture_id  TEXT NOT NULL,
  type          TEXT NOT NULL,
  position_x    DOUBLE PRECISION NOT NULL,
  position_y    DOUBLE PRECISION NOT NULL,
  rotation_deg  DOUBLE PRECISION NOT NULL DEFAULT 0,
  width_mm      DOUBLE PRECISION NOT NULL,
  depth_mm      DOUBLE PRECISION NOT NULL
);

-- Created here so last_seen_at is TIMESTAMPTZ; migration 003 then becomes a no-op.
CREATE TABLE IF NOT EXISTS project_presence (
  project_id   INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id      INTEGER NOT NULL REFERENCES users(id)    ON DELETE CASCADE,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (project_id, user_id)
);

-- Lookup indexes for upload/download (child rows are fetched by parent id).
CREATE INDEX IF NOT EXISTS idx_shape_points_shape    ON shape_points (shape_id);
CREATE INDEX IF NOT EXISTS idx_wall_real_mm_shape    ON wall_real_mm (shape_id);
CREATE INDEX IF NOT EXISTS idx_wall_angles_shape     ON wall_angles (shape_id);
CREATE INDEX IF NOT EXISTS idx_wall_lengths_shape    ON wall_lengths (shape_id);
CREATE INDEX IF NOT EXISTS idx_room_objects_project  ON room_objects (project_id);
CREATE INDEX IF NOT EXISTS idx_furniture_project     ON furniture_items (project_id);
