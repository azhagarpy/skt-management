-- +migrate Up
-- Labour Welfare Fund is deducted only from someone present at least one day
-- of the payroll month it is set for. Payroll records here whether it took the
-- employee's share: NULL until that month is calculated, FALSE for one who was
-- not present (nothing is owed or remitted for them that year).

ALTER TABLE lwf_contributions ADD COLUMN deducted BOOLEAN;

-- What payroll has already taken.
UPDATE lwf_contributions l
   SET deducted = TRUE
 WHERE EXISTS (SELECT 1 FROM payroll_item_components c
                WHERE c.reference_id = l.id AND c.component_code = 'LWF_EMPLOYEE');

-- +migrate Down
ALTER TABLE lwf_contributions DROP COLUMN deducted;
