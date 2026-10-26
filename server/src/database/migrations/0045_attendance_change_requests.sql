-- +migrate Up
-- Attendance is marked once. Only someone holding `attendance.edit` (a Super
-- Admin, unless granted to another user) changes a day that is already marked;
-- a supervisor or manager who needs one changed asks for it here, and the
-- change is written only when an administrator approves the request.
--
-- `current_status` is what the day was when the request was raised, so the
-- reviewer sees what was asked against even if the day changes afterwards.
-- An employee has at most one open request per day.
--
-- The two notification values are added inside this migration's transaction,
-- which PostgreSQL allows as long as nothing here uses them before it commits.

ALTER TYPE notification_type ADD VALUE IF NOT EXISTS 'ATTENDANCE_CHANGE_REQUESTED';
ALTER TYPE notification_type ADD VALUE IF NOT EXISTS 'ATTENDANCE_CHANGE_REVIEWED';

CREATE TYPE attendance_change_request_status AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

CREATE TABLE attendance_change_requests (
  id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id          UUID NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  employee_id              UUID NOT NULL REFERENCES employees (id) ON DELETE CASCADE,
  attendance_date          DATE NOT NULL,
  current_status           attendance_status,
  requested_status         attendance_status NOT NULL,
  requested_leave_type_id  UUID REFERENCES leave_types (id) ON DELETE SET NULL,
  reason                   TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  status                   attendance_change_request_status NOT NULL DEFAULT 'PENDING',
  requested_by             UUID REFERENCES users (id) ON DELETE SET NULL,
  reviewed_by              UUID REFERENCES users (id) ON DELETE SET NULL,
  reviewed_at              TIMESTAMPTZ,
  review_note              TEXT,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX attendance_change_requests_one_open
  ON attendance_change_requests (employee_id, attendance_date)
  WHERE status = 'PENDING';
CREATE INDEX attendance_change_requests_org_status
  ON attendance_change_requests (organization_id, status, created_at DESC);
CREATE TRIGGER attendance_change_requests_set_updated_at BEFORE UPDATE ON attendance_change_requests
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- +migrate Down
-- PostgreSQL cannot remove a value from an enum; the notifications using them
-- go, and the (unused) labels stay.
DROP TABLE IF EXISTS attendance_change_requests;
DROP TYPE IF EXISTS attendance_change_request_status;
DELETE FROM notifications WHERE type IN ('ATTENDANCE_CHANGE_REQUESTED', 'ATTENDANCE_CHANGE_REVIEWED');
