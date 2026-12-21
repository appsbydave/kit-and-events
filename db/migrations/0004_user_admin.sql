-- Temporary passwords (new users, resets) must be changed at next sign-in.
ALTER TABLE users ADD COLUMN must_change_password boolean NOT NULL DEFAULT false;
