import { pool, queryOne, queryRows, type Queryable } from '../../database/pool.js'

export interface OrganizationRow {
  id: string
  name: string
  legal_name: string | null
  code: string
  email: string | null
  phone: string | null
  website: string | null
  address_line1: string | null
  address_line2: string | null
  city: string | null
  state: string | null
  country: string
  pincode: string | null
  pf_number: string | null
  esi_number: string | null
  /** LIN of the establishment, printed on the statutory Letter of Appointment. */
  labour_identification_number: string | null
  logo_path: string | null
  logo_mime_type: 'image/png' | 'image/jpeg' | null
  logo_updated_at: Date | null
  theme_color: string
  currency_code: string
  timezone: string
  fiscal_year_start_month: number
  is_active: boolean
}

export interface DepartmentRow {
  id: string
  organization_id: string
  parent_department_id: string | null
  name: string
  code: string
  description: string | null
  head_employee_id: string | null
  is_active: boolean
  employee_count?: string
}

export interface DesignationRow {
  id: string
  organization_id: string
  department_id: string | null
  department_name?: string | null
  name: string
  code: string
  description: string | null
  level: number | null
  is_active: boolean
  employee_count?: string
}

export interface LocationRow {
  id: string
  organization_id: string
  /** The section the location belongs to; the section belongs to a department. */
  section_id: string | null
  section_name?: string | null
  department_id?: string | null
  department_name?: string | null
  name: string
  code: string
  address_line1: string | null
  address_line2: string | null
  city: string | null
  state: string | null
  country: string
  pincode: string | null
  timezone: string | null
  is_active: boolean
  employee_count?: string
}

export interface SettingRow {
  id: string
  category: string
  key: string
  value: unknown
  description: string | null
  updated_at: Date
}

// ---------------------------------------------------------------------------
// Organization
// ---------------------------------------------------------------------------

export async function findOrganization(id: string, db: Queryable = pool): Promise<OrganizationRow | null> {
  return queryOne<OrganizationRow>(db, 'SELECT * FROM organizations WHERE id = $1', [id])
}

/**
 * Builds a partial UPDATE from a map of column -> value, skipping `undefined`.
 * Column names are supplied by the calling repository, never by the client.
 */
export function buildUpdate(
  updates: Record<string, unknown>,
  startIndex: number,
): { assignments: string[]; params: unknown[] } {
  const assignments: string[] = []
  const params: unknown[] = []
  let index = startIndex
  for (const [column, value] of Object.entries(updates)) {
    if (value === undefined) continue
    assignments.push(`${column} = $${index}`)
    params.push(value)
    index += 1
  }
  return { assignments, params }
}

export async function updateOrganization(
  id: string,
  updates: Record<string, unknown>,
  db: Queryable = pool,
): Promise<OrganizationRow | null> {
  const { assignments, params } = buildUpdate(updates, 2)
  if (assignments.length === 0) return findOrganization(id, db)
  return queryOne<OrganizationRow>(
    db,
    `UPDATE organizations SET ${assignments.join(', ')} WHERE id = $1 RETURNING *`,
    [id, ...params],
  )
}

// ---------------------------------------------------------------------------
// Departments
// ---------------------------------------------------------------------------

export async function listDepartments(
  organizationId: string,
  filters: { search?: string; isActive?: boolean; includeCounts?: boolean },
  db: Queryable = pool,
): Promise<DepartmentRow[]> {
  const conditions = ['d.organization_id = $1']
  const params: unknown[] = [organizationId]

  if (filters.search) {
    params.push(`%${filters.search}%`)
    conditions.push(`(d.name ILIKE $${params.length} OR d.code ILIKE $${params.length})`)
  }
  if (filters.isActive !== undefined) {
    params.push(filters.isActive)
    conditions.push(`d.is_active = $${params.length}`)
  }

  const countColumn = filters.includeCounts
    ? `, (SELECT count(*) FROM employees e WHERE e.department_id = d.id AND e.employment_status = 'ACTIVE')::text AS employee_count`
    : ''

  return queryRows<DepartmentRow>(
    db,
    `SELECT d.*${countColumn} FROM departments d WHERE ${conditions.join(' AND ')} ORDER BY d.name ASC`,
    params,
  )
}

