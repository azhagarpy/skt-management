-- +migrate Up
-- A resignation letter uploaded as an employee document starts the
-- resignation: the supervisor sets the notice and exit dates and verifies it,
-- then the manager, then an administrator. The document is not verified on its
-- own; it takes the outcome of that resignation. `document_id` links the two.
ALTER TYPE document_category ADD VALUE IF NOT EXISTS 'RESIGNATION_LETTER';

ALTER TABLE resignations
  ADD COLUMN document_id UUID REFERENCES employee_documents (id) ON DELETE SET NULL;
CREATE INDEX resignations_document_idx ON resignations (document_id);

-- +migrate Down
ALTER TABLE resignations DROP COLUMN IF EXISTS document_id;
-- PostgreSQL cannot remove a value from an enum; the letters are kept as
-- ordinary documents and the (unused) label stays.
UPDATE employee_documents SET category = 'OTHER' WHERE category = 'RESIGNATION_LETTER';
