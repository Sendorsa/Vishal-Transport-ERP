/**
 * Database rows ⇄ the app's TypeScript shapes (src/lib/types.ts), for every business collection, plus row writes.
 * The one place that knows both. Reads use `to_jsonb(row)`, so timestamps keep their exact text (microseconds) —
 * the version token of optimistic concurrency (src/lib/versions.ts) must never pass through `Date`.
 * Generated columns (amounts, totals) are read, never written: the database computes money exactly (D-12).
 */
import type {
  Broker,
  BrokerAllocation,
  Expense,
  ExpenseImportBatch,
  ExpenseMonthLock,
  TyreInvoice,
  TyreInvoiceItem,
  TyreMaster,
  TyrePayment,
  AdBlueVendor,
  AdBlueEntry, AdBluePayment, AdBluePurchase, AuditEvent, AuditReview, CollectionKey, CompanyProfile, Customer, DieselEntry, Driver, CompanyPeriod, DriverPeriod,
  ExpenseCategory, FuelStation, IndustrialSupply, Invoice, MonthLock, Payment, ResolvedDocumentAlert, Settings, StatusPeriod, Tanker, TankerAdjustment, TankerLoad,
  TankerTransfer, Trip, Vehicle, VehicleAssignment, VehicleType,
} from "@/lib/types"
import type { MaintenanceAttachment, MaintenanceInvoice, MaintenanceLine, MaintenanceMaster, MileageAlert } from "@/lib/types"
import { attachmentExt, invoiceTotals as maintenanceTotals } from "@/domain/maintenance"
import type { RequestIdentity } from "@/lib/request-scope"
import { ConflictError } from "@/lib/versions"
import { FIELD_LABEL } from "@/domain/audit"
import { LEGACY_ROLES, ROLES } from "@/lib/permissions"

/** One SQL statement inside the request's transaction. */
export type Sql = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>

type J = Record<string, unknown> & { id: string; created_at: string; updated_at: string }
const rows = async (sql: Sql, from: string, order = "created_at, id") =>
  (await sql<{ j: J }>(`select to_jsonb(t) as j from ${from} t order by ${order}`)).map((r) => r.j)
const str = (v: unknown) => (v == null ? "" : String(v))
const num = (v: unknown) => (v == null ? 0 : Number(v))
const numOrNull = (v: unknown) => (v == null ? null : Number(v))
const dateOrNull = (v: unknown) => (v === "" || v == null ? null : v)
const base = (j: J) => ({ id: j.id, createdAt: j.created_at, updatedAt: j.updated_at })
/** Optional TS fields: present only when set, so an untouched record compares equal after a round trip. */
const opt = <K extends string>(k: K, v: unknown) => (v == null ? {} : ({ [k]: v } as Record<K, unknown>))

/* ------------------------------------------------------------------ status periods (customers, vehicles) */

interface Periods {
  byEntity: Map<string, { ids: string[]; periods: StatusPeriod<string>[] }>
}
async function loadPeriods(sql: Sql, table: string, fk: string): Promise<Periods> {
  const byEntity = new Map<string, { ids: string[]; periods: StatusPeriod<string>[] }>()
  for (const j of await rows(sql, table, `${fk}, start_date`)) {
    const e = byEntity.get(j[fk] as string) ?? { ids: [], periods: [] }
    e.ids.push(j.id)
    e.periods.push({ status: j.status as string, startDate: j.start_date as string, endDate: (j.end_date as string) ?? null })
    byEntity.set(j[fk] as string, e)
  }
  return { byEntity }
}
/**
 * Period history is append-only in meaning, but a same-day undo replaces or removes the last period
 * (domain/status-history appendPeriod). Rows are matched by position: deletes from the end, then updates in order
 * (closing a period before the next opens, so the no-overlap constraint always holds), then inserts.
 */
async function syncPeriods(sql: Sql, table: string, fk: string, entityId: string, ids: string[], before: StatusPeriod<string>[], after: StatusPeriod<string>[]) {
  for (let i = ids.length - 1; i >= after.length; i--) await sql(`delete from ${table} where id = $1`, [ids[i]])
  for (let i = 0; i < Math.min(before.length, after.length); i++)
    if (JSON.stringify(before[i]) !== JSON.stringify(after[i]))
      await sql(`update ${table} set status = $2, start_date = $3, end_date = $4 where id = $1`, [ids[i], after[i].status, after[i].startDate, after[i].endDate])
  for (let i = before.length; i < after.length; i++)
    await sql(`insert into ${table} (${fk}, status, start_date, end_date) values ($1, $2, $3, $4)`, [entityId, after[i].status, after[i].startDate, after[i].endDate])
}

/* ------------------------------------------------------------------ generic row writes */

async function insertRow(sql: Sql, table: string, cols: Record<string, unknown>) {
  const keys = Object.keys(cols)
  await sql(`insert into ${table} (${keys.join(", ")}) values (${keys.map((k, i) => (isJson(cols[k]) ? `$${i + 1}::jsonb` : `$${i + 1}`)).join(", ")})`, keys.map((k) => param(cols[k])))
}
/** Update guarded by the version loaded in this transaction: 0 rows = refused by RLS (month lock / permission) or changed. */
async function updateRow(sql: Sql, table: string, id: string, version: string, cols: Record<string, unknown>) {
  const keys = Object.keys(cols)
  const set = keys.map((k, i) => `${k} = ${isJson(cols[k]) ? `$${i + 3}::jsonb` : `$${i + 3}`}`).join(", ")
  const done = await sql(`update ${table} set ${set} where id = $1 and updated_at = $2::timestamptz returning id`, [id, version, ...keys.map((k) => param(cols[k]))])
  if (!done.length) await refused(sql, table, id, version)
}
async function deleteRow(sql: Sql, table: string, id: string, version: string) {
  const done = await sql(`delete from ${table} where id = $1 and updated_at = $2::timestamptz returning id`, [id, version])
  if (!done.length) await refused(sql, table, id, version)
}
async function refused(sql: Sql, table: string, id: string, version: string): Promise<never> {
  const [row] = await sql<{ v: string }>(`select to_jsonb(t) ->> 'updated_at' as v from ${table} t where id = $1`, [id])
  if (row && row.v !== version) throw new ConflictError()
  throw new Error("The database refused this change (your role or the month lock doesn't allow it). Nothing was saved.")
}
const isJson = (v: unknown) => v !== null && typeof v === "object"
const param = (v: unknown) => (isJson(v) ? JSON.stringify(v) : v === undefined ? null : v)

/* ------------------------------------------------------------------ collection specs */

export interface LoadCtx {
  /** Child rows needed to write a collection (status-period row ids), kept from the load. */
  extras: Map<string, unknown>
}
export interface WriteCtx extends LoadCtx {
  identity: RequestIdentity
  /** Record ids with an audit event in this request. */
  audited?: Set<string>
}

interface Spec<T extends { id: string; updatedAt: string; createdAt: string }> {
  table: string | null
  load(sql: Sql, ctx: LoadCtx): Promise<T[]>
  cols?(t: T): Record<string, unknown>
  /** Child rows on insert / update (pricing, lines, allocations, status periods). */
  afterInsert?(sql: Sql, t: T, ctx: WriteCtx): Promise<void>
  afterUpdate?(sql: Sql, before: T, after: T, ctx: WriteCtx): Promise<void>
  /** Columns that never change after insert (an invoice, a payment's allocations): updates write only these. */
  updatable?: (keyof T)[]
}

const customers: Spec<Customer> = {
  table: "core.customers",
  async load(sql, ctx) {
    const [list, pricing, routes, periods] = [await rows(sql, "core.customers"), await rows(sql, "core.customer_pricing", "customer_id"), await rows(sql, "core.customer_route_rates", "customer_id, line_no"), await loadPeriods(sql, "core.customer_status_periods", "customer_id")]
    ctx.extras.set("customer_periods", periods)
    const price = new Map(pricing.map((p) => [p.customer_id as string, p]))
    return list.map((j) => {
      const p = price.get(j.id)
      return {
        ...base(j), code: str(j.code), shortName: str(j.short_name), logoDataUrl: (j.logo_data_url as string) ?? null, name: str(j.name),
        legalName: str(j.legal_name), companyCode: j.company_code as Customer["companyCode"], businessUnit: ((j.business_unit as string) ?? "STAFF_BUS") as Customer["businessUnit"],
        gstin: str(j.gstin), state: str(j.state), stateCode: str(j.state_code), city: str(j.city), contactName: str(j.contact_name), phone: str(j.phone), email: str(j.email),
        creditDays: num(j.credit_days),
        // A role that can't see pricing (diesel-only readers) gets an empty term sheet; it can't edit customers either.
        pricing: {
          model: ((p?.model as string) ?? "PER_TRIP") as Customer["pricing"]["model"], rate: num(p?.rate), includedKm: num(p?.included_km), extraKmRate: num(p?.extra_km_rate), driverBata: num(p?.driver_bata),
          routes: routes.filter((r) => r.customer_id === j.id).map((r) => ({ route: str(r.route), distanceKm: num(r.distance_km), rate: num(r.rate) })),
        },
        status: j.status as Customer["status"], statusHistory: (periods.byEntity.get(j.id)?.periods ?? []) as Customer["statusHistory"], notes: str(j.notes),
      }
    })
  },
  cols: (c) => ({
    id: c.id, code: c.code, short_name: c.shortName, logo_data_url: c.logoDataUrl ?? null, name: c.name, legal_name: c.legalName ?? "", company_code: c.companyCode,
    business_unit: c.businessUnit ?? null, gstin: c.gstin ?? "", state: c.state ?? "", state_code: c.stateCode ?? "", city: c.city ?? "", contact_name: c.contactName ?? "",
    phone: c.phone ?? "", email: c.email ?? "", credit_days: c.creditDays ?? 0, status: c.status, notes: c.notes ?? "",
  }),
  async afterInsert(sql, c, ctx) {
    await writePricing(sql, c)
    await syncPeriods(sql, "core.customer_status_periods", "customer_id", c.id, [], [], c.statusHistory ?? [])
    void ctx
  },
  async afterUpdate(sql, before, after, ctx) {
    if (JSON.stringify(before.pricing) !== JSON.stringify(after.pricing)) await writePricing(sql, after)
    const p = (ctx.extras.get("customer_periods") as Periods).byEntity.get(after.id)
    await syncPeriods(sql, "core.customer_status_periods", "customer_id", after.id, p?.ids ?? [], before.statusHistory ?? [], after.statusHistory ?? [])
  },
}
async function writePricing(sql: Sql, c: Customer) {
  const p = c.pricing
  await sql(
    `insert into core.customer_pricing (customer_id, model, rate, included_km, extra_km_rate, driver_bata) values ($1, $2, $3, $4, $5, $6)
     on conflict (customer_id) do update set model = excluded.model, rate = excluded.rate, included_km = excluded.included_km, extra_km_rate = excluded.extra_km_rate, driver_bata = excluded.driver_bata`,
    [c.id, p.model, p.rate, p.includedKm, p.extraKmRate, p.driverBata]
  )
  await sql(`delete from core.customer_route_rates where customer_id = $1`, [c.id])
  for (const [i, r] of p.routes.entries())
    await sql(`insert into core.customer_route_rates (customer_id, line_no, route, distance_km, rate) values ($1, $2, $3, $4, $5)`, [c.id, i, r.route, r.distanceKm, r.rate])
}

