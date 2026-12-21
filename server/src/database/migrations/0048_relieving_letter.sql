-- +migrate Up
-- The relieving letter is a document every employee must provide. A No
-- Objection Certificate or an Experience Certificate is issued only once it is
-- on file and verified.
ALTER TYPE document_category ADD VALUE IF NOT EXISTS 'RELIEVING_LETTER';

-- +migrate Down
-- PostgreSQL cannot remove a value from an enum; the letters are kept as
-- ordinary documents and the (unused) label stays.
UPDATE employee_documents SET category = 'OTHER' WHERE category = 'RELIEVING_LETTER';