export async function findDepartment(
  id: string,
  organizationId: string,
  db: Queryable = pool,
): Promise<DepartmentRow | null> {
  return queryOne<DepartmentRow>(db, 'SELECT * FROM departments WHERE id = $1 AND organization_id = $2', [
    id,
    organizationId,
  ])
}

export async function insertDepartment(
  values: Record<string, unknown>,
  db: Queryable = pool,
): Promise<DepartmentRow> {
  const row = await queryOne<DepartmentRow>(
    db,
    `INSERT INTO departments (organization_id, name, code, description, parent_department_id, head_employee_id, is_active)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [
      values.organization_id,
      values.name,
      values.code,
      values.description ?? null,
      values.parent_department_id ?? null,
      values.head_employee_id ?? null,
      values.is_active ?? true,
    ],
  )
  return row as DepartmentRow
}

export async function updateDepartment(
  id: string,
  organizationId: string,
  updates: Record<string, unknown>,
  db: Queryable = pool,
): Promise<DepartmentRow | null> {
  const { assignments, params } = buildUpdate(updates, 3)
  if (assignments.length === 0) return findDepartment(id, organizationId, db)
  return queryOne<DepartmentRow>(
    db,
    `UPDATE departments SET ${assignments.join(', ')} WHERE id = $1 AND organization_id = $2 RETURNING *`,
    [id, organizationId, ...params],
  )
}

export async function countEmployeesInDepartment(id: string, db: Queryable = pool): Promise<number> {
  const row = await queryOne<{ count: string }>(
    db,
    'SELECT count(*)::text AS count FROM employees WHERE department_id = $1',
    [id],
  )
  return Number(row?.count ?? 0)
}

export async function deleteDepartment(id: string, organizationId: string, db: Queryable = pool): Promise<boolean> {
  const result = await db.query('DELETE FROM departments WHERE id = $1 AND organization_id = $2', [id, organizationId])
  return (result.rowCount ?? 0) > 0
}

// ---------------------------------------------------------------------------
// Designations
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Employee (supply) types
// ---------------------------------------------------------------------------

export interface EmployeeTypeRow {
  id: string
  organization_id: string
  name: string
  code: string
  description: string | null
  overtime_handling: string
  is_active: boolean
  display_order: number
  created_at: Date
  updated_at: Date
  employee_count?: string
}

export async function listEmployeeTypes(
  organizationId: string,
  filters: { search?: string; isActive?: boolean },
  db: Queryable = pool,
): Promise<EmployeeTypeRow[]> {
  const conditions = ['t.organization_id = $1']
  const params: unknown[] = [organizationId]
  if (filters.search) {
    params.push(`%${filters.search}%`)
    conditions.push(`(t.name ILIKE $${params.length} OR t.code ILIKE $${params.length})`)
  }
  if (filters.isActive !== undefined) {
    params.push(filters.isActive)
    conditions.push(`t.is_active = $${params.length}`)
  }
  return queryRows<EmployeeTypeRow>(
    db,
    `SELECT t.*, (SELECT count(*)::text FROM employees e WHERE e.employee_type_id = t.id) AS employee_count
       FROM employee_types t
      WHERE ${conditions.join(' AND ')}
      ORDER BY t.display_order, t.name`,
    params,
  )
}

export async function findEmployeeType(
  id: string,
  organizationId: string,
  db: Queryable = pool,
): Promise<EmployeeTypeRow | null> {
  return queryOne<EmployeeTypeRow>(db, 'SELECT * FROM employee_types WHERE id = $1 AND organization_id = $2', [
    id,
    organizationId,
  ])
}

export async function insertEmployeeType(
  values: Record<string, unknown>,
  db: Queryable = pool,
): Promise<EmployeeTypeRow> {
  const row = await queryOne<EmployeeTypeRow>(
    db,
    `INSERT INTO employee_types (organization_id, name, code, description, overtime_handling, display_order, is_active)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
    [
      values.organization_id,
      values.name,
      values.code,
      values.description ?? null,
      values.overtime_handling,
      values.display_order ?? 0,
      values.is_active ?? true,
    ],
  )
  return row as EmployeeTypeRow
}