const vehicles: Spec<Vehicle> = {
  table: "core.vehicles",
  async load(sql, ctx) {
    const periods = await loadPeriods(sql, "core.vehicle_status_periods", "vehicle_id")
    ctx.extras.set("vehicle_periods", periods)
    const drivers = new Map<string, DriverPeriod[]>()
    for (const j of await rows(sql, "core.vehicle_driver_periods", "vehicle_id, start_date, id collate \"C\""))
      drivers.set(j.vehicle_id as string, [...(drivers.get(j.vehicle_id as string) ?? []), { id: j.id, driverId: j.driver_id as string, startDate: j.start_date as string, endDate: (j.end_date as string) ?? null }])
    const companies = new Map<string, CompanyPeriod[]>()
    for (const j of await rows(sql, "core.vehicle_company_periods", "vehicle_id, start_date, id collate \"C\""))
      companies.set(j.vehicle_id as string, [...(companies.get(j.vehicle_id as string) ?? []), { id: j.id, companyCode: j.company_code as CompanyPeriod["companyCode"], startDate: j.start_date as string, endDate: (j.end_date as string) ?? null }])
    const alerts = await loadAlertHistory(sql)
    return (await rows(sql, "core.vehicles")).map((j) => ({
      ...base(j), regNo: str(j.reg_no), companyCode: j.company_code as Vehicle["companyCode"], typeCode: str(j.type_code), make: str(j.make), model: str(j.model),
      year: num(j.year), seats: numOrNull(j.seats), fuelType: j.fuel_type as Vehicle["fuelType"], mileageKmpl: num(j.mileage_kmpl), ownership: j.ownership as Vehicle["ownership"],
      ownerName: (j.owner_name as string) ?? null, status: j.status as Vehicle["status"], statusHistory: (periods.byEntity.get(j.id)?.periods ?? []) as Vehicle["statusHistory"],
      odometerKm: num(j.odometer_km), assignedCustomerId: (j.assigned_customer_id as string) ?? null, defaultDriverId: (j.default_driver_id as string) ?? null,
      insurance: { provider: str(j.insurance_provider), policyNo: str(j.insurance_policy_no), validTill: str(j.insurance_valid_till), premium: num(j.insurance_premium) },
      roadTax: { validTill: str(j.road_tax_valid_till), amount: num(j.road_tax_amount), period: (j.road_tax_period as "QUARTERLY" | "ANNUAL") ?? "ANNUAL" },
      fitnessValidTill: str(j.fitness_valid_till), permitValidTill: str(j.permit_valid_till), pucValidTill: str(j.puc_valid_till), driverPeriods: drivers.get(j.id) ?? [],
      ...opt("companyPeriods", companies.get(j.id)),
      ...opt("documentAlertHistory", alerts.get(j.id)),
      emiAmount: num(j.emi_amount), notes: str(j.notes),
      openingOdometerKm: numOrNull(j.opening_odometer_km), openingOdometerDate: (j.opening_odometer_date as string) ?? null,
    }))
  },
  cols: (v) => ({
    id: v.id, reg_no: v.regNo, company_code: v.companyCode, type_code: v.typeCode || null, make: v.make ?? "", model: v.model ?? "", year: v.year || null, seats: v.seats ?? null,
    fuel_type: v.fuelType, mileage_kmpl: v.mileageKmpl ?? 0, ownership: v.ownership, owner_name: v.ownerName ?? null, status: v.status, odometer_km: v.odometerKm ?? 0,
    assigned_customer_id: v.assignedCustomerId ?? null, default_driver_id: v.defaultDriverId ?? null,
    insurance_provider: v.insurance?.provider ?? "", insurance_policy_no: v.insurance?.policyNo ?? "", insurance_valid_till: dateOrNull(v.insurance?.validTill), insurance_premium: v.insurance?.premium ?? 0,
    road_tax_valid_till: dateOrNull(v.roadTax?.validTill), road_tax_amount: v.roadTax?.amount ?? 0, road_tax_period: v.roadTax?.period ?? "ANNUAL",
    fitness_valid_till: dateOrNull(v.fitnessValidTill), permit_valid_till: dateOrNull(v.permitValidTill), puc_valid_till: dateOrNull(v.pucValidTill), emi_amount: v.emiAmount ?? 0, notes: v.notes ?? "",
    opening_odometer_km: v.openingOdometerKm ?? null, opening_odometer_date: dateOrNull(v.openingOdometerDate),
  }),
  async afterInsert(sql, v) {
    await syncPeriods(sql, "core.vehicle_status_periods", "vehicle_id", v.id, [], [], v.statusHistory ?? [])
    await syncDrivers(sql, v.id, [], v.driverPeriods ?? [])
    await syncCompanyPeriods(sql, v.id, [], v.companyPeriods ?? [])
    await syncAlertHistory(sql, v.id, [], v.documentAlertHistory ?? [])
  },
  async afterUpdate(sql, before, after, ctx) {
    const p = (ctx.extras.get("vehicle_periods") as Periods).byEntity.get(after.id)
    await syncPeriods(sql, "core.vehicle_status_periods", "vehicle_id", after.id, p?.ids ?? [], before.statusHistory ?? [], after.statusHistory ?? [])
    await syncDrivers(sql, after.id, before.driverPeriods ?? [], after.driverPeriods ?? [])
    await syncCompanyPeriods(sql, after.id, before.companyPeriods ?? [], after.companyPeriods ?? [])
    await syncAlertHistory(sql, after.id, before.documentAlertHistory ?? [], after.documentAlertHistory ?? [])
  },
}
/**
 * Resolved document alerts (core.vehicle_document_alerts), per vehicle, oldest first. RLS returns none to a role without
 * vehicles:view. resolved_at is read as millisecond ISO UTC text — the exact string the API wrote.
 */
async function loadAlertHistory(sql: Sql) {
  const byVehicle = new Map<string, ResolvedDocumentAlert[]>()
  const list = await sql<{ id: string; vehicle_id: string; document: ResolvedDocumentAlert["document"]; reg_no: string; expiry_date: string; alert_date: string; new_expiry_date: string | null; resolved_at: string }>(
    `select id, vehicle_id, document, reg_no, expiry_date::text, alert_date::text, new_expiry_date::text,
            to_char(resolved_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as resolved_at
       from core.vehicle_document_alerts order by vehicle_id, resolved_at, id collate "C"`
  )
  for (const r of list)
    byVehicle.set(r.vehicle_id, [...(byVehicle.get(r.vehicle_id) ?? []), { id: r.id, document: r.document, regNo: r.reg_no, expiryDate: r.expiry_date, alertDate: r.alert_date, newExpiryDate: r.new_expiry_date, resolvedAt: r.resolved_at }])
  return byVehicle
}
/**
 * Append-only: new records are inserted; changing or removing a kept one is refused (the table has no update / delete
 * grant). Each row carries the vehicle's updated_at as this save wrote it (vehicle_version): one row per document per
 * save, and the database checks at COMMIT that this save really changed that date (vehicle_document_alert_guard).
 */
async function syncAlertHistory(sql: Sql, vehicleId: string, before: ResolvedDocumentAlert[], after: ResolvedDocumentAlert[]) {
  const now = new Map(after.map((r) => [r.id, JSON.stringify(r)]))
  if (before.some((r) => now.get(r.id) !== JSON.stringify(r))) throw new Error("Resolved document alerts are kept as history and can't be changed or removed. Nothing was saved.")
  const was = new Set(before.map((r) => r.id))
  for (const r of after.filter((x) => !was.has(x.id)))
    await sql(
      `insert into core.vehicle_document_alerts (id, vehicle_id, document, reg_no, expiry_date, alert_date, new_expiry_date, resolved_at, vehicle_version)
       values ($1, $2, $3, $4, $5, $6, $7, $8, (select updated_at from core.vehicles where id = $2))`,
      [r.id, vehicleId, r.document, r.regNo, r.expiryDate, r.alertDate, r.newExpiryDate, r.resolvedAt]
    )
}
/**
 * The vehicle's driver periods (core.vehicle_driver_periods), matched by id: removed ones deleted, changed ones updated
 * (a period closes before another opens), new ones inserted. A change RLS refuses (0 rows) is never silent.
 */
async function syncDrivers(sql: Sql, vehicleId: string, before: DriverPeriod[], after: DriverPeriod[]) {
  const refused = () => {
    throw new Error("The database refused this change (your role or the month lock doesn't allow it). Nothing was saved.")
  }
  const was = new Map(before.map((p) => [p.id, p]))
  const now = new Set(after.map((p) => p.id))
  for (const p of before.filter((x) => !now.has(x.id)))
    if (!(await sql(`delete from core.vehicle_driver_periods where id = $1 returning id`, [p.id])).length) refused()
  for (const p of after.filter((x) => was.has(x.id) && JSON.stringify(was.get(x.id)) !== JSON.stringify(x)))
    if (!(await sql(`update core.vehicle_driver_periods set driver_id = $2, start_date = $3, end_date = $4 where id = $1 returning id`, [p.id, p.driverId, p.startDate, p.endDate])).length) refused()
  for (const p of after.filter((x) => !was.has(x.id)))
    await sql(`insert into core.vehicle_driver_periods (id, vehicle_id, driver_id, start_date, end_date) values ($1, $2, $3, $4, $5)`, [p.id, vehicleId, p.driverId, p.startDate, p.endDate])
}

/**
 * The vehicle's company history (core.vehicle_company_periods, owner 27 Nov 2026), matched by id: the open period is
 * closed or a same-day change replaced (update), a same-day undo removes the newest (delete), new ones inserted. History
 * older than that is never changed (the database refuses it). A change RLS refuses (0 rows) is never silent.
 */
async function syncCompanyPeriods(sql: Sql, vehicleId: string, before: CompanyPeriod[], after: CompanyPeriod[]) {
  const refused = () => {
    throw new Error("The database refused this change (your role doesn't allow changing this vehicle's company history). Nothing was saved.")
  }
  const was = new Map(before.map((p) => [p.id, p]))
  const now = new Set(after.map((p) => p.id))
  for (const p of before.filter((x) => !now.has(x.id)))
    if (!(await sql(`delete from core.vehicle_company_periods where id = $1 returning id`, [p.id])).length) refused()
  for (const p of after.filter((x) => was.has(x.id) && JSON.stringify(was.get(x.id)) !== JSON.stringify(x)))
    if (!(await sql(`update core.vehicle_company_periods set company_code = $2, start_date = $3, end_date = $4 where id = $1 returning id`, [p.id, p.companyCode, p.startDate, p.endDate])).length) refused()
  for (const p of after.filter((x) => !was.has(x.id)))
    await sql(`insert into core.vehicle_company_periods (id, vehicle_id, company_code, start_date, end_date) values ($1, $2, $3, $4, $5)`, [p.id, vehicleId, p.companyCode, p.startDate, p.endDate])
}

const drivers: Spec<Driver> = {
  table: "core.drivers",
  load: async (sql) =>
    (await rows(sql, "core.drivers")).map((j) => ({
      ...base(j), name: str(j.name), fatherName: str(j.father_name), dateOfBirth: str(j.date_of_birth), address: str(j.address), phone: str(j.phone),
      licenseNo: str(j.license_no), licenseValidTill: str(j.license_valid_till), companyCode: (j.company_code as Driver["companyCode"]) ?? null, status: j.status as Driver["status"],
    })),
  cols: (d) => ({
    id: d.id, name: d.name, father_name: d.fatherName ?? "", date_of_birth: dateOrNull(d.dateOfBirth), address: d.address ?? "", phone: d.phone ?? "",
    license_no: d.licenseNo ?? "", license_valid_till: dateOrNull(d.licenseValidTill), company_code: d.companyCode ?? null, status: d.status,
  }),
}

const assignmentRow = (j: J): VehicleAssignment => ({ ...base(j), vehicleId: j.vehicle_id as string, customerId: (j.customer_id as string) ?? null, startDate: j.start_date as string, endDate: (j.end_date as string) ?? null, status: j.status as VehicleAssignment["status"] })
const dieselRow = (j: J): DieselEntry => ({
  ...base(j), companyCode: j.company_code as DieselEntry["companyCode"], date: j.date as string, vehicleId: j.vehicle_id as string, customerId: (j.customer_id as string) ?? null,
  vendorId: j.station_id as string, litres: num(j.litres), rate: num(j.rate), amount: num(j.amount), odometerKm: numOrNull(j.odometer_km), billNo: str(j.bill_no),
  paymentMode: j.payment_mode as DieselEntry["paymentMode"], notes: str(j.notes), ...opt("tankerId", j.tanker_id),
})

