-- +migrate Up
-- A payroll item records which salary structure paid which days of the
-- period: one part normally, two or more when the employee's salary
-- assignment changed inside the cycle. Each part is
--   { from, to, structureId, structureName, salaryBasis, days, paidDays, earnings }
-- and the payslip and the run show the days under each. Items calculated
-- before this keep an empty list: one structure, the item's own.

ALTER TABLE payroll_items ADD COLUMN structure_parts JSONB NOT NULL DEFAULT '[]'::jsonb;

-- +migrate Down
ALTER TABLE payroll_items DROP COLUMN structure_parts;
