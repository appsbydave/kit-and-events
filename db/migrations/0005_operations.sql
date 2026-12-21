-- Phase 3: closing an event with unresolved items needs a written exception, kept on the event.
ALTER TABLE events ADD COLUMN close_exception text;