const assignments: Spec<VehicleAssignment> = {
  table: "core.vehicle_assignments",
  load: async (sql) => (await rows(sql, "core.vehicle_assignments", "vehicle_id, start_date")).map(assignmentRow),
  cols: (a) => ({ id: a.id, vehicle_id: a.vehicleId, customer_id: a.customerId, start_date: a.startDate, end_date: a.endDate, status: a.status }),
}

const monthLocks: Spec<MonthLock> = {
  table: "core.month_locks",
  load: async (sql) => (await rows(sql, "core.month_locks")).map((j) => ({ ...base(j), month: str(j.month), state: j.state as MonthLock["state"], changedBy: j.changed_by_role as MonthLock["changedBy"] })),
  cols: (m) => ({ id: m.id, month: m.month, state: m.state, changed_by_role: m.changedBy }),
}

const fuelStations: Spec<FuelStation> = {
  table: "fuel.fuel_stations",
  load: async (sql) =>
    (await rows(sql, "fuel.fuel_stations")).map((j) => ({
      ...base(j), name: str(j.name), location: str(j.location), isInterCompany: !!j.is_inter_company, creditDays: num(j.credit_days), status: j.status as FuelStation["status"],
      ...opt("isTanker", j.is_tanker_source ? true : null), ...opt("openingBalance", numOrNull(j.opening_balance)), ...opt("openingBalanceDate", j.opening_balance_date),
    })),
  // is_tanker_source is never written: only dv_tanker (seeded by migration) has it.
  cols: (s) => ({ id: s.id, name: s.name, location: s.location ?? "", is_inter_company: !!s.isInterCompany, credit_days: s.creditDays ?? 30, status: s.status, opening_balance: s.openingBalance || null, opening_balance_date: s.openingBalance ? s.openingBalanceDate : null }),
}

const tankers: Spec<Tanker> = {
  table: "fuel.tankers",
  load: async (sql) => (await rows(sql, "fuel.tankers")).map((j) => ({ ...base(j), name: str(j.name), regNo: str(j.reg_no), vehicleId: (j.vehicle_id as string) ?? null, capacityLitres: numOrNull(j.capacity_litres), status: j.status as Tanker["status"], notes: str(j.notes) })),
  cols: (t) => ({ id: t.id, name: t.name, reg_no: t.regNo, vehicle_id: t.vehicleId, capacity_litres: t.capacityLitres, status: t.status, notes: t.notes ?? "" }),
}

const diesel: Spec<DieselEntry> = {
  table: "fuel.diesel_entries",
  load: async (sql) => (await rows(sql, "fuel.diesel_entries")).map(dieselRow),
  // amount and from_tanker are generated by the database.
  cols: (e) => ({ id: e.id, company_code: e.companyCode, date: e.date, vehicle_id: e.vehicleId, customer_id: e.customerId, station_id: e.vendorId, tanker_id: e.tankerId ?? null, litres: e.litres, rate: e.rate, odometer_km: e.odometerKm, bill_no: e.billNo ?? "", payment_mode: e.paymentMode, notes: e.notes ?? "" }),
}

const tankerLoads: Spec<TankerLoad> = {
  table: "fuel.tanker_loads",
  load: async (sql) =>
    (await rows(sql, "fuel.tanker_loads")).map((j) => ({
      ...base(j), tankerId: j.tanker_id as string, date: j.date as string, stationId: str(j.station_id), ...opt("opening", j.opening ? true : null), invoiceNo: str(j.invoice_no),
      litres: num(j.litres), rate: num(j.rate), amount: num(j.amount), notes: str(j.notes),
    })),
  cols: (l) => ({ id: l.id, tanker_id: l.tankerId, date: l.date, station_id: l.stationId || null, opening: !!l.opening, invoice_no: l.invoiceNo ?? "", litres: l.litres, rate: l.rate, amount: l.amount, notes: l.notes ?? "" }),
}

const tankerTransfers: Spec<TankerTransfer> = {
  table: "fuel.tanker_transfers",
  load: async (sql) => (await rows(sql, "fuel.tanker_transfers")).map((j) => ({ ...base(j), date: j.date as string, fromTankerId: j.from_tanker_id as string, toTankerId: j.to_tanker_id as string, litres: num(j.litres), notes: str(j.notes) })),
  cols: (t) => ({ id: t.id, date: t.date, from_tanker_id: t.fromTankerId, to_tanker_id: t.toTankerId, litres: t.litres, notes: t.notes ?? "" }),
}

const tankerAdjustments: Spec<TankerAdjustment> = {
  table: "fuel.tanker_adjustments",
  load: async (sql) => (await rows(sql, "fuel.tanker_adjustments")).map((j) => ({ ...base(j), date: j.date as string, tankerId: j.tanker_id as string, litres: num(j.litres), reason: str(j.reason) })),
  cols: (a) => ({ id: a.id, date: a.date, tanker_id: a.tankerId, litres: a.litres, reason: a.reason }),
}

const industrialCols = (x: IndustrialSupply) => ({ id: x.id, customer_id: x.customerId, date: x.date, litres: x.litres, rate: x.rate, purpose: x.purpose, remarks: x.remarks ?? "" })
/**
 * Industrial Diesel Supply (12 Nov 2026): customer-level, never a vehicle. `amount` is generated by the database
 * (litres × rate); `created_by` / `updated_by` are set by the database from the signed-in profile — read, never written.
 */
const industrialSupplies: Spec<IndustrialSupply> = {
  table: "fuel.industrial_supplies",
  async load(sql) {
    const allocs = (await sql<{ j: { supply_id: string; tanker_id: string; litres: number } }>(`select to_jsonb(t) as j from fuel.industrial_supply_allocations t order by supply_id, tanker_id collate "C"`)).map((r) => r.j)
    return (await rows(sql, "fuel.industrial_supplies")).map((j) => ({
      ...base(j), customerId: j.customer_id as string, date: j.date as string, litres: num(j.litres), rate: num(j.rate), amount: num(j.amount),
      purpose: str(j.purpose), remarks: str(j.remarks),
      allocations: allocs.filter((a) => a.supply_id === j.id).map((a) => ({ tankerId: a.tanker_id, litres: Number(a.litres) })),
      createdBy: (j.created_by as string) ?? null, updatedBy: (j.updated_by as string) ?? null,
    }))
  },
  cols: industrialCols,
  // The tanker allocations: written with the supply, in the same transaction; an edit replaces them (the database
  // locks and re-checks every tanker touched, and that they add up to the litres, at COMMIT). Deleted with the supply.
  async afterInsert(sql, x) {
    for (const a of x.allocations) await sql(`insert into fuel.industrial_supply_allocations (supply_id, tanker_id, litres) values ($1, $2, $3)`, [x.id, a.tankerId, a.litres])
  },
  async afterUpdate(sql, before, after) {
    if (JSON.stringify(before.allocations) === JSON.stringify(after.allocations)) return
    // Only the tankers changed: no column was written, so touch the row — the version check (a stale edit is refused),
    // and updated_at / updated_by stamped by the database as for any edit.
    if (JSON.stringify(industrialCols(before)) === JSON.stringify(industrialCols(after))) {
      const done = await sql(`update fuel.industrial_supplies set updated_at = clock_timestamp() where id = $1 and updated_at = $2::timestamptz returning id`, [after.id, before.updatedAt])
      if (!done.length) throw new ConflictError()
    }
    await sql(`delete from fuel.industrial_supply_allocations where supply_id = $1`, [after.id])
    for (const a of after.allocations) await sql(`insert into fuel.industrial_supply_allocations (supply_id, tanker_id, litres) values ($1, $2, $3)`, [after.id, a.tankerId, a.litres])
  },
}

const adblueVendors: Spec<AdBlueVendor> = {
  table: "fuel.adblue_vendors",
  load: async (sql) =>
    (await rows(sql, "fuel.adblue_vendors")).map((j) => ({ ...base(j), name: str(j.name), defaultRate: numOrNull(j.default_rate), contactPerson: str(j.contact_person), phone: str(j.phone), notes: str(j.notes), status: j.status as AdBlueVendor["status"] })),
  cols: (v) => ({ id: v.id, name: v.name, default_rate: v.defaultRate, contact_person: v.contactPerson ?? "", phone: v.phone ?? "", notes: v.notes ?? "", status: v.status }),
}

/* ------------------------------------------------------------------ Tyre Data (owner, 17 Nov 2026) */

const tyreMasters: Spec<TyreMaster> = {
  table: "ops.tyre_masters",
  load: async (sql) => (await rows(sql, "ops.tyre_masters")).map((j) => ({ ...base(j), kind: j.kind as TyreMaster["kind"], name: str(j.name), status: j.status as TyreMaster["status"] })),
  cols: (m) => ({ id: m.id, kind: m.kind, name: m.name, status: m.status }),
}

const tyreItemCols = (invoiceId: string, i: TyreInvoiceItem, lineNo: number) => ({
  id: i.id, invoice_id: invoiceId, line_no: lineNo, repair_type_id: i.repairTypeId, brand_id: i.brandId, size_id: i.sizeId, tyre_number: i.tyreNumber ?? "",
  opening_km: i.openingKm, closing_km: i.closingKm, quantity: i.quantity, rate: i.rate, gst_rate: i.gstRate, tax_type: i.taxType, removing_number: i.removingNumber ?? "", remarks: i.remarks ?? "",
})
/**
 * Tyre invoices with their lines (ops.tyre_invoice_items, in line order). Line amounts (base, CGST, SGST, IGST, total)
 * are generated by the database — read, never written. An edit changes only the lines that changed: removed lines are
 * deleted (inside the audited invoice edit — tyre_item_delete_guard), changed ones updated, new ones inserted.
 */
const tyreInvoices: Spec<TyreInvoice> = {
  table: "ops.tyre_invoices",
  async load(sql) {
    const items = await rows(sql, "ops.tyre_invoice_items", "invoice_id, line_no")
    const byInvoice = new Map<string, TyreInvoiceItem[]>()
    for (const j of items) {
      const list = byInvoice.get(j.invoice_id as string) ?? []
      list.push({
        id: j.id as string, repairTypeId: j.repair_type_id as string, brandId: (j.brand_id as string) ?? null, sizeId: (j.size_id as string) ?? null, tyreNumber: str(j.tyre_number),
        openingKm: numOrNull(j.opening_km), closingKm: numOrNull(j.closing_km), quantity: num(j.quantity), rate: num(j.rate), gstRate: num(j.gst_rate), taxType: j.tax_type as TyreInvoiceItem["taxType"],
        baseValue: num(j.base_value), cgst: num(j.cgst), sgst: num(j.sgst), igst: num(j.igst), totalValue: num(j.total_value), removingNumber: str(j.removing_number), remarks: str(j.remarks),
      })
      byInvoice.set(j.invoice_id as string, list)
    }
    return (await rows(sql, "ops.tyre_invoices")).map((j) => ({
      ...base(j), date: j.date as string, vehicleId: j.vehicle_id as string, customerId: (j.customer_id as string) ?? null, office: j.office === true, supplierId: j.supplier_id as string, billNo: str(j.bill_no),
      purchaseMode: str(j.purchase_mode), paymentMode: str(j.payment_mode), paymentDetails: str(j.payment_details), remarks: str(j.remarks), items: byInvoice.get(j.id as string) ?? [],
    }))
  },
  cols: (x) => ({ id: x.id, date: x.date, vehicle_id: x.vehicleId, customer_id: x.customerId, office: !!x.office, supplier_id: x.supplierId, bill_no: x.billNo ?? "", purchase_mode: x.purchaseMode ?? "", payment_mode: x.paymentMode ?? "", payment_details: x.paymentDetails ?? "", remarks: x.remarks ?? "" }),
  async afterInsert(sql, x) {
    for (const [n, i] of x.items.entries()) await insertRow(sql, "ops.tyre_invoice_items", tyreItemCols(x.id, i, n))
  },
  async afterUpdate(sql, before, after) {
    const old = new Map(before.items.map((i, n) => [i.id, JSON.stringify(tyreItemCols(before.id, i, n))]))
    const keep = new Set(after.items.map((i) => i.id))
    // Only the lines changed (no invoice column): touch the row — the version check, and updated_at as for any edit.
    if (JSON.stringify(tyreInvoices.cols!(before)) === JSON.stringify(tyreInvoices.cols!(after))) {
      const done = await sql(`update ops.tyre_invoices set updated_at = clock_timestamp() where id = $1 and updated_at = $2::timestamptz returning id`, [after.id, before.updatedAt])
      if (!done.length) throw new ConflictError()
    }
    for (const i of before.items) if (!keep.has(i.id)) await sql(`delete from ops.tyre_invoice_items where id = $1`, [i.id])
    for (const [n, i] of after.items.entries()) {
      const cols = tyreItemCols(after.id, i, n)
      if (!old.has(i.id)) await insertRow(sql, "ops.tyre_invoice_items", cols)
      else if (old.get(i.id) !== JSON.stringify(cols)) {
        const keys = Object.keys(cols).filter((k) => k !== "id")
        await sql(`update ops.tyre_invoice_items set ${keys.map((k, n) => `${k} = $${n + 2}`).join(", ")} where id = $1`, [i.id, ...keys.map((k) => (cols as Record<string, unknown>)[k])])
      }
    }
  },
}

