-- +migrate Up
-- Two changes.
--
-- 1. Plants become a list an administrator manages, like locations. They were
--    a fixed enum (ULTRATECH, ICL). The two existing plants are seeded into the
--    new table for every organization and `employees.plant` keeps holding the
--    plant's code, now as text tied to the table: every employee keeps the
--    plant they had, and renaming a plant's code follows through to them.
--    Job history keeps the code as it was at the time, without a link.
--
-- 2. Resignations. Staff record an employee's resignation letter; the
--    employee's supervisor verifies it, then their manager, then an
--    administrator approves or rejects it. The supervisor sets the notice start
--    and exit dates; the manager, then the administrator, may change them at
--    their own step. Each step, its comment and every date change (old and new
--    value) is kept in resignation_events so the status can be tracked. Who
--    verifies is fixed when the letter is recorded, so a later reassignment
--    does not move a letter that is already on its way.

CREATE TABLE plants (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  UUID NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  name             TEXT NOT NULL,
  code             TEXT NOT NULL,
  address_line1    TEXT,
  city             TEXT,
  state            TEXT,
  description      TEXT,
  is_active        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT plants_org_code_unique UNIQUE (organization_id, code)
);

CREATE INDEX plants_organization_id_idx ON plants (organization_id, is_active);
CREATE TRIGGER plants_set_updated_at BEFORE UPDATE ON plants
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

INSERT INTO plants (organization_id, name, code)
SELECT o.id, p.name, p.code
  FROM organizations o
 CROSS JOIN (VALUES ('Ultratech', 'ULTRATECH'), ('ICL', 'ICL')) AS p (name, code)
ON CONFLICT (organization_id, code) DO NOTHING;

ALTER TABLE employees ALTER COLUMN plant TYPE TEXT USING plant::text;
ALTER TABLE employee_job_history ALTER COLUMN plant TYPE TEXT USING plant::text;
DROP TYPE plant_type;

ALTER TABLE employees
  ADD CONSTRAINT employees_plant_fk FOREIGN KEY (organization_id, plant)
  REFERENCES plants (organization_id, code) ON UPDATE CASCADE ON DELETE RESTRICT;
CREATE INDEX employees_plant_idx ON employees (organization_id, plant);

ALTER TYPE notification_type ADD VALUE IF NOT EXISTS 'RESIGNATION_PENDING';
ALTER TYPE notification_type ADD VALUE IF NOT EXISTS 'RESIGNATION_DECIDED';

CREATE TYPE resignation_status AS ENUM (
  'PENDING_SUPERVISOR',
  'PENDING_MANAGER',
  'PENDING_ADMIN',
  'APPROVED',
  'REJECTED',
  'WITHDRAWN'
);

CREATE TABLE resignations (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id     UUID NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  employee_id         UUID NOT NULL REFERENCES employees (id) ON DELETE CASCADE,
  -- The date written on the letter.
  letter_date         DATE NOT NULL,
  -- The last working day the employee asked for in the letter.
  requested_last_day  DATE,
  -- The dates as the verifiers set them; written to the employee on approval.
  notice_start_date   DATE,
  exit_date           DATE,
  reason              TEXT,
  letter_storage_key  TEXT,
  letter_mime_type    TEXT,
  letter_file_name    TEXT,
  -- The verifiers, fixed when the letter is recorded. NULL means that step is skipped.
  supervisor_id       UUID REFERENCES employees (id) ON DELETE SET NULL,
  manager_id          UUID REFERENCES employees (id) ON DELETE SET NULL,
  status              resignation_status NOT NULL,
  created_by          UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT resignations_last_day_after_letter CHECK (
    (requested_last_day IS NULL OR requested_last_day >= letter_date)
    AND (exit_date IS NULL OR notice_start_date IS NULL OR exit_date >= notice_start_date)
  )
);

-- One letter in progress per employee.
CREATE UNIQUE INDEX resignations_one_open_per_employee ON resignations (employee_id)
  WHERE status IN ('PENDING_SUPERVISOR', 'PENDING_MANAGER', 'PENDING_ADMIN');
CREATE INDEX resignations_org_status_idx ON resignations (organization_id, status, created_at DESC);
CREATE INDEX resignations_supervisor_idx ON resignations (supervisor_id) WHERE status = 'PENDING_SUPERVISOR';
CREATE INDEX resignations_manager_idx ON resignations (manager_id) WHERE status = 'PENDING_MANAGER';
CREATE TRIGGER resignations_set_updated_at BEFORE UPDATE ON resignations
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE resignation_events (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Events written in one transaction share a timestamp; this keeps their order.
  seq             BIGINT GENERATED ALWAYS AS IDENTITY,
  resignation_id  UUID NOT NULL REFERENCES resignations (id) ON DELETE CASCADE,
  -- RECORDED, SUPERVISOR_VERIFIED, MANAGER_VERIFIED, APPROVED, REJECTED, WITHDRAWN,
  -- STEP_SKIPPED, DATES_UPDATED
  action          TEXT NOT NULL,
  -- The step it happened at: SUPERVISOR, MANAGER or ADMIN (NULL for RECORDED and WITHDRAWN).
  stage           TEXT,
  comment         TEXT,
  -- Date changes made with this event: {"exitDate": {"from": "...", "to": "..."}, ...}
  changes         JSONB NOT NULL DEFAULT '{}'::jsonb,
  actor_user_id   UUID REFERENCES users (id) ON DELETE SET NULL,
  actor_name      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX resignation_events_resignation_idx ON resignation_events (resignation_id, seq);

-- +migrate Down
DROP TABLE IF EXISTS resignation_events;
DROP TABLE IF EXISTS resignations;
DROP TYPE IF EXISTS resignation_status;
DELETE FROM notifications WHERE type IN ('RESIGNATION_PENDING', 'RESIGNATION_DECIDED');

ALTER TABLE employees DROP CONSTRAINT IF EXISTS employees_plant_fk;
DROP INDEX IF EXISTS employees_plant_idx;
CREATE TYPE plant_type AS ENUM ('ULTRATECH', 'ICL');
-- A plant added after the Up has no enum value; those employees lose it.
UPDATE employees SET plant = NULL WHERE plant IS NOT NULL AND plant NOT IN ('ULTRATECH', 'ICL');
UPDATE employee_job_history SET plant = NULL WHERE plant IS NOT NULL AND plant NOT IN ('ULTRATECH', 'ICL');
ALTER TABLE employees ALTER COLUMN plant TYPE plant_type USING plant::plant_type;
ALTER TABLE employee_job_history ALTER COLUMN plant TYPE plant_type USING plant::plant_type;
DROP TABLE IF EXISTS plants;
