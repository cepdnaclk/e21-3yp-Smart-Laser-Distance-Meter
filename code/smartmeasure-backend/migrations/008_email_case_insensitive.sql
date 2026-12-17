-- Migration 008: Make email addresses case-insensitive.
-- "Alice@x.com" and "alice@x.com" become the same account. Safe to re-run.
--   psql "$DATABASE_URL" -f migrations/008_email_case_insensitive.sql
--
-- If this stops with a unique-violation error, the database already holds the
-- same email in two letter cases. List them with
--   SELECT lower(email), array_agg(id ORDER BY id) FROM users
--   GROUP BY 1 HAVING count(*) > 1;
-- merge or delete the extra accounts, then re-run. Until then the backend
-- still works: login picks the account whose password matches.

BEGIN;

UPDATE users SET email = lower(trim(email)) WHERE email <> lower(trim(email));

CREATE UNIQUE INDEX IF NOT EXISTS uq_users_email_lower ON users (lower(email));

COMMIT;