/* ------------------------------------------------------------------ Diesel → mileage alerts (owner, 4 Dec 2026) */

/**
 * Until migration 20261205000000 is applied the table doesn't exist: no alerts are read and none are written, so saving
 * a Diesel entry never fails because of it (the flags start once the migration is in).
 */
const mileageAlertsApplied = async (sql: Sql) => (await sql<{ t: string | null }>(`select to_regclass('fuel.diesel_mileage_alerts')::text as t`))[0].t !== null
/** Flags: figures and status from the app; reviewed_at / reviewed_by / reviewed_by_name / resolved_at set by the database (the verified session). */
const mileageAlerts: Spec<MileageAlert> = {
  table: "fuel.diesel_mileage_alerts",
  load: async (sql) =>
    (!(await mileageAlertsApplied(sql)) ? [] : await rows(sql, "fuel.diesel_mileage_alerts")).map((j) => ({
      ...base(j), entryId: str(j.entry_id), vehicleId: str(j.vehicle_id), customerId: (j.customer_id as string) ?? null, date: j.date as string,
      recordedKmpl: num(j.recorded_kmpl), expectedKmpl: num(j.expected_kmpl), basis: j.basis as MileageAlert["basis"], status: j.status as MileageAlert["status"],
      reviewedAt: (j.reviewed_at as string) ?? null, reviewedBy: (j.reviewed_by_name as string) ?? null, resolvedAt: (j.resolved_at as string) ?? null,
    })),
  cols: (a) => ({ id: a.id, entry_id: a.entryId, vehicle_id: a.vehicleId, customer_id: a.customerId, date: a.date, recorded_kmpl: a.recordedKmpl, expected_kmpl: a.expectedKmpl, basis: a.basis, status: a.status }),
}

/* ------------------------------------------------------------------ Vehicle Service → Maintenance (owner, 2 / 4 Dec 2026) */

/**
 * Until migrations 20261202000100 / 0200 are applied, a database has no Maintenance tables: it reads as no Maintenance
 * data, so the modules that read it in passing (a vehicle transfer's check, the business CSV export) keep working; a
 * Maintenance write fails (the table is missing) and saves nothing.
 */
const maintenanceApplied = async (sql: Sql) => (await sql<{ t: string | null }>(`select to_regclass('ops.maintenance_invoices')::text as t`))[0].t !== null

const maintenanceMasters: Spec<MaintenanceMaster> = {
  table: "ops.maintenance_masters",
  load: async (sql) => (!(await maintenanceApplied(sql)) ? [] : await rows(sql, "ops.maintenance_masters")).map((j) => ({ ...base(j), kind: j.kind as MaintenanceMaster["kind"], name: str(j.name), status: j.status as MaintenanceMaster["status"] })),
  cols: (m) => ({ id: m.id, kind: m.kind, name: m.name, status: m.status }),
}

const maintenanceItemCols = (invoiceId: string, i: MaintenanceLine, lineNo: number) => ({ id: i.id, invoice_id: invoiceId, line_no: lineNo, item_id: i.itemId, item_name: i.itemName, price: i.price })
// uploaded_by / uploaded_by_role, status, stored_at and the timestamps are set by the database (the verified session).
const maintenanceFileCols = (invoiceId: string, a: MaintenanceAttachment) => ({ id: a.id, invoice_id: invoiceId, file_ext: attachmentExt(a.mimeType), mime_type: a.mimeType, storage_path: a.storagePath, file_name: a.fileName, size_bytes: a.sizeBytes })
/**
 * Maintenance bills with their item lines (ops.maintenance_invoice_items, in line order) and file records
 * (ops.maintenance_attachments; expired uploads are never loaded). The base amount = Σ item prices (checked by the
 * database at COMMIT); CGST, SGST, IGST, the total (base + GST) and final_amount (− the discount) are generated there — never written. An edit changes only the
 * lines that changed (a removed line is deleted inside the audited bill edit — maintenance_item_delete_guard). A file's
 * own changes (added PENDING, confirmed STORED, removed) carry their own event and never touch the bill row.
 */
const maintenanceInvoices: Spec<MaintenanceInvoice> = {
  table: "ops.maintenance_invoices",
  async load(sql) {
    if (!(await maintenanceApplied(sql))) return []
    const byInvoice = <T,>(list: J[], map: (j: J) => T) => {
      const m = new Map<string, T[]>()
      for (const j of list) m.set(j.invoice_id as string, [...(m.get(j.invoice_id as string) ?? []), map(j)])
      return m
    }
    const items = byInvoice(await rows(sql, "ops.maintenance_invoice_items", "invoice_id, line_no"), (j): MaintenanceLine => ({ id: j.id, itemId: j.item_id as string, itemName: str(j.item_name), price: num(j.price) }))
    const files = byInvoice(
      await rows(sql, "(select * from ops.maintenance_attachments where status <> 'EXPIRED')", "created_at, id"),
      (j): MaintenanceAttachment => ({ id: j.id, fileName: str(j.file_name), mimeType: j.mime_type as MaintenanceAttachment["mimeType"], sizeBytes: num(j.size_bytes), storagePath: str(j.storage_path), status: j.status as MaintenanceAttachment["status"], createdAt: j.created_at })
    )
    return (await rows(sql, "ops.maintenance_invoices")).map((j) => ({
      ...base(j), invoiceNo: str(j.invoice_no), date: j.date as string, vehicleId: j.vehicle_id as string, customerId: (j.customer_id as string) ?? null, office: j.office === true,
      supplierId: j.supplier_id as string, supplierName: str(j.supplier_name), serviceKm: num(j.service_km), taxType: j.tax_type as MaintenanceInvoice["taxType"], taxRate: num(j.tax_rate),
      items: items.get(j.id) ?? [], remarks: str(j.remarks), attachments: files.get(j.id) ?? [],
      // Discount (5 Dec 2026, migration 20261205000100): after GST; discount_amount checked against type / value by the database.
      discountType: (j.discount_type as MaintenanceInvoice["discountType"]) ?? null, discountValue: num(j.discount_value), discountAmount: num(j.discount_amount),
    }))
  },
  cols: (x) => ({
    id: x.id, invoice_no: x.invoiceNo, date: x.date, vehicle_id: x.vehicleId, customer_id: x.customerId, office: !!x.office, supplier_id: x.supplierId, supplier_name: x.supplierName,
    service_km: x.serviceKm, tax_type: x.taxType, tax_rate: x.taxRate, base_amount: maintenanceTotals(x).base, remarks: x.remarks ?? "",
    discount_type: x.discountType ?? null, discount_value: x.discountValue ?? 0, discount_amount: x.discountAmount ?? 0,
  }),
  async afterInsert(sql, x) {
    for (const [n, i] of x.items.entries()) await insertRow(sql, "ops.maintenance_invoice_items", maintenanceItemCols(x.id, i, n))
    for (const a of x.attachments) await insertRow(sql, "ops.maintenance_attachments", maintenanceFileCols(x.id, a))
  },
  async afterUpdate(sql, before, after) {
    const old = new Map(before.items.map((i, n) => [i.id, JSON.stringify(maintenanceItemCols(before.id, i, n))]))
    const linesChanged = JSON.stringify(before.items) !== JSON.stringify(after.items)
    // Only the lines changed (no bill column, e.g. two prices swapped): touch the row — the version check, and updated_at.
    if (linesChanged && JSON.stringify(maintenanceInvoices.cols!(before)) === JSON.stringify(maintenanceInvoices.cols!(after))) {
      const done = await sql(`update ops.maintenance_invoices set updated_at = clock_timestamp() where id = $1 and updated_at = $2::timestamptz returning id`, [after.id, before.updatedAt])
      if (!done.length) throw new ConflictError()
    }
    const keep = new Set(after.items.map((i) => i.id))
    for (const i of before.items) if (!keep.has(i.id)) await sql(`delete from ops.maintenance_invoice_items where id = $1`, [i.id])
    for (const [n, i] of after.items.entries()) {
      const cols = maintenanceItemCols(after.id, i, n)
      if (!old.has(i.id)) await insertRow(sql, "ops.maintenance_invoice_items", cols)
      else if (old.get(i.id) !== JSON.stringify(cols)) {
        const keys = Object.keys(cols).filter((k) => k !== "id")
        await sql(`update ops.maintenance_invoice_items set ${keys.map((k, n) => `${k} = $${n + 2}`).join(", ")} where id = $1`, [i.id, ...keys.map((k) => (cols as Record<string, unknown>)[k])])
      }
    }
    // Files: removed (a deletion — the Owner / Dev, its own DELETED event), confirmed (PENDING → STORED), added (PENDING).
    const was = new Map(before.attachments.map((a) => [a.id, a]))
    const now = new Set(after.attachments.map((a) => a.id))
    for (const a of before.attachments) if (!now.has(a.id)) {
      const done = await sql(`delete from ops.maintenance_attachments where id = $1 returning id`, [a.id])
      if (!done.length) throw new Error("The database refused this change (your role or the month lock doesn't allow it). Nothing was saved.")
    }
    for (const a of after.attachments) {
      const prev = was.get(a.id)
      if (!prev) await insertRow(sql, "ops.maintenance_attachments", maintenanceFileCols(after.id, a))
      else if (prev.status !== a.status) {
        const done = await sql(`update ops.maintenance_attachments set status = $2 where id = $1 and status = 'PENDING' returning id`, [a.id, a.status])
        if (!done.length) throw new Error("Only the account that uploaded this file can finish its upload. Nothing was saved.")
      }
    }
  },
}

/**
 * Tyre supplier payments with their allocations (ops.tyre_payment_allocations, in the order made). An update edits the
 * payment's fields (17 Nov 2026: TDS, corrections) or changes allocations: appended (applying advance) or — an edit
 * that changes them — rewritten (the old rows removed inside the audited edit, the new ones inserted). A delete (Owner /
 * Dev) removes the payment row; its allocations go with it (on delete cascade).
 */