export async function updateEmployeeType(
  id: string,
  organizationId: string,
  updates: Record<string, unknown>,
  db: Queryable = pool,
): Promise<EmployeeTypeRow | null> {
  const { assignments, params } = buildUpdate(updates, 3)
  if (assignments.length === 0) return findEmployeeType(id, organizationId, db)
  return queryOne<EmployeeTypeRow>(
    db,
    `UPDATE employee_types SET ${assignments.join(', ')} WHERE id = $1 AND organization_id = $2 RETURNING *`,
    [id, organizationId, ...params],
  )
}

export async function countEmployeesWithType(id: string, db: Queryable = pool): Promise<number> {
  const row = await queryOne<{ count: string }>(
    db,
    'SELECT count(*)::text AS count FROM employees WHERE employee_type_id = $1',
    [id],
  )
  return Number(row?.count ?? 0)
}

export async function deleteEmployeeType(id: string, organizationId: string, db: Queryable = pool): Promise<boolean> {
  const result = await db.query('DELETE FROM employee_types WHERE id = $1 AND organization_id = $2', [id, organizationId])
  return (result.rowCount ?? 0) > 0
}

export async function listDesignations(
  organizationId: string,
  filters: { search?: string; isActive?: boolean; includeCounts?: boolean },
  db: Queryable = pool,
): Promise<DesignationRow[]> {
  const conditions = ['g.organization_id = $1']
  const params: unknown[] = [organizationId]

  if (filters.search) {
    params.push(`%${filters.search}%`)
    conditions.push(`(g.name ILIKE $${params.length} OR g.code ILIKE $${params.length})`)
  }
  if (filters.isActive !== undefined) {
    params.push(filters.isActive)
    conditions.push(`g.is_active = $${params.length}`)
  }

  const countColumn = filters.includeCounts
    ? `, (SELECT count(*) FROM employees e WHERE e.designation_id = g.id AND e.employment_status = 'ACTIVE')::text AS employee_count`
    : ''

  return queryRows<DesignationRow>(
    db,
    `SELECT g.*, d.name AS department_name${countColumn}
       FROM designations g
       LEFT JOIN departments d ON d.id = g.department_id
      WHERE ${conditions.join(' AND ')}
      ORDER BY d.name ASC NULLS LAST, g.name ASC`,
    params,
  )
}

export async function findDesignation(
  id: string,
  organizationId: string,
  db: Queryable = pool,
): Promise<DesignationRow | null> {
  return queryOne<DesignationRow>(
    db,
    `SELECT g.*, d.name AS department_name
       FROM designations g
       LEFT JOIN departments d ON d.id = g.department_id
      WHERE g.id = $1 AND g.organization_id = $2`,
    [id, organizationId],
  )
}

