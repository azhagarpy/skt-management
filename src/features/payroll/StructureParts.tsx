import { formatCurrency, formatDate, formatDays } from '../../lib/format'
import type { PayrollItem } from '../../types/api'

/**
 * Which salary structure paid which days of a payroll period. A salary changed
 * inside the cycle pays each part by its own structure; these show the days
 * under each. With one structure there is nothing to split, and the item's
 * structure name stands alone.
 */

const nameOf = (part: PayrollItem['structureParts'][number]): string => part.structureName ?? 'Salary structure'

/** For a table cell: each structure with its days, or the one structure's name. */
export function StructureDaysCell({ item }: { item: PayrollItem }) {
  if (item.structureParts.length <= 1) return <span>{item.salaryStructureName ?? '—'}</span>
  return (
    <span className="stack" style={{ gap: '0.15rem' }}>
      {item.structureParts.map((part) => (
        <span key={part.from} title={`${formatDate(part.from)} to ${formatDate(part.to)}`}>
          {nameOf(part)}: <strong>{formatDays(part.days)}</strong> days
          <span className="subtle"> ({formatDays(part.paidDays)} paid)</span>
        </span>
      ))}
    </span>
  )
}

/** For the payslip detail: each structure's dates, days and what it paid. */
export function StructurePartsList({ item }: { item: PayrollItem }) {
  if (item.structureParts.length <= 1) return null
  return (
    <div style={{ marginBottom: '1.5rem' }}>
      <p className="stat-label">Salary structures this period</p>
      <p className="subtle" style={{ marginBottom: '0.4rem' }}>
        The salary changed during the period, so each structure paid its own days.
      </p>
      <div className="breakdown-list">
        {item.structureParts.map((part) => (
          <div key={part.from} className="breakdown-row">
            <span>
              {nameOf(part)}
              <span className="subtle" style={{ display: 'block' }}>
                {formatDate(part.from)} to {formatDate(part.to)} · {formatDays(part.days)} days, {formatDays(part.paidDays)} paid
              </span>
            </span>
            <span className="numeric">{formatCurrency(part.earnings)}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