const tyrePayments: Spec<TyrePayment> = {
  table: "ops.tyre_payments",
  async load(sql) {
    const allocs = await rows(sql, "ops.tyre_payment_allocations", "payment_id, line_no")
    return (await rows(sql, "ops.tyre_payments")).map((j) => ({
      ...base(j), date: j.date as string, supplierId: j.supplier_id as string, amount: num(j.amount), mode: str(j.mode), utr: str(j.utr), reference: str(j.reference),
      companyCode: (j.company_code as TyrePayment["companyCode"]) ?? null, notes: str(j.notes),
      tdsAmount: num(j.tds_amount), tdsRate: numOrNull(j.tds_rate),
      allocations: allocs.filter((a) => a.payment_id === j.id).map((a) => ({ invoiceId: a.invoice_id as string, amount: num(a.amount) })),
    }))
  },
  cols: (p) => ({ id: p.id, date: p.date, supplier_id: p.supplierId, amount: p.amount, mode: p.mode, utr: p.utr, reference: p.reference ?? "", company_code: p.companyCode ?? null, notes: p.notes ?? "", tds_amount: p.tdsAmount ?? 0, tds_rate: p.tdsRate ?? null }),
  async afterInsert(sql, p) {
    for (const [n, a] of p.allocations.entries()) await sql(`insert into ops.tyre_payment_allocations (payment_id, line_no, invoice_id, amount) values ($1, $2, $3, $4)`, [p.id, n, a.invoiceId, a.amount])
  },
  async afterUpdate(sql, before, after) {
    const kept = after.allocations.slice(0, before.allocations.length)
    const appended = JSON.stringify(kept) === JSON.stringify(before.allocations)
    const added = appended ? after.allocations.slice(before.allocations.length) : after.allocations
    if (!appended) {
      // An edit changed the allocations: remove the old rows (inside the audited edit — tyre_allocation_delete_guard) and insert the new.
      await sql(`delete from ops.tyre_payment_allocations where payment_id = $1`, [after.id])
      for (const [n, a] of added.entries()) await sql(`insert into ops.tyre_payment_allocations (payment_id, line_no, invoice_id, amount) values ($1, $2, $3, $4)`, [after.id, n, a.invoiceId, a.amount])
      if (JSON.stringify(tyrePayments.cols!(before)) === JSON.stringify(tyrePayments.cols!(after))) {
        const done = await sql(`update ops.tyre_payments set updated_at = clock_timestamp() where id = $1 and updated_at = $2::timestamptz returning id`, [after.id, before.updatedAt])
        if (!done.length) throw new ConflictError()
      }
      return
    }
    if (!added.length) return
    // Only allocations added (no payment column): touch the row — the version check, and updated_at as for any edit.
    if (JSON.stringify(tyrePayments.cols!(before)) === JSON.stringify(tyrePayments.cols!(after))) {
      const done = await sql(`update ops.tyre_payments set updated_at = clock_timestamp() where id = $1 and updated_at = $2::timestamptz returning id`, [after.id, before.updatedAt])
      if (!done.length) throw new ConflictError()
    }
    for (const [n, a] of added.entries()) await sql(`insert into ops.tyre_payment_allocations (payment_id, line_no, invoice_id, amount) values ($1, $2, $3, $4)`, [after.id, before.allocations.length + n, a.invoiceId, a.amount])
  },
}

const adbluePurchases: Spec<AdBluePurchase> = {
  table: "fuel.adblue_purchases",
  load: async (sql) =>
    (await rows(sql, "fuel.adblue_purchases")).map((j) => ({
      ...base(j), date: j.date as string, adblueVendorId: (j.vendor_id as string) ?? null, vendorName: str(j.vendor_name), product: str(j.product), buckets: num(j.buckets), litresPerBucket: num(j.litres_per_bucket),
      totalLitres: num(j.total_litres), pricePerBucket: num(j.price_per_bucket), totalCost: num(j.total_cost), invoiceNo: str(j.invoice_no), notes: str(j.notes), ...opt("opening", j.opening ? true : null), gstRate: num(j.gst_rate),
    })),
  cols: (p) => ({ id: p.id, date: p.date, vendor_id: p.adblueVendorId ?? null, vendor_name: p.vendorName ?? "", product: p.product ?? "", buckets: p.buckets, litres_per_bucket: p.litresPerBucket, price_per_bucket: p.pricePerBucket, invoice_no: p.invoiceNo ?? "", notes: p.notes ?? "", opening: !!p.opening, gst_rate: p.gstRate ?? 0 }),
}

/**
 * AdBlue supplier payments with their allocations (fuel.adblue_payment_allocations, in the order made). An update edits
 * the payment's fields or its allocations: appended (applying advance) or — an edit that changes them — rewritten (the
 * old rows removed inside the audited edit, the new inserted). A delete (Owner / Dev) removes the payment row; its
 * allocations go with it (on delete cascade).
 */
const adbluePayments: Spec<AdBluePayment> = {
  table: "fuel.adblue_payments",
  async load(sql) {
    const allocs = await rows(sql, "fuel.adblue_payment_allocations", "payment_id, line_no")
    return (await rows(sql, "fuel.adblue_payments")).map((j) => ({
      ...base(j), date: j.date as string, vendorId: j.vendor_id as string, amount: num(j.amount), tdsAmount: num(j.tds_amount), tdsRate: numOrNull(j.tds_rate), mode: str(j.mode), utr: str(j.utr),
      companyCode: (j.company_code as AdBluePayment["companyCode"]) ?? null, notes: str(j.notes),
      allocations: allocs.filter((a) => a.payment_id === j.id).map((a) => (a.entry_id ? { purchaseId: a.entry_id as string, amount: num(a.amount), direct: true } : { purchaseId: a.purchase_id as string, amount: num(a.amount) })),
    }))
  },
  cols: (p) => ({ id: p.id, date: p.date, vendor_id: p.vendorId, amount: p.amount, tds_amount: p.tdsAmount ?? 0, tds_rate: p.tdsRate ?? null, mode: p.mode, utr: p.utr, company_code: p.companyCode ?? null, notes: p.notes ?? "" }),
  async afterInsert(sql, p) {
    for (const [n, a] of p.allocations.entries()) await sql(`insert into fuel.adblue_payment_allocations (payment_id, line_no, purchase_id, entry_id, amount) values ($1, $2, $3, $4, $5)`, [p.id, n, a.direct ? null : a.purchaseId, a.direct ? a.purchaseId : null, a.amount])
  },
  async afterUpdate(sql, before, after) {
    const appended = JSON.stringify(after.allocations.slice(0, before.allocations.length)) === JSON.stringify(before.allocations)
    const added = appended ? after.allocations.slice(before.allocations.length) : after.allocations
    if (!added.length && appended) return
    // Only allocations changed (no payment column): touch the row — the version check, and updated_at as for any edit.
    if (JSON.stringify(adbluePayments.cols!(before)) === JSON.stringify(adbluePayments.cols!(after))) {
      const done = await sql(`update fuel.adblue_payments set updated_at = clock_timestamp() where id = $1 and updated_at = $2::timestamptz returning id`, [after.id, before.updatedAt])
      if (!done.length) throw new ConflictError()
    }
    // An edit changed the allocations: remove the old rows (inside the audited edit — adblue_allocation_delete_guard), insert the new.
    if (!appended) await sql(`delete from fuel.adblue_payment_allocations where payment_id = $1`, [after.id])
    const start = appended ? before.allocations.length : 0
    for (const [n, a] of added.entries()) await sql(`insert into fuel.adblue_payment_allocations (payment_id, line_no, purchase_id, entry_id, amount) values ($1, $2, $3, $4, $5)`, [after.id, start + n, a.direct ? null : a.purchaseId, a.direct ? a.purchaseId : null, a.amount])
  },
}

const adblueEntries: Spec<AdBlueEntry> = {
  table: "fuel.adblue_entries",
  load: async (sql) =>
    (await rows(sql, "fuel.adblue_entries")).map((j) => ({
      ...base(j), source: j.source as AdBlueEntry["source"], adblueVendorId: (j.vendor_id as string) ?? null, beforeVendorTracking: j.before_vendor_tracking === true, ...opt("vendorName", j.vendor_name), ...opt("rate", numOrNull(j.rate)), ...opt("paymentMode", j.payment_mode),
      vehicleId: j.vehicle_id as string, customerId: (j.customer_id as string) ?? null, vendorId: "", date: j.date as string, closingKm: num(j.closing_km), quantityLitres: num(j.quantity_litres),
      amount: num(j.amount), invoiceNo: str(j.invoice_no), notes: str(j.notes),
    })),
  cols: (e) => {
    const direct = e.source === "DIRECT"
    return { id: e.id, source: e.source ?? "STOCK", vendor_id: e.adblueVendorId ?? null, before_vendor_tracking: e.beforeVendorTracking ?? false, vehicle_id: e.vehicleId, customer_id: e.customerId, date: e.date, closing_km: e.closingKm, quantity_litres: e.quantityLitres, vendor_name: direct ? e.vendorName : null, rate: direct ? e.rate : null, payment_mode: direct ? e.paymentMode : null, invoice_no: e.invoiceNo ?? "", notes: e.notes ?? "" }
  },
}

const trips: Spec<Trip> = {
  table: "ops.trips",
  load: async (sql) =>
    (await rows(sql, "ops.trips")).map((j) => ({
      ...base(j), tripNo: str(j.trip_no), companyCode: j.company_code as Trip["companyCode"], date: j.date as string, customerId: j.customer_id as string, vehicleId: j.vehicle_id as string,
      driverId: (j.driver_id as string) ?? null, route: str(j.route), startKm: num(j.start_km), endKm: num(j.end_km), distanceKm: num(j.distance_km), pricingModel: j.pricing_model as Trip["pricingModel"],
      baseAmount: num(j.base_amount), extraKmAmount: num(j.extra_km_amount), bataAmount: num(j.bata_amount), tollParking: num(j.toll_parking), revenue: num(j.revenue), status: j.status as Trip["status"],
      invoiceId: (j.invoice_id as string) ?? null, notes: str(j.notes),
    })),
  cols: (t) => ({
    id: t.id, trip_no: t.tripNo, company_code: t.companyCode, date: t.date, customer_id: t.customerId, vehicle_id: t.vehicleId, driver_id: t.driverId, route: t.route ?? "", start_km: t.startKm,
    end_km: t.endKm, distance_km: t.distanceKm, pricing_model: t.pricingModel, base_amount: t.baseAmount, extra_km_amount: t.extraKmAmount, bata_amount: t.bataAmount, toll_parking: t.tollParking,
    revenue: t.revenue, status: t.status, invoice_id: t.invoiceId, notes: t.notes ?? "",
  }),
}

const invoices: Spec<Invoice> = {
  table: "billing.invoices",
  async load(sql) {
    const [list, lines, links] = [await rows(sql, "billing.invoices"), await rows(sql, "billing.invoice_lines", "invoice_id, line_no"), (await sql<{ j: { invoice_id: string; line_no: number; trip_id: string } }>(`select to_jsonb(t) as j from billing.invoice_line_trips t order by invoice_id, line_no, trip_id`)).map((r) => r.j)]
    return list.map((j) => ({
      ...base(j), invoiceNo: str(j.invoice_no), companyCode: j.company_code as Invoice["companyCode"], customerId: j.customer_id as string, date: j.date as string, dueDate: j.due_date as string,
      periodFrom: j.period_from as string, periodTo: j.period_to as string,
      lines: lines.filter((l) => l.invoice_id === j.id).map((l) => ({
        id: str(l.line_id), description: str(l.description), sac: str(l.sac), quantity: num(l.quantity), unit: str(l.unit), rate: num(l.rate), amount: num(l.amount), vehicleId: (l.vehicle_id as string) ?? null,
        tripIds: links.filter((x) => x.invoice_id === j.id && x.line_no === l.line_no).map((x) => x.trip_id),
      })),
      subtotal: num(j.subtotal), taxType: j.tax_type as Invoice["taxType"], taxRate: num(j.tax_rate), cgst: num(j.cgst), sgst: num(j.sgst), igst: num(j.igst), total: num(j.total),
      status: j.status as Invoice["status"], notes: str(j.notes), ...opt("opening", j.opening ? true : null),
    }))
  },
  cols: (i) => ({
    id: i.id, invoice_no: i.invoiceNo, company_code: i.companyCode, customer_id: i.customerId, date: i.date, due_date: i.dueDate, period_from: i.periodFrom, period_to: i.periodTo, subtotal: i.subtotal,
    tax_type: i.taxType, tax_rate: i.taxRate, cgst: i.cgst, sgst: i.sgst, igst: i.igst, total: i.total, status: i.status, opening: !!i.opening, notes: i.notes ?? "",
  }),
  updatable: ["status"], // issue / cancel only (the database refuses any other change)
  async afterInsert(sql, i) {
    for (const [n, l] of i.lines.entries()) {
      await sql(`insert into billing.invoice_lines (invoice_id, line_no, line_id, description, sac, quantity, unit, rate, amount, vehicle_id) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`, [i.id, n, l.id, l.description, l.sac, l.quantity, l.unit, l.rate, l.amount, l.vehicleId])
      for (const t of l.tripIds) await sql(`insert into billing.invoice_line_trips (invoice_id, line_no, trip_id) values ($1, $2, $3)`, [i.id, n, t])
    }
  },
}