export async function insertDesignation(
  values: Record<string, unknown>,
  db: Queryable = pool,
): Promise<DesignationRow> {
  const row = await queryOne<DesignationRow>(
    db,
    `INSERT INTO designations (organization_id, name, code, description, department_id, level, is_active)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [
      values.organization_id,
      values.name,
      values.code,
      values.description ?? null,
      values.department_id ?? null,
      values.level ?? null,
      values.is_active ?? true,
    ],
  )
  return row as DesignationRow
}

export async function updateDesignation(
  id: string,
  organizationId: string,
  updates: Record<string, unknown>,
  db: Queryable = pool,
): Promise<DesignationRow | null> {
  const { assignments, params } = buildUpdate(updates, 3)
  if (assignments.length === 0) return findDesignation(id, organizationId, db)
  const updated = await queryOne<{ id: string }>(
    db,
    `UPDATE designations SET ${assignments.join(', ')} WHERE id = $1 AND organization_id = $2 RETURNING id`,
    [id, organizationId, ...params],
  )
  return updated ? findDesignation(id, organizationId, db) : null
}

export async function countEmployeesWithDesignation(id: string, db: Queryable = pool): Promise<number> {
  const row = await queryOne<{ count: string }>(
    db,
    'SELECT count(*)::text AS count FROM employees WHERE designation_id = $1',
    [id],
  )
  return Number(row?.count ?? 0)
}

export async function countLocationsInSection(id: string, db: Queryable = pool): Promise<number> {
  const row = await queryOne<{ count: string }>(db, 'SELECT count(*)::text AS count FROM locations WHERE section_id = $1', [id])
  return Number(row?.count ?? 0)
}

export async function countSectionsInDepartment(id: string, db: Queryable = pool): Promise<number> {
  const row = await queryOne<{ count: string }>(db, 'SELECT count(*)::text AS count FROM designations WHERE department_id = $1', [id])
  return Number(row?.count ?? 0)
}

export async function deleteDesignation(id: string, organizationId: string, db: Queryable = pool): Promise<boolean> {
  const result = await db.query('DELETE FROM designations WHERE id = $1 AND organization_id = $2', [id, organizationId])
  return (result.rowCount ?? 0) > 0
}

// ---------------------------------------------------------------------------
// Locations
// ---------------------------------------------------------------------------

export async function listLocations(
  organizationId: string,
  filters: { search?: string; isActive?: boolean; includeCounts?: boolean },
  db: Queryable = pool,
): Promise<LocationRow[]> {
  const conditions = ['l.organization_id = $1']
  const params: unknown[] = [organizationId]

  if (filters.search) {
    params.push(`%${filters.search}%`)
    conditions.push(`(l.name ILIKE $${params.length} OR l.code ILIKE $${params.length} OR l.city ILIKE $${params.length})`)
  }
  if (filters.isActive !== undefined) {
    params.push(filters.isActive)
    conditions.push(`l.is_active = $${params.length}`)
  }

  const countColumn = filters.includeCounts
    ? `, (SELECT count(*) FROM employees e WHERE e.location_id = l.id AND e.employment_status = 'ACTIVE')::text AS employee_count`
    : ''

  return queryRows<LocationRow>(
    db,
    `SELECT l.*, g.name AS section_name, g.department_id, d.name AS department_name${countColumn}
       FROM locations l
       LEFT JOIN designations g ON g.id = l.section_id
       LEFT JOIN departments d ON d.id = g.department_id
      WHERE ${conditions.join(' AND ')}
      ORDER BY d.name ASC NULLS LAST, g.name ASC NULLS LAST, l.name ASC`,
    params,
  )
}

export async function findLocation(
  id: string,
  organizationId: string,
  db: Queryable = pool,
): Promise<LocationRow | null> {
  return queryOne<LocationRow>(
    db,
    `SELECT l.*, g.name AS section_name, g.department_id, d.name AS department_name
       FROM locations l
       LEFT JOIN designations g ON g.id = l.section_id
       LEFT JOIN departments d ON d.id = g.department_id
      WHERE l.id = $1 AND l.organization_id = $2`,
    [id, organizationId],
  )
}

export async function insertLocation(values: Record<string, unknown>, db: Queryable = pool): Promise<LocationRow> {
  const row = await queryOne<LocationRow>(
    db,
    `INSERT INTO locations (organization_id, name, code, address_line1, address_line2, city, state, country, pincode, timezone, is_active, section_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     RETURNING *`,
    [
      values.organization_id,
      values.name,
      values.code,
      values.address_line1 ?? null,
      values.address_line2 ?? null,
      values.city ?? null,
      values.state ?? null,
      values.country ?? 'India',
      values.pincode ?? null,
      values.timezone ?? null,
      values.is_active ?? true,
      values.section_id ?? null,
    ],
  )
  return row as LocationRow
}

export async function updateLocation(
  id: string,
  organizationId: string,
  updates: Record<string, unknown>,
  db: Queryable = pool,
): Promise<LocationRow | null> {
  const { assignments, params } = buildUpdate(updates, 3)
  if (assignments.length === 0) return findLocation(id, organizationId, db)
  const updated = await queryOne<{ id: string }>(
    db,
    `UPDATE locations SET ${assignments.join(', ')} WHERE id = $1 AND organization_id = $2 RETURNING id`,
    [id, organizationId, ...params],
  )
  return updated ? findLocation(id, organizationId, db) : null
}

export async function countEmployeesAtLocation(id: string, db: Queryable = pool): Promise<number> {
  const row = await queryOne<{ count: string }>(
    db,
    'SELECT count(*)::text AS count FROM employees WHERE location_id = $1',
    [id],
  )
  return Number(row?.count ?? 0)
}

export async function deleteLocation(id: string, organizationId: string, db: Queryable = pool): Promise<boolean> {
  const result = await db.query('DELETE FROM locations WHERE id = $1 AND organization_id = $2', [id, organizationId])
  return (result.rowCount ?? 0) > 0
}

// ---------------------------------------------------------------------------
// Plants
// ---------------------------------------------------------------------------

export interface PlantRow {
  id: string
  organization_id: string
  name: string
  code: string
  address_line1: string | null
  city: string | null
  state: string | null
  description: string | null
  is_active: boolean
  employee_count?: string
}

export async function listPlants(
  organizationId: string,
  filters: { search?: string; isActive?: boolean; includeCounts?: boolean },
  db: Queryable = pool,
): Promise<PlantRow[]> {
  const conditions = ['p.organization_id = $1']
  const params: unknown[] = [organizationId]

  if (filters.search) {
    params.push(`%${filters.search}%`)
    conditions.push(`(p.name ILIKE $${params.length} OR p.code ILIKE $${params.length} OR p.city ILIKE $${params.length})`)
  }
  if (filters.isActive !== undefined) {
    params.push(filters.isActive)
    conditions.push(`p.is_active = $${params.length}`)
  }

  const countColumn = filters.includeCounts
    ? `, (SELECT count(*) FROM employees e
           WHERE e.organization_id = p.organization_id AND e.plant = p.code AND e.employment_status = 'ACTIVE')::text AS employee_count`
    : ''

  return queryRows<PlantRow>(
    db,
    `SELECT p.*${countColumn} FROM plants p WHERE ${conditions.join(' AND ')} ORDER BY p.name ASC`,
    params,
  )
}

export async function findPlant(id: string, organizationId: string, db: Queryable = pool): Promise<PlantRow | null> {
  return queryOne<PlantRow>(db, 'SELECT * FROM plants WHERE id = $1 AND organization_id = $2', [id, organizationId])
}

export async function insertPlant(values: Record<string, unknown>, db: Queryable = pool): Promise<PlantRow> {
  const row = await queryOne<PlantRow>(
    db,
    `INSERT INTO plants (organization_id, name, code, address_line1, city, state, description, is_active)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING *`,
    [
      values.organization_id,
      values.name,
      values.code,
      values.address_line1 ?? null,
      values.city ?? null,
      values.state ?? null,
      values.description ?? null,
      values.is_active ?? true,
    ],
  )
  return row as PlantRow
}

export async function updatePlant(
  id: string,
  organizationId: string,
  updates: Record<string, unknown>,
  db: Queryable = pool,
): Promise<PlantRow | null> {
  const { assignments, params } = buildUpdate(updates, 3)
  if (assignments.length === 0) return findPlant(id, organizationId, db)
  return queryOne<PlantRow>(
    db,
    `UPDATE plants SET ${assignments.join(', ')} WHERE id = $1 AND organization_id = $2 RETURNING *`,
    [id, organizationId, ...params],
  )
}

export async function countEmployeesAtPlant(organizationId: string, code: string, db: Queryable = pool): Promise<number> {
  const row = await queryOne<{ count: string }>(
    db,
    'SELECT count(*)::text AS count FROM employees WHERE organization_id = $1 AND plant = $2',
    [organizationId, code],
  )
  return Number(row?.count ?? 0)
}

export async function deletePlant(id: string, organizationId: string, db: Queryable = pool): Promise<boolean> {
  const result = await db.query('DELETE FROM plants WHERE id = $1 AND organization_id = $2', [id, organizationId])
  return (result.rowCount ?? 0) > 0
}

// ---------------------------------------------------------------------------
// Employee categories
// ---------------------------------------------------------------------------

export interface EmployeeCategoryRow {
  id: string
  organization_id: string
  name: string
  code: string
  description: string | null
  display_order: number
  is_active: boolean
  employee_count?: string
}

export async function listEmployeeCategories(
  organizationId: string,
  filters: { search?: string; isActive?: boolean },
  db: Queryable = pool,
): Promise<EmployeeCategoryRow[]> {
  const conditions = ['c.organization_id = $1']
  const params: unknown[] = [organizationId]
  if (filters.search) {
    params.push(`%${filters.search}%`)
    conditions.push(`(c.name ILIKE $${params.length} OR c.code ILIKE $${params.length})`)
  }
  if (filters.isActive !== undefined) {
    params.push(filters.isActive)
    conditions.push(`c.is_active = $${params.length}`)
  }
  return queryRows<EmployeeCategoryRow>(
    db,
    `SELECT c.*, (SELECT count(*)::text FROM employees e WHERE e.category_id = c.id) AS employee_count
       FROM employee_categories c
      WHERE ${conditions.join(' AND ')}
      ORDER BY c.display_order, c.name`,
    params,
  )
}

export async function findEmployeeCategory(
  id: string,
  organizationId: string,
  db: Queryable = pool,
): Promise<EmployeeCategoryRow | null> {
  return queryOne<EmployeeCategoryRow>(db, 'SELECT * FROM employee_categories WHERE id = $1 AND organization_id = $2', [
    id,
    organizationId,
  ])
}

export async function insertEmployeeCategory(
  values: Record<string, unknown>,
  db: Queryable = pool,
): Promise<EmployeeCategoryRow> {
  const row = await queryOne<EmployeeCategoryRow>(
    db,
    `INSERT INTO employee_categories (organization_id, name, code, description, display_order, is_active)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [
      values.organization_id,
      values.name,
      values.code,
      values.description ?? null,
      values.display_order ?? 0,
      values.is_active ?? true,
    ],
  )
  return row as EmployeeCategoryRow
}

export async function updateEmployeeCategory(
  id: string,
  organizationId: string,
  updates: Record<string, unknown>,
  db: Queryable = pool,
): Promise<EmployeeCategoryRow | null> {
  const { assignments, params } = buildUpdate(updates, 3)
  if (assignments.length === 0) return findEmployeeCategory(id, organizationId, db)
  return queryOne<EmployeeCategoryRow>(
    db,
    `UPDATE employee_categories SET ${assignments.join(', ')} WHERE id = $1 AND organization_id = $2 RETURNING *`,
    [id, organizationId, ...params],
  )
}

export async function countEmployeesInCategory(id: string, db: Queryable = pool): Promise<number> {
  const row = await queryOne<{ count: string }>(db, 'SELECT count(*)::text AS count FROM employees WHERE category_id = $1', [id])
  return Number(row?.count ?? 0)
}

export async function deleteEmployeeCategory(id: string, organizationId: string, db: Queryable = pool): Promise<boolean> {
  const result = await db.query('DELETE FROM employee_categories WHERE id = $1 AND organization_id = $2', [id, organizationId])
  return (result.rowCount ?? 0) > 0
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export async function listSettings(
  organizationId: string,
  category: string | undefined,
  db: Queryable = pool,
): Promise<SettingRow[]> {
  const params: unknown[] = [organizationId]
  let clause = 'organization_id = $1'
  if (category) {
    params.push(category)
    clause += ` AND category = $${params.length}`
  }
  return queryRows<SettingRow>(
    db,
    `SELECT id, category, key, value, description, updated_at FROM system_settings WHERE ${clause} ORDER BY category, key`,
    params,
  )
}

export async function upsertSetting(
  params: { organizationId: string; category: string; key: string; value: unknown; description?: string | null; userId: string },
  db: Queryable = pool,
): Promise<SettingRow> {
  const row = await queryOne<SettingRow>(
    db,
    `INSERT INTO system_settings (organization_id, category, key, value, description, updated_by)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6)
     ON CONFLICT (organization_id, category, key)
     DO UPDATE SET value = EXCLUDED.value,
                   description = COALESCE(EXCLUDED.description, system_settings.description),
                   updated_by = EXCLUDED.updated_by
     RETURNING id, category, key, value, description, updated_at`,
    [
      params.organizationId,
      params.category,
      params.key,
      JSON.stringify(params.value ?? null),
      params.description ?? null,
      params.userId,
    ],
  )
  return row as SettingRow
}

export async function getSettingValue<T>(
  organizationId: string,
  category: string,
  key: string,
  fallback: T,
  db: Queryable = pool,
): Promise<T> {
  const row = await queryOne<{ value: T }>(
    db,
    'SELECT value FROM system_settings WHERE organization_id = $1 AND category = $2 AND key = $3',
    [organizationId, category, key],
  )
  return row ? row.value : fallback
}
