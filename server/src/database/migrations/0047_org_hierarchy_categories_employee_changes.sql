-- +migrate Up
-- Three changes to how employees are organised and edited.
--
-- 1. The organization is a hierarchy: a department holds sections
--    (designations.department_id, which already exists), and a section holds
--    locations. locations.section_id is nullable so the locations already on
--    file keep working until someone places them under a section.
--
-- 2. Employee category: a list an administrator manages (like supply types),
--    printed as the Designation on the Letter of Appointment.
--
-- 3. Employee change requests. A supervisor or manager fills in an employee's
--    empty details directly, but a detail that already has a value is changed
--    only by an administrator: the supervisor asks here, and the change is
--    written when an administrator approves it. `changes` holds the requested
--    fields as the update API takes them; `previous` what they were when asked,
--    so the reviewer sees what was asked against.

ALTER TABLE locations
  ADD COLUMN section_id UUID REFERENCES designations (id) ON DELETE SET NULL;
CREATE INDEX locations_section_id_idx ON locations (section_id);

CREATE TABLE employee_categories (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  UUID NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  name             TEXT NOT NULL,
  code             TEXT NOT NULL,
  description      TEXT,
  display_order    INTEGER NOT NULL DEFAULT 0,
  is_active        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT employee_categories_org_code_unique UNIQUE (organization_id, code)
);

CREATE INDEX employee_categories_organization_id_idx ON employee_categories (organization_id, is_active);
CREATE TRIGGER employee_categories_set_updated_at BEFORE UPDATE ON employee_categories
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE employees
  ADD COLUMN category_id UUID REFERENCES employee_categories (id) ON DELETE RESTRICT;
CREATE INDEX employees_category_id_idx ON employees (category_id);

ALTER TYPE notification_type ADD VALUE IF NOT EXISTS 'EMPLOYEE_CHANGE_REQUESTED';
ALTER TYPE notification_type ADD VALUE IF NOT EXISTS 'EMPLOYEE_CHANGE_REVIEWED';

CREATE TYPE employee_change_request_status AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

CREATE TABLE employee_change_requests (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  UUID NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  employee_id      UUID NOT NULL REFERENCES employees (id) ON DELETE CASCADE,
  changes          JSONB NOT NULL,
  previous         JSONB NOT NULL DEFAULT '{}'::jsonb,
  reason           TEXT,
  status           employee_change_request_status NOT NULL DEFAULT 'PENDING',
  requested_by     UUID REFERENCES users (id) ON DELETE SET NULL,
  reviewed_by      UUID REFERENCES users (id) ON DELETE SET NULL,
  reviewed_at      TIMESTAMPTZ,
  review_note      TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX employee_change_requests_org_status
  ON employee_change_requests (organization_id, status, created_at DESC);
CREATE INDEX employee_change_requests_employee
  ON employee_change_requests (employee_id);
CREATE TRIGGER employee_change_requests_set_updated_at BEFORE UPDATE ON employee_change_requests
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- +migrate Down
DROP TABLE IF EXISTS employee_change_requests;
DROP TYPE IF EXISTS employee_change_request_status;
DELETE FROM notifications WHERE type IN ('EMPLOYEE_CHANGE_REQUESTED', 'EMPLOYEE_CHANGE_REVIEWED');
ALTER TABLE employees DROP COLUMN IF EXISTS category_id;
DROP TABLE IF EXISTS employee_categories;
ALTER TABLE locations DROP COLUMN IF EXISTS section_id;