const payments: Spec<Payment> = {
  table: "finance.payments",
  async load(sql) {
    const [list, allocs] = [await rows(sql, "finance.payments"), (await sql<{ j: { payment_id: string; invoice_id: string; amount: number } }>(`select to_jsonb(t) as j from finance.payment_allocations t order by created_at, invoice_id`)).map((r) => r.j)]
    return list.map((j) => ({
      ...base(j), paymentNo: str(j.payment_no), companyCode: j.company_code as Payment["companyCode"], direction: j.direction as Payment["direction"], date: j.date as string,
      partyType: j.party_type as Payment["partyType"], customerId: (j.customer_id as string) ?? null, vendorId: (j.station_id as string) ?? null, vehicleId: (j.vehicle_id as string) ?? null,
      partyName: str(j.party_name), categoryCode: (j.category_code as string) ?? null, amount: num(j.amount), tdsAmount: num(j.tds_amount), mode: j.mode as Payment["mode"],
      reference: str(j.reference), allocations: allocs.filter((a) => a.payment_id === j.id).map((a) => ({ invoiceId: a.invoice_id, amount: Number(a.amount) })), notes: str(j.notes),
      ...opt("forMonth", j.for_month), ...opt("tdsRate", numOrNull(j.tds_rate)),
    }))
  },
  cols: (p) => ({
    id: p.id, payment_no: p.paymentNo, company_code: p.companyCode, direction: p.direction, date: p.date, party_type: p.partyType, customer_id: p.customerId ?? null, station_id: p.vendorId ?? null,
    vehicle_id: p.vehicleId ?? null, party_name: p.partyName, category_code: p.categoryCode, amount: p.amount, tds_amount: p.tdsAmount ?? 0, mode: p.mode, reference: p.reference ?? "", notes: p.notes ?? "",
    for_month: p.forMonth ?? null, tds_rate: p.tdsRate ?? null,
  }),
  async afterInsert(sql, p) {
    for (const a of p.allocations) await sql(`insert into finance.payment_allocations (payment_id, invoice_id, amount) values ($1, $2, $3)`, [p.id, a.invoiceId, a.amount])
  },
}

/** External dispenses have no table (D-15: none since 31 Oct 2026, nothing imported): an empty, read-only list. */
/* ------------------------------------------------------------------ Expense (Phase 2B; schema `expense`, Dev-only by RLS) */

/**
 * Expense entries (`expense.entries` + `expense.entry_vehicles`): one collection, one parent table with its ordered
 * vehicle lines, written by the same hooks as every other parent / child spec (docs/PHASE_2B_IMPLEMENTATION_PLAN.md §4).
 * `updated_at` is part of `cols`, so every edit — even one that changes only the vehicles — runs the version-guarded
 * UPDATE (and an insert keeps the record's own `updatedAt`, as `created_at` is kept by `applyUpserts`).
 */
const expenseEntries: Spec<Expense> = {
  table: "expense.entries",
  async load(sql) {
    const lines = new Map<string, string[]>()
    for (const l of await rows(sql, "expense.entry_vehicles", "entry_id collate \"C\", line_no"))
      lines.set(l.entry_id as string, [...(lines.get(l.entry_id as string) ?? []), l.vehicle_id as string])
    return (await rows(sql, "expense.entries")).map((j): Expense => ({
      ...base(j), section: j.section as Expense["section"], date: str(j.date), vehicleIds: lines.get(j.id) ?? [], customerId: (j.customer_id as string) ?? null,
      companyCode: (j.company_code as Expense["companyCode"]) ?? null, ...(j.section === "ROAD_TAX" ? { companyConfirmed: !!j.company_confirmed } : {}),
      description: str(j.description), amount: num(j.amount), remarks: str(j.remarks), validFrom: str(j.valid_from), validTill: str(j.valid_till),
      taxType: str(j.tax_type), provider: str(j.provider), policyNo: str(j.policy_no), paymentMode: str(j.payment_mode), paymentReference: str(j.payment_reference),
      paymentStatus: (j.payment_status as Expense["paymentStatus"]) ?? null, paymentDate: str(j.payment_date), driverId: (j.driver_id as string) ?? null,
      entryType: (j.entry_type as Expense["entryType"]) ?? null, broker: str(j.broker_name), billNo: str(j.bill_no), ...opt("settlement", j.settlement), purpose: str(j.purpose),
      operatingCompany: str(j.operating_company), vehicleCount: num(j.vehicle_count), paidAmount: num(j.paid_amount),
      requestId: (j.request_id as string) ?? null, importBatchId: (j.import_batch_id as string) ?? null,
    }))
  },
  cols: (x) => ({
    id: x.id, section: x.section, date: x.date, customer_id: x.customerId ?? null, company_code: x.companyCode ?? null, company_confirmed: !!x.companyConfirmed,
    description: x.description ?? "", amount: x.amount ?? 0, remarks: x.remarks ?? "", valid_from: dateOrNull(x.validFrom), valid_till: dateOrNull(x.validTill),
    tax_type: x.taxType ?? "", provider: x.provider ?? "", policy_no: x.policyNo ?? "", payment_mode: x.paymentMode ?? "", payment_reference: x.paymentReference ?? "",
    payment_status: x.paymentStatus ?? null, payment_date: dateOrNull(x.paymentDate), driver_id: x.driverId ?? null, entry_type: x.entryType ?? null,
    broker_name: x.broker ?? "", bill_no: x.billNo ?? "", ...(x.settlement ? { settlement: x.settlement } : {}), purpose: x.purpose ?? "", operating_company: x.operatingCompany ?? "", vehicle_count: x.vehicleCount ?? 0,
    paid_amount: x.paidAmount ?? 0, request_id: x.requestId ?? null, import_batch_id: x.importBatchId ?? null, updated_at: x.updatedAt,
  }),
  async afterInsert(sql, x) {
    await syncEntryVehicles(sql, x.id, [], x.vehicleIds)
  },
  async afterUpdate(sql, before, after) {
    await syncEntryVehicles(sql, after.id, before.vehicleIds, after.vehicleIds)
  },
}
/**
 * An entry's vehicle lines, in the order chosen: unchanged → nothing; changed → the old lines removed and the new ones
 * inserted with `line_no` 0, 1, 2… (the parent's audited write is in the same transaction). A removal RLS or the
 * section-month lock refuses is never silent.
 */
async function syncEntryVehicles(sql: Sql, entryId: string, before: string[], after: string[]) {
  if (JSON.stringify(before) === JSON.stringify(after)) return
  if (before.length && (await sql(`delete from expense.entry_vehicles where entry_id = $1 returning entry_id`, [entryId])).length !== before.length)
    throw new Error("The database refused this change (your role or the month lock doesn't allow it). Nothing was saved.")
  for (const [i, v] of after.entries()) await sql(`insert into expense.entry_vehicles (entry_id, line_no, vehicle_id) values ($1, $2, $3)`, [entryId, i, v])
}

/** Broker Charges (owner, 2 Dec 2026): a payment's part settling a bill — its own row; the payment and bill never change. */
const brokerAllocations: Spec<BrokerAllocation> = {
  table: "expense.broker_allocations",
  // Before 20261202000000 is applied there are no allocations (and Expense works as it did).
  load: async (sql) =>
    !(await sql<{ ok: boolean }>(`select to_regclass('expense.broker_allocations') is not null as ok`))[0].ok ? [] : (await rows(sql, "expense.broker_allocations")).map((j) => ({ ...base(j), paymentId: str(j.payment_id), billId: str(j.bill_id), amount: num(j.amount), date: str(j.date), requestId: (j.request_id as string) ?? null })),
  cols: (a) => ({ id: a.id, payment_id: a.paymentId, bill_id: a.billId, amount: a.amount, date: a.date, request_id: a.requestId ?? null, updated_at: a.updatedAt }),
}

const expenseBrokers: Spec<Broker> = {
  table: "expense.brokers",
  load: async (sql) => (await rows(sql, "expense.brokers")).map((j) => ({ ...base(j), name: str(j.name) })),
  cols: (b) => ({ id: b.id, name: b.name, updated_at: b.updatedAt }),
}

/** Locked section-months: insert only (who locked = the verified session, added by applyUpserts). No unlock exists. */
const expenseMonthLocks: Spec<ExpenseMonthLock> = {
  table: "expense.month_locks",
  load: async (sql) => (await rows(sql, "expense.month_locks")).map((j) => ({ ...base(j), month: str(j.month), section: j.section as ExpenseMonthLock["section"] })),
  cols: (l) => ({ id: l.id, month: l.month, section: l.section, updated_at: l.updatedAt }),
}

/** Applied imports (Dev only by RLS), with their per-record outcomes (`expense.import_items`). Never changed or deleted. */
const expenseImportBatches: Spec<ExpenseImportBatch> = {
  table: "expense.import_batches",
  async load(sql) {
    const items = new Map<string, ExpenseImportBatch["items"]>()
    for (const i of await rows(sql, "expense.import_items", "batch_id, source_collection, source_id collate \"C\""))
      items.set(i.batch_id as string, [...(items.get(i.batch_id as string) ?? []), { sourceCollection: i.source_collection as ExpenseImportBatch["items"][number]["sourceCollection"], sourceId: str(i.source_id), outcome: i.outcome as ExpenseImportBatch["items"][number]["outcome"], targetId: (i.target_id as string) ?? null, reason: str(i.reason) }])
    return (await rows(sql, "expense.import_batches")).map((j) => ({
      ...base(j), sourceLabel: str(j.source_label), sourceFingerprint: str(j.source_fingerprint), exportedAt: j.exported_at ? new Date(j.exported_at as string).toISOString() : null,
      summary: (j.summary as Record<string, unknown>) ?? {}, sourceSnapshot: (j.source_snapshot as Record<string, unknown>) ?? {}, items: items.get(j.id) ?? [],
    }))
  },
  cols: (b) => ({ id: b.id, source_label: b.sourceLabel, source_fingerprint: b.sourceFingerprint, exported_at: b.exportedAt ?? null, summary: b.summary, source_snapshot: b.sourceSnapshot, updated_at: b.updatedAt }),
  async afterInsert(sql, b) {
    for (const i of b.items)
      await sql(`insert into expense.import_items (batch_id, source_collection, source_id, outcome, target_id, reason) values ($1, $2, $3, $4, $5, $6)`, [b.id, i.sourceCollection, i.sourceId, i.outcome, i.targetId, i.reason])
  },
}
const tankerDispenses: Spec<{ id: string; updatedAt: string; createdAt: string }> = { table: null, load: async () => [] }
/** Finance → EMI (owner, 5 Dec 2026): browser data only for now — no table; the API refuses EMI on the shared database. */
const browserOnly: Spec<{ id: string; updatedAt: string; createdAt: string }> = { table: null, load: async () => [] }

/** Every collection the API reads, with how it is stored. FK order: parents first (deletes run in reverse). */
export const SPECS: Record<CollectionKey, Spec<never>> = {
  customers, drivers, vehicles, vehicle_assignments: assignments, month_locks: monthLocks, fuel_stations: fuelStations, tankers,
  diesel_entries: diesel, tanker_loads: tankerLoads, tanker_transfers: tankerTransfers, tanker_adjustments: tankerAdjustments,
  industrial_supplies: industrialSupplies, tyre_masters: tyreMasters, tyre_invoices: tyreInvoices, tyre_payments: tyrePayments, maintenance_masters: maintenanceMasters, maintenance_invoices: maintenanceInvoices, mileage_alerts: mileageAlerts, expenses: expenseEntries, brokers: expenseBrokers, broker_allocations: brokerAllocations, expense_month_locks: expenseMonthLocks, expense_import_batches: expenseImportBatches, adblue_vendors: adblueVendors, adblue_purchases: adbluePurchases, adblue_payments: adbluePayments, adblue_entries: adblueEntries, tanker_dispenses: tankerDispenses, emi_loans: browserOnly, emi_deductions: browserOnly, emi_adjustments: browserOnly, emi_notifications: browserOnly, invoices, trips, payments,
} as unknown as Record<CollectionKey, Spec<never>>
export const WRITE_ORDER: CollectionKey[] = ["customers", "drivers", "vehicles", "vehicle_assignments", "month_locks", "fuel_stations", "tankers", "diesel_entries", "tanker_loads", "tanker_transfers", "tanker_adjustments", "industrial_supplies", "adblue_vendors", "adblue_purchases", "adblue_entries", "adblue_payments", "tyre_masters", "tyre_invoices", "tyre_payments", "invoices", "trips", "payments", "tanker_dispenses",
  // Expense (Phase 2B) — appended, so no existing module's order changes; FK order: batch → broker → entry → lock.
  "expense_import_batches", "brokers", "expenses", "expense_month_locks",
  // Broker allocations (2 Dec 2026): after the entries they link (inserted after them, deleted before them).
  "broker_allocations",
  // Maintenance (4 Dec 2026): the lists before the bills that name them.
  "maintenance_masters", "maintenance_invoices",
  // Diesel mileage alerts (4 Dec 2026): after the vehicles and customers they name.
  "mileage_alerts"]

/** Applies one collection's changes: deletes (by the caller, in reverse FK order) are separate from upserts. */
export async function applyUpserts(sql: Sql, key: CollectionKey, before: { id: string; updatedAt: string }[], after: { id: string; updatedAt: string }[], ctx: WriteCtx) {
  const spec = SPECS[key] as unknown as Spec<{ id: string; updatedAt: string; createdAt: string }>
  const old = new Map(before.map((r) => [r.id, r]))
  const changed = after.filter((r) => !old.has(r.id) || JSON.stringify(old.get(r.id)) !== JSON.stringify(r))
  if (!changed.length) return
  if (key === "mileage_alerts" && !(await mileageAlertsApplied(sql))) return // not migrated yet: a Diesel save goes on without its flag
  if (!spec.table || !spec.cols) throw new Error("External tanker dispenses aren't recorded in the shared database (none since 31 Oct 2026).")
  // Updates first, then inserts: an assignment / status period closes before the next one opens.
  for (const r of changed.filter((x) => old.has(x.id))) {
    const prev = old.get(r.id)! as { id: string; updatedAt: string; createdAt: string }
    const all = spec.cols(r as never)
    const cols = Object.fromEntries(Object.entries(all).filter(([k]) => k !== "id" && (!spec.updatable || spec.updatable.some((u) => camel(k) === u))))
    const prevCols = spec.cols(prev as never)
    const diff: Record<string, unknown> = Object.fromEntries(Object.entries(cols).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(prevCols[k])))
    if (key === "month_locks" && Object.keys(diff).length) diff.changed_by = ctx.identity.profileId // who changed it, from the verified session
    // The vehicle's "last known km" cache alone, kept in step by a fill's create / edit / delete (no vehicle audit event —
    // the column is exempt from the audit-presence rule): written without the version check, and left as it was where
    // RLS doesn't let this role edit vehicles (the database still raises it on a new fill, bump_vehicle_odometer). A
    // real vehicle edit (the Odometer field of the vehicle form, audited) is written and checked like any other change.
    if (key === "vehicles" && Object.keys(diff).length === 1 && "odometer_km" in diff && !ctx.audited?.has(r.id)) {
      await sql(`update ${spec.table} set odometer_km = $2 where id = $1`, [r.id, diff.odometer_km])
      delete diff.odometer_km
    }
    if (Object.keys(diff).length) await updateRow(sql, spec.table, r.id, prev.updatedAt, diff)
    await spec.afterUpdate?.(sql, prev as never, r as never, ctx)
  }
  for (const r of changed.filter((x) => !old.has(x.id))) {
    await insertRow(sql, spec.table, {
      ...spec.cols(r as never),
      ...(key === "month_locks" ? { changed_by: ctx.identity.profileId } : {}),
      // Expense (Phase 2B): who locked a section-month / ran an import = the verified session, never the browser.
      ...(key === "expense_month_locks" ? { locked_by: ctx.identity.profileId, locked_by_role: ctx.identity.role } : {}),
      ...(key === "expense_import_batches" ? { created_by: ctx.identity.profileId } : {}),
      created_at: (r as unknown as { createdAt: string }).createdAt,
    })
    await spec.afterInsert?.(sql, r as never, ctx)
  }
}
export async function applyDeletes(sql: Sql, key: CollectionKey, before: { id: string; updatedAt: string }[], after: { id: string }[]) {
  const spec = SPECS[key]
  const keep = new Set(after.map((r) => r.id))
  for (const r of before.filter((x) => !keep.has(x.id))) {
    if (!spec.table) continue
    if (key === "customers" || key === "vehicles" || key === "drivers" || key === "fuel_stations" || key === "tankers" || key === "adblue_vendors" || key === "tyre_masters" || key === "maintenance_masters" || key === "invoices")
      throw new Error("Master records and invoices are never deleted — archive or cancel them.")
    if (key === "mileage_alerts") throw new Error("Mileage alerts are never deleted — they are marked as read or cleared.")
    if (key === "brokers" || key === "expense_month_locks" || key === "expense_import_batches")
      throw new Error("Brokers, locked Expense months and import batches are never deleted.")
    await deleteRow(sql, spec.table, r.id, r.updatedAt)
  }
}
const camel = (k: string) => k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())

/* ------------------------------------------------------------------ settings */

export async function loadSettings(sql: Sql): Promise<Settings> {
  const [companies, types, categories, [app]] = [await rows(sql, "core.companies", "is_primary desc, code"), await rows(sql, "core.vehicle_types", "created_at, code"), await rows(sql, "finance.payment_categories", "created_at, code"), await rows(sql, "core.app_settings", "id")]
  return {
    companies: companies.map((c): CompanyProfile => ({
      code: c.code as CompanyProfile["code"], name: str(c.name), legalName: str(c.legal_name), gstin: str(c.gstin), pan: str(c.pan), address: str(c.address), city: str(c.city), state: str(c.state),
      stateCode: str(c.state_code), phone: str(c.phone), email: str(c.email), bankName: str(c.bank_name), bankAccount: str(c.bank_account), ifsc: str(c.ifsc), invoicePrefix: str(c.invoice_prefix),
      isPrimary: !!c.is_primary, parentCode: (c.parent_code as CompanyProfile["parentCode"]) ?? null,
    })),
    vehicleTypes: types.map((t): VehicleType => ({ code: str(t.code), name: str(t.name), category: t.category as VehicleType["category"], defaultSeats: numOrNull(t.default_seats), defaultMileage: num(t.default_mileage) })),
    expenseCategories: categories.map((c): ExpenseCategory => ({ code: str(c.code), name: str(c.name), kind: c.kind as ExpenseCategory["kind"], vehicleLinked: !!c.vehicle_linked, active: !!c.active })),
    defaultTaxRate: num(app?.default_tax_rate), tdsRate: num(app?.tds_rate), sacCode: str(app?.sac_code),
  }
}

/** Settings lists are never shortened (master lists are deactivated, never deleted); each row is upserted by code. */
export async function writeSettings(sql: Sql, before: Settings, after: Settings) {
  const list = async <T extends { code: string }>(table: string, a: T[], b: T[], cols: (x: T) => Record<string, unknown>) => {
    const old = new Map(a.map((x) => [x.code, x]))
    if (a.some((x) => !b.some((y) => y.code === x.code))) throw new Error("Settings lists can't lose an entry — deactivate it instead.")
    for (const x of b) {
      const prev = old.get(x.code)
      if (prev && JSON.stringify(prev) === JSON.stringify(x)) continue
      const c = cols(x)
      const keys = Object.keys(c)
      await sql(
        `insert into ${table} (${keys.join(", ")}) values (${keys.map((_, i) => `$${i + 1}`).join(", ")}) on conflict (code) do update set ${keys.filter((k) => k !== "code").map((k) => `${k} = excluded.${k}`).join(", ")}`,
        keys.map((k) => param(c[k]))
      )
    }
  }
  await list("core.companies", before.companies, after.companies, (c) => ({ code: c.code, name: c.name, legal_name: c.legalName, gstin: c.gstin, pan: c.pan, address: c.address, city: c.city, state: c.state, state_code: c.stateCode, phone: c.phone, email: c.email, bank_name: c.bankName, bank_account: c.bankAccount, ifsc: c.ifsc, invoice_prefix: c.invoicePrefix, is_primary: c.isPrimary, parent_code: c.parentCode }))
  await list("core.vehicle_types", before.vehicleTypes, after.vehicleTypes, (t) => ({ code: t.code, name: t.name, category: t.category, default_seats: t.defaultSeats, default_mileage: t.defaultMileage }))
  await list("finance.payment_categories", before.expenseCategories, after.expenseCategories, (c) => ({ code: c.code, name: c.name, kind: c.kind, vehicle_linked: c.vehicleLinked, active: c.active }))
  if (before.defaultTaxRate !== after.defaultTaxRate || before.tdsRate !== after.tdsRate || before.sacCode !== after.sacCode)
    await sql(`update core.app_settings set default_tax_rate = $1, tds_rate = $2, sac_code = $3 where id = 1`, [after.defaultTaxRate, after.tdsRate, after.sacCode])
}

/* ------------------------------------------------------------------ audit trail */

const toEvent = (j: Record<string, unknown>): AuditEvent => ({
  id: j.id as string, at: j.at as string, actor: { kind: j.actor_kind as "SESSION" | "SYSTEM", userId: (j.actor_user_id as string) ?? null, name: (j.actor_name as string) ?? null, role: (j.actor_role as AuditEvent["actor"]["role"]) ?? null },
  action: j.action as AuditEvent["action"], module: str(j.module), recordType: str(j.record_type), recordId: str(j.record_id), label: str(j.label), recordDate: (j.record_date as string) ?? null,
  before: (j.before as AuditEvent["before"]) ?? null, after: (j.after as AuditEvent["after"]) ?? null, changes: (j.changes as AuditEvent["changes"]) ?? [], reason: (j.reason as string) ?? null,
  restoresEventId: (j.restores_event_id as string) ?? null, note: (j.note as string) ?? null,
})
const toReviewRow = (j: Record<string, unknown>): AuditReview => ({ eventId: j.event_id as string, at: j.at as string, actor: { kind: "SESSION" as const, userId: (j.actor_user_id as string) ?? null, name: null, role: j.actor_role as AuditReview["actor"]["role"] } })

export async function loadAudit(sql: Sql): Promise<{ events: AuditEvent[]; reviews: AuditReview[] }> {
  const ev = (await sql<{ j: Record<string, unknown> }>(`select to_jsonb(t) as j from audit.events t order by at, id`)).map((r) => r.j)
  const rv = (await sql<{ j: Record<string, unknown> }>(`select to_jsonb(t) as j from audit.reviews t order by at, event_id`)).map((r) => r.j)
  return { events: ev.map(toEvent), reviews: rv.map(toReviewRow) }
}

/* ------------------------------------------------------------------ targeted reads (one SQL query instead of a whole table) */

/** The Audit Log's filters, as `api.audit.page` validated them (domain/audit.ts `AuditFilter` + the page's own). */
export interface AuditSqlFilter {
  from?: string
  to?: string
  role?: string
  user?: string
  module?: string
  action?: string
  recordId?: string
  q?: string
  needsReview?: boolean
  /** Deletions whose snapshot names this vehicle (the vehicle page's red count). */
  vehicleId?: string
  /** Only events after the last DATA_RESET (domain/audit.ts `sinceLastReset`). */
  sinceReset?: boolean
}
export interface AuditSqlPage {
  rows: { event: AuditEvent; review: AuditReview | null; restoredBy: AuditEvent | null }[]
  total: number
  /** Every matching event that still needs review (ids only) — "Mark N shown deletions as reviewed". */
  toReview: string[]
}

const AFTER_RESET = `e.at > coalesce((select max(z.at) from audit.events z where z.action = 'DATA_RESET'), '-infinity'::timestamptz)`
const TO_REVIEW = `e.action = 'DELETED' and not exists (select 1 from audit.reviews r where r.event_id = e.id) and not exists (select 1 from audit.events x where x.restores_event_id = e.id)`
const ROLE_LABELS = JSON.stringify(Object.fromEntries([...ROLES, ...LEGACY_ROLES].map((r) => [r.value, r.label])))
const FIELD_LABELS = JSON.stringify(FIELD_LABEL)

/**
 * The same tests as domain/audit.ts `matchesAudit` (with actorLabel / fieldLabel), in SQL — `check:erp-db` compares
 * every filter with it. Values are always parameters, never spliced into the text.
 */
function auditWhere(f: AuditSqlFilter): { where: string; params: unknown[] } {
  const params: unknown[] = []
  const p = (v: unknown) => `$${params.push(v)}`
  const w: string[] = ["true"]
  const actor = () =>
    `(case when e.actor_kind = 'SYSTEM' then 'System' when coalesce(e.actor_name, '') <> '' then e.actor_name when e.actor_role is not null then coalesce(${p(ROLE_LABELS)}::jsonb ->> e.actor_role::text, e.actor_role::text) || ' (unverified session)' else 'Unknown (not signed in)' end)`
  // IST calendar days (istDate): from 00:00 IST of `from` to before 00:00 IST of the day after `to`.
  if (f.from) w.push(`e.at >= (${p(f.from)}::date::timestamp at time zone 'Asia/Kolkata')`)
  if (f.to) w.push(`e.at < ((${p(f.to)}::date + 1)::timestamp at time zone 'Asia/Kolkata')`)
  if (f.role) w.push(`(case when e.actor_kind = 'SYSTEM' then 'SYSTEM' else e.actor_role::text end) = ${p(f.role)}`)
  if (f.user) w.push(`${actor()} = ${p(f.user)}`)
  if (f.module) w.push(`e.module = ${p(f.module)}`)
  if (f.action) w.push(`e.action::text = ${p(f.action)}`)
  if (f.recordId?.trim()) w.push(`strpos(lower(e.record_id), ${p(f.recordId.trim().toLowerCase())}) > 0`)
  const q = f.q?.trim().toLowerCase()
  if (q) {
    const x = p(q)
    // fieldLabel(): the label, or the camelCase name spaced out (its capitalised first letter doesn't matter here).
    const field = `coalesce(${p(FIELD_LABELS)}::jsonb ->> (c ->> 'field'), regexp_replace(c ->> 'field', '([A-Z])', ' \\1', 'g'))`
    const cols = ["e.label", "e.record_id", "e.record_type", "e.module", "coalesce(e.reason, '')", actor()]
    w.push(`(${cols.map((c) => `strpos(lower(${c}), ${x}) > 0`).join(" or ")} or exists (select 1 from jsonb_array_elements(e.changes) c where strpos(lower(${field}), ${x}) > 0))`)
  }
  if (f.needsReview) w.push(TO_REVIEW)
  if (f.vehicleId) w.push(`e.before ->> 'vehicleId' = ${p(f.vehicleId)}`)
  if (f.sinceReset) w.push(AFTER_RESET)
  return { where: w.join(" and "), params }
}

/**
 * Reads answered by one query each (RLS applies, as to every statement), named by the API (lib/storage `readTargeted`):
 * - auditPage: one page of the Audit Log, newest first (`at`, then `id` — unique, so pages never overlap or skip);
 * - recordIds: which of these record ids still exist, per collection (the log's "Since deleted");
 * - auditActors: the distinct actors and modules (the log's filter lists);
 * - auditEdited: records with an edit since the last reset (the Edited badge);
 * - auditHistory: one record's events since the last reset, oldest first.
 */
export async function targetedRead(sql: Sql, name: string, params: unknown): Promise<unknown> {
  switch (name) {
    case "auditPage": {
      const { filter, offset, limit } = params as { filter: AuditSqlFilter; offset: number; limit: number }
      const { where, params: v } = auditWhere(filter)
      const [{ n }] = await sql<{ n: number }>(`select count(*)::int as n from audit.events e where ${where}`, v)
      const page = limit
        ? await sql<{ j: Record<string, unknown>; review: Record<string, unknown> | null; restored: Record<string, unknown> | null }>(
            `select to_jsonb(e) as j, (select to_jsonb(r) from audit.reviews r where r.event_id = e.id) as review, (select to_jsonb(x) from audit.events x where x.restores_event_id = e.id) as restored
             from audit.events e where ${where} order by e.at desc, e.id desc limit $${v.length + 1} offset $${v.length + 2}`,
            [...v, limit, offset]
          )
        : []
      const open = await sql<{ id: string }>(`select e.id from audit.events e where ${where} and ${TO_REVIEW}`, v)
      return {
        rows: page.map((r) => ({ event: toEvent(r.j), review: r.review ? toReviewRow(r.review) : null, restoredBy: r.restored ? toEvent(r.restored) : null })),
        total: Number(n),
        toReview: open.map((r) => r.id),
      } satisfies AuditSqlPage
    }
    case "recordIds": {
      const out: Record<string, string[]> = {}
      for (const [key, ids] of Object.entries(params as Record<string, string[]>)) {
        const table = SPECS[key as CollectionKey]?.table
        out[key] = table ? (await sql<{ id: string }>(`select id from ${table} where id = any($1::text[])`, [ids])).map((r) => r.id) : []
      }
      return out
    }
    case "auditActors":
      return sql(`select distinct e.actor_kind::text as kind, e.actor_name as name, e.actor_role::text as role, e.module, e.record_type as "recordType" from audit.events e`)
    case "auditEdited":
      return sql(`select distinct e.record_id as "recordId", e.module, e.record_type as "recordType" from audit.events e where e.action = 'UPDATED' and ${AFTER_RESET}`)
    case "auditHistory":
      return (await sql<{ j: Record<string, unknown> }>(`select to_jsonb(e) as j from audit.events e where e.record_id = $1 and ${AFTER_RESET} order by e.at, e.id`, [String(params)])).map((r) => toEvent(r.j))
    case "dieselRows": {
      // One month's fills, a date range's, one vehicle's, or every tanker fill — in the full list's order (created_at, id).
      const p = params as { month?: string; from?: string; to?: string; vehicleId?: string; tankerFills?: boolean }
      const [where, args]: [string, unknown[]] = p.month
        ? [`t.date >= $1::date and t.date < ($1::date + interval '1 month')`, [`${p.month}-01`]]
        : p.from && p.to
          ? [`t.date >= $1::date and t.date <= $2::date`, [p.from, p.to]]
          : p.vehicleId
          ? [`t.vehicle_id = $1`, [p.vehicleId]]
          : [`t.station_id = 'dv_tanker'`, []]
      return (await sql<{ j: J }>(`select to_jsonb(t) as j from fuel.diesel_entries t where ${where} order by t.created_at, t.id`, args)).map((r) => dieselRow(r.j))
    }
    case "dieselStart": {
      // KM Run across a boundary: each vehicle's reading before the date `before` (domain/diesel.ts previousOdometers) — its
      // last earlier fill with an odometer (date, then odometer: fillOrder), else its go-live opening odometer when no
      // fill of the vehicle is dated before the opening date.
      const { before, vehicleIds } = params as { before: string; vehicleIds: string[] }
      const found = await sql<{ id: string; km: unknown }>(
        `select x.id, coalesce(
           (select e.odometer_km from fuel.diesel_entries e where e.vehicle_id = x.id and e.date < $2::date and e.odometer_km is not null order by e.date desc, e.odometer_km desc limit 1),
           case when v.opening_odometer_km is not null and v.opening_odometer_date is not null
                 and not exists (select 1 from fuel.diesel_entries e where e.vehicle_id = x.id and e.date < v.opening_odometer_date)
                then v.opening_odometer_km end) as km
         from unnest($1::text[]) as x(id) left join core.vehicles v on v.id = x.id`,
        [vehicleIds, before]
      )
      return found.map((r) => ({ vehicleId: r.id, km: numOrNull(r.km) }))
    }
    case "assignmentsOf": {
      // These vehicles' assignment periods — only those overlapping [from, to] when given (customer of a fill on its date).
      const { vehicleIds, from, to } = params as { vehicleIds: string[]; from?: string; to?: string }
      const span = from && to ? ` and t.start_date <= $3::date and (t.end_date is null or t.end_date >= $2::date)` : ""
      return (await sql<{ j: J }>(`select to_jsonb(t) as j from core.vehicle_assignments t where t.vehicle_id = any($1::text[])${span} order by t.vehicle_id, t.start_date`, from && to ? [vehicleIds, from, to] : [vehicleIds])).map((r) => assignmentRow(r.j))
    }
    case "dieselSummary":
      // Per customer as reported (the assignment covering the fill's date, else the fill's own — resolveCustomers) and
      // month: the latest change. Rows of grouped figures, never fills.
      return sql(
        `select case when a.hit then a.customer_id else e.customer_id end as "customerId", to_char(e.date, 'YYYY-MM') as month, to_jsonb(max(e.updated_at)) #>> '{}' as "lastUpdated"
         from fuel.diesel_entries e
         left join lateral (select true as hit, s.customer_id from core.vehicle_assignments s where s.vehicle_id = e.vehicle_id and s.start_date <= e.date and (s.end_date is null or s.end_date >= e.date) limit 1) a on true
         group by 1, 2`
      )
    case "stationMonths":
      // The station ledger's input: fills summed per station, company and month (domain/station-ledger.ts StationMonthRow).
      return (
        await sql<{ vendorId: string; companyCode: string; month: string; amount: unknown; cash: unknown }>(
          `select e.station_id as "vendorId", e.company_code as "companyCode", to_char(e.date, 'YYYY-MM') as month, sum(e.amount) as amount, coalesce(sum(e.amount) filter (where e.payment_mode = 'CASH'), 0) as cash
           from fuel.diesel_entries e group by 1, 2, 3`
        )
      ).map((r) => ({ ...r, amount: num(r.amount), cash: num(r.cash) }))
    case "dieselLastRates":
      // Each pump's latest fill (date; the first entered that day — the entry dialog's suggested rate). Tanker fills use
      // the rate typed on the fill, never a suggestion.
      return (await sql<{ vendorId: string; rate: unknown }>(`select distinct on (e.station_id) e.station_id as "vendorId", e.rate from fuel.diesel_entries e where e.station_id <> 'dv_tanker' order by e.station_id, e.date desc, e.created_at, e.id`)).map((r) => ({ vendorId: r.vendorId, rate: num(r.rate) }))
  }
  throw new Error(`Unknown read: ${name}`)
}

/**
 * New audit events of this request. The actor is always the verified account of the request (RLS refuses any other),
 * never a value from the browser. `at` is the database clock.
 */
export async function insertEvents(sql: Sql, events: AuditEvent[], identity: RequestIdentity) {
  for (const e of events)
    await insertRow(sql, "audit.events", {
      id: e.id, actor_kind: "SESSION", actor_user_id: identity.profileId, actor_name: identity.name ?? identity.email, actor_role: identity.role, action: e.action, module: e.module,
      record_type: e.recordType, record_id: e.recordId, label: e.label ?? "", record_date: e.recordDate || null, before: e.before ?? null, after: e.after ?? null, changes: e.changes ?? [],
      reason: e.reason ?? null, restores_event_id: e.restoresEventId ?? null, note: e.note ?? null,
    })
}
export async function insertReviews(sql: Sql, reviews: AuditReview[], identity: RequestIdentity) {
  for (const r of reviews) await sql(`insert into audit.reviews (event_id, actor_user_id, actor_role) values ($1, $2, $3)`, [r.eventId, identity.profileId, identity.role])
}
