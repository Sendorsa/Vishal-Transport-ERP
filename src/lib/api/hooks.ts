"use client"

/**
 * TanStack Query hooks — the only way components read or write data.
 * Query keys are per collection so the future API swap keeps cache semantics.
 */
import { useMemo } from "react"
import { keepPreviousData, useMutation, useQueries, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query"
import { toast } from "sonner"
import { api, isSharedBackend } from "./client"
import { loadBusinessData } from "@/lib/backup/business-export"
import { PossibleDuplicateError } from "./index"
import { withVersions } from "@/lib/versions"
import { useCan, useCompanyScope, useRole, useToday } from "@/lib/app-state"
import { canEditMonth, monthLockInfo } from "@/domain/month-lock"
import { canSetMonthLock, expenseSectionAllowed } from "@/lib/permissions"
import { todayISO } from "@/lib/format"
import { scopeDataset, type Dataset } from "@/domain/analytics"
import { withRuns } from "@/domain/adblue"
import type { InvoiceDraftInput } from "@/domain/invoicing"
import type { PeriodPreset } from "@/domain/periods"
import type { AuditSqlFilter } from "@/lib/server/erp/tables"
import type { ExpenseInput } from "@/domain/expenses"
import type { MaintenanceInvoiceInput } from "@/domain/maintenance"
import type { MaintenanceMasterKind } from "@/lib/types"
import type { CollectionKey, CompanyCode, CompanyScope, Customer, DieselEntry, Driver, EntityStatus, ExpenseSection, NewEntity, Payment, Settings, Vehicle } from "@/lib/types"
import { enteredOrder, type DieselSummaryRow } from "@/domain/diesel"
import type { AdBlueInput, AdBluePaymentInput, AdBluePurchaseInput, AdBlueVendorInput, IndustrialSupplyInput, TyreInvoiceInput, TyreMasterInput, TyrePaymentInput, TankerAdjustmentInput, TankerInput, TankerLoadInput, TankerTransferInput, TripInput } from "@/lib/api"

export const queryKeys = {
  customers: ["customers"] as const,
  vehicles: ["vehicles"] as const,
  drivers: ["drivers"] as const,
  trips: ["trips"] as const,
  diesel_entries: ["diesel_entries"] as const,
  adblue_entries: ["adblue_entries"] as const,
  vehicle_assignments: ["vehicle_assignments"] as const,
  month_locks: ["month_locks"] as const,
  fuel_stations: ["fuel_stations"] as const,
  adblue_purchases: ["adblue_purchases"] as const,
  adblue_vendors: ["adblue_vendors"] as const,
  tanker_loads: ["tanker_loads"] as const,
  tanker_dispenses: ["tanker_dispenses"] as const,
  tankers: ["tankers"] as const,
  tanker_transfers: ["tanker_transfers"] as const,
  tanker_adjustments: ["tanker_adjustments"] as const,
  industrial_supplies: ["industrial_supplies"] as const,
  tyre_masters: ["tyre_masters"] as const,
  tyre_invoices: ["tyre_invoices"] as const,
  tyre_payments: ["tyre_payments"] as const,
  maintenance_masters: ["maintenance_masters"] as const,
  maintenance_invoices: ["maintenance_invoices"] as const,
  mileage_alerts: ["mileage_alerts"] as const,
  emi_loans: ["emi_loans"] as const,
  emi_deductions: ["emi_deductions"] as const,
  emi_adjustments: ["emi_adjustments"] as const,
  emi_notifications: ["emi_notifications"] as const,
  expenses: ["expenses"] as const,
  brokers: ["brokers"] as const,
  expense_month_locks: ["expense_month_locks"] as const,
  expense_import_batches: ["expense_import_batches"] as const,
  broker_allocations: ["broker_allocations"] as const,
  adblue_payments: ["adblue_payments"] as const,
  invoices: ["invoices"] as const,
  payments: ["payments"] as const,
  settings: ["settings"] as const,
  audit: ["audit"] as const,
  /** Dashboard and Reports figures (server-side): they read nearly every module, so every change refreshes them. */
  reports: ["reports"] as const,
}

/**
 * Which queries to refresh when another user changed a module (the audit trail's module names): shared-database sync.
 * Unknown modules refresh nothing but the audit log.
 */
const MODULE_KEYS: Record<string, (keyof typeof queryKeys)[]> = {
  Diesel: ["diesel_entries", "vehicles", "industrial_supplies", "mileage_alerts"],
  AdBlue: ["adblue_entries", "adblue_purchases", "adblue_vendors", "adblue_payments"],
  "Diesel Tanker": ["tankers", "tanker_loads", "tanker_transfers", "tanker_adjustments", "tanker_dispenses", "diesel_entries"],
  "Fuel Stations": ["fuel_stations", "payments"],
  Payments: ["payments", "invoices"],
  Customers: ["customers"],
  Vehicles: ["vehicles", "vehicle_assignments", "diesel_entries", "adblue_entries"],
  Drivers: ["drivers"],
  Trips: ["trips"],
  Invoices: ["invoices", "trips"],
  Settings: ["settings"],
  "Month Lock": ["month_locks"],
  Tyre: ["tyre_invoices", "tyre_masters", "tyre_payments"],
  Maintenance: ["maintenance_invoices", "maintenance_masters"],
  Expense: ["expenses", "brokers", "expense_month_locks", "expense_import_batches", "broker_allocations"],
  // A data reset (DATA_RESET, e.g. the Production go-live reset script) can change every collection.
  System: Object.keys(queryKeys) as (keyof typeof queryKeys)[],
}
export function keysForModules(modules: string[]) {
  return [...new Set([...modules.flatMap((m) => MODULE_KEYS[m] ?? []), "audit" as const, "reports" as const])]
}

/* ------------------------------------------------------------------ Reads */

export const useCustomers = () => useQuery({ queryKey: queryKeys.customers, queryFn: () => api.customers.list() })
export const useVehicles = () => useQuery({ queryKey: queryKeys.vehicles, queryFn: () => api.vehicles.list() })
export const useDrivers = () => useQuery({ queryKey: queryKeys.drivers, queryFn: () => api.drivers.list() })
export const useTrips = () => useQuery({ queryKey: queryKeys.trips, queryFn: () => api.trips.list() })
export const useAdBlueEntries = () => useQuery({ queryKey: queryKeys.adblue_entries, queryFn: () => api.adblue.list(), select: withRuns })
/** One month's AdBlue entries, as the list reports them (cost, customer) — not the whole history (the customer expense sheet). */
export const useAdBlueMonth = (month: string, enabled = true) => useQuery({ queryKey: [...queryKeys.adblue_entries, "month", month], queryFn: () => api.adblue.listMonth(month), enabled })
/** Every bulk-stock draw (date, litres, order only) — the shared stock, for every role; refreshed with the AdBlue entries. */
export const useAdBlueStockDraws = () => useQuery({ queryKey: [...queryKeys.adblue_entries, "stock"], queryFn: () => api.adblueStock.list() })
/** Registration of every vehicle with an AdBlue entry — the AdBlue page names each record's vehicle (every role). */
export const useAdBlueVehicles = () => useQuery({ queryKey: [...queryKeys.adblue_entries, "vehicles"], queryFn: () => api.adblueVehicles.list() })
/** The AdBlue page's company-wide figures, totals by month only — every role; refreshed with the AdBlue entries and purchases. */
export const useAdBlueTotals = () => useQuery({ queryKey: [...queryKeys.adblue_entries, "totals"], queryFn: () => api.adblueTotals.get() })
export const useVehicleAssignments = () => useQuery({ queryKey: queryKeys.vehicle_assignments, queryFn: () => api.assignments.list() })
export const useFuelStations = () => useQuery({ queryKey: queryKeys.fuel_stations, queryFn: () => api.fuelStations.list() })
// Own key under "payments", so recording any payment refreshes it too.
/** The AdBlue vendor master (bulk and direct purchases, and the source vendor of a stock draw). */
export const useAdBlueVendors = () => useQuery({ queryKey: queryKeys.adblue_vendors, queryFn: () => api.adblueVendors.list() })
export const useAdBluePurchases = () => useQuery({ queryKey: queryKeys.adblue_purchases, queryFn: () => api.adbluePurchases.list() })
export const useTankerLoads = () => useQuery({ queryKey: queryKeys.tanker_loads, queryFn: () => api.tankerLoads.list() })
export const useTankerDispenses = () => useQuery({ queryKey: queryKeys.tanker_dispenses, queryFn: () => api.tankerDispenses.list() })
export const useTankers = () => useQuery({ queryKey: queryKeys.tankers, queryFn: () => api.tankers.list() })
export const useTankerTransfers = () => useQuery({ queryKey: queryKeys.tanker_transfers, queryFn: () => api.tankerTransfers.list() })
export const useTankerAdjustments = () => useQuery({ queryKey: queryKeys.tanker_adjustments, queryFn: () => api.tankerAdjustments.list() })
export const useMonthLocks = () => useQuery({ queryKey: queryKeys.month_locks, queryFn: () => api.monthLocks.list() })
export const useDieselEntries = (enabled = true) => useQuery({ queryKey: queryKeys.diesel_entries, queryFn: () => api.diesel.list(), enabled })

/*
 * Diesel by slice (30 Nov 2026): a month, one vehicle, or the tanker fills — each its own cache entry under
 * "diesel_entries", so every Diesel save and the change feed (Diesel, Diesel Tanker, Vehicles) invalidate them all, and
 * only the ones on screen are fetched again. A month once loaded is reused by every page that needs it.
 */
/** Months with fills and each customer's latest change (the month lists, the landing cards' "updated"). */
export const useDieselSummary = (enabled = true) => useQuery({ queryKey: [...queryKeys.diesel_entries, "summary"], queryFn: () => api.diesel.summary(), enabled })
/** One vehicle's fills, all months (vehicle pages, the entry dialog's odometer order, the tyre form's reading). */
export const useDieselVehicle = (vehicleId: string | null | undefined) =>
  useQuery({ queryKey: [...queryKeys.diesel_entries, "vehicle", vehicleId], queryFn: () => api.diesel.listVehicle(vehicleId!), enabled: !!vehicleId })
/** Every tanker fill (tanker stock, the Diesel Tankers page). */
export const useTankerFills = (enabled = true) => useQuery({ queryKey: [...queryKeys.diesel_entries, "tankers"], queryFn: () => api.diesel.listTankerFills(), enabled })
/** Fills summed per station, company and month — the station ledger (Fuel Stations, payables) without every fill. */
export const useStationMonths = (enabled = true) => useQuery({ queryKey: [...queryKeys.diesel_entries, "stationMonths"], queryFn: () => api.diesel.stationMonths(), enabled })
/** Dashboard figures, worked out on the server for the period and company (only the figures are sent). */
// Keyed by today's date (India): "This month", "FY to date"… end today, so a new day is a new query (useToday re-renders at midnight).
export function useDashboardFigures(preset: PeriodPreset, scope: CompanyScope) {
  const today = useToday()
  return useQuery({ queryKey: [...queryKeys.reports, "dashboard", preset, scope, today], queryFn: () => api.reports.dashboard(preset, scope), placeholderData: keepPreviousData })
}
/** Reports figures, worked out on the server for the period and company. */
export function useReportFigures(preset: PeriodPreset, scope: CompanyScope, enabled = true) {
  const today = useToday()
  return useQuery({ queryKey: [...queryKeys.reports, "figures", preset, scope, today], queryFn: () => api.reports.figures(preset, scope), placeholderData: keepPreviousData, enabled })
}
/** Each pump's latest rate (the entry dialog's suggestion). */
export const useDieselLastRates = () => useQuery({ queryKey: [...queryKeys.diesel_entries, "rates"], queryFn: () => api.diesel.lastRates() })

/**
 * Which fills a screen loads: every fill ("all": ledgers, reports), none, the tanker fills, some months, or one vehicle's.
 * A month list also loads the summary, so the Diesel index still knows every month and each customer's latest change.
 */
export type DieselScope = "all" | "none" | "tankers" | { months: string[] } | { vehicleId: string }
const NO_FILLS: DieselEntry[] = []
// Months merged back into the full list's order, so every figure and list comes out exactly as from all fills.
const combineMonths = (rs: UseQueryResult<DieselEntry[]>[]) => ({ data: rs.every((r) => r.data) ? rs.flatMap((r) => r.data!).sort(enteredOrder) : undefined, isLoading: rs.some((r) => r.isLoading), error: rs.find((r) => r.error)?.error })

export function useDieselScope(scope: DieselScope): { diesel: DieselEntry[] | undefined; summary: DieselSummaryRow[] | undefined; isLoading: boolean; error: unknown } {
  const months = typeof scope === "object" && "months" in scope ? [...new Set(scope.months)].sort() : []
  const vehicleId = typeof scope === "object" && "vehicleId" in scope ? scope.vehicleId : null
  const all = useDieselEntries(scope === "all")
  const summary = useDieselSummary(months.length > 0)
  // Months the summary shows without a fill are empty: not asked for (the summary refreshes with every Diesel change).
  const withFills = summary.data ? new Set(summary.data.map((r) => r.month)) : null
  const fetched = withFills ? months.filter((m) => withFills.has(m)) : []
  const byMonth = useQueries({ queries: fetched.map((m) => ({ queryKey: [...queryKeys.diesel_entries, "month", m], queryFn: () => api.diesel.listMonth(m) })), combine: combineMonths })
  const vehicle = useDieselVehicle(vehicleId)
  const tankers = useTankerFills(scope === "tankers")
  const picked = scope === "all" ? all : scope === "tankers" ? tankers : vehicleId ? vehicle : months.length ? byMonth : null
  const fills = picked ? picked.data : NO_FILLS
  return {
    diesel: months.length && !summary.data ? undefined : fills, // a month list is ready with its summary
    summary: months.length ? summary.data : undefined,
    isLoading: !!picked?.isLoading || (months.length > 0 && summary.isLoading),
    error: picked?.error ?? (months.length ? summary.error : null),
  }
}
export const useInvoices = () => useQuery({ queryKey: queryKeys.invoices, queryFn: () => api.invoices.list() })
export const usePayments = () => useQuery({ queryKey: queryKeys.payments, queryFn: () => api.payments.list() })
export const useSettings = () => useQuery({ queryKey: queryKeys.settings, queryFn: () => api.settings.get() })

/* ------------------------------------------------------------------ Audit trail (read-only) */

/** Central Audit Log — the API refuses every role but the Owner. */
export const AUDIT_PAGE_SIZE = 50
/**
 * Audit Log pages are fetched one at a time (50 rows) and kept: going back to a visited page shows it without a request.
 * Every write and the shared-database change feed invalidate the "audit" key (a new event shifts every page by one), so
 * a page is fetched again only when it is on screen or visited again — never all pages at once. The default 5-minute
 * staleTime (providers.tsx) also picks up what the feed can't report (another session's review adds no audit event).
 */
const AUDIT_CACHE = { gcTime: 30 * 60_000 }
export const useAuditPage = (filter: AuditSqlFilter, page: number, enabled = true) =>
  useQuery({ queryKey: [...queryKeys.audit, "page", filter, page], queryFn: () => api.audit.page({ ...filter, offset: page * AUDIT_PAGE_SIZE, limit: AUDIT_PAGE_SIZE }), enabled, placeholderData: keepPreviousData, ...AUDIT_CACHE })
/** The Audit Log's user and module filter lists. */
export const useAuditOptions = (enabled = true) => useQuery({ queryKey: [...queryKeys.audit, "options"], queryFn: () => api.audit.options(), enabled, ...AUDIT_CACHE })
/** One vehicle's deletions still to review since the last reset (vehicle page's red count) — a filtered page, not the log. */
export function useVehicleDeletionsToReview(vehicleId: string, enabled: boolean) {
  const filter: AuditSqlFilter = { needsReview: true, vehicleId, sinceReset: true } // no placeholder: never another vehicle's rows
  return useQuery({ queryKey: [...queryKeys.audit, "page", filter, 0], queryFn: () => api.audit.page({ ...filter, offset: 0, limit: AUDIT_PAGE_SIZE }), enabled, ...AUDIT_CACHE })
}
/** Ids of edited records, for the "Edited" badge. */
export const useEditedIds = () => useQuery({ queryKey: [...queryKeys.audit, "edited"], queryFn: () => api.audit.editedIds(), select: (ids) => new Set(ids) })
/** Unreviewed deletion events — the Owner's Audit Log badge. Only fetched for the Owner (the API refuses others). */
export const useUnreviewedDeletions = (enabled: boolean) => useQuery({ queryKey: [...queryKeys.audit, "unreviewed"], queryFn: () => api.audit.unreviewedDeletions(), enabled })

/**
 * Diesel → mileage alerts (owner, 4 Dec 2026): every flag, open and history — for the roles that add or edit Diesel only
 * (the API refuses the others, so no other role loads them). The badges: unread count, else a dot for read (alertBadge).
 */
export function useMileageAlerts() {
  const can = useCan()
  return useQuery({ queryKey: queryKeys.mileage_alerts, queryFn: () => api.mileageAlerts.list(), enabled: can("diesel", "edit") })
}
/** "Mark as read" — explicit; out of every count, a dot while unresolved. Returns how many were marked. */
export function useReviewMileageAlerts() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: (ids: string[]) => api.mileageAlerts.markReviewed(ids), onSuccess: () => invalidate("mileage_alerts"), onError })
}

/* ------------------------------------------------------------------ Finance → EMI (owner, 5 Dec 2026) */

/** EMI is Dev's only and lives in this browser only for now: nothing is loaded for anyone else, or on the shared database. */
export function useEmiEnabled() {
  const can = useCan()
  return can("emi") && !isSharedBackend
}
export function useEmiLoans() {
  const on = useEmiEnabled()
  return useQuery({ queryKey: queryKeys.emi_loans, queryFn: () => api.emiLoans.list(), enabled: on })
}
export function useEmiDeductions() {
  const on = useEmiEnabled()
  return useQuery({ queryKey: queryKeys.emi_deductions, queryFn: () => api.emiDeductions.list(), enabled: on })
}
export function useEmiAdjustments() {
  const on = useEmiEnabled()
  return useQuery({ queryKey: queryKeys.emi_adjustments, queryFn: () => api.emiAdjustments.list(), enabled: on })
}
export function useEmiNotifications() {
  const on = useEmiEnabled()
  return useQuery({ queryKey: queryKeys.emi_notifications, queryFn: () => api.emiNotifications.list(), enabled: on })
}
const EMI_COLLECTIONS = ["emi_loans", "emi_deductions", "emi_adjustments", "emi_notifications"] as const
/** Import the previewed loans (then whatever is already due is processed). */
export function useEmiImport() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: (x: { bytes: Uint8Array; file: string; countsAsOf: string; confirmBalances: boolean }) => api.emiLoans.importApply(x.bytes, x.file, x.countsAsOf, x.confirmBalances), onSuccess: () => invalidate(...EMI_COLLECTIONS), onError })
}
export function useEmiCorrect() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: (x: { id: string; field: Parameters<typeof api.emiLoans.correct>[1]; value: unknown; reason: string }) => api.emiLoans.correct(x.id, x.field, x.value, x.reason), onSuccess: () => invalidate(...EMI_COLLECTIONS), onError })
}
export function useEmiAdjust() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: (x: { deductionId: string; actualAmount: number; reason: string }) => api.emiDeductions.adjust(x.deductionId, x.actualAmount, x.reason), onSuccess: () => invalidate(...EMI_COLLECTIONS), onError })
}
export function useEmiMarkRead() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: (ids: string[]) => api.emiNotifications.markRead(ids), onSuccess: () => invalidate("emi_notifications"), onError })
}
/** Runs the automatic processing (no toast on failure: it is retried at the next trigger). Refreshes EMI when anything was processed. */
export function useEmiProcess() {
  const invalidate = useInvalidate()
  return async () => {
    const created = await api.emiProcessing.run()
    if (created.length) await invalidate(...EMI_COLLECTIONS)
    return created
  }
}

/** Owner: mark deletion events reviewed (never changes or hides the events). */
export function useMarkReviewed() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (eventIds: string[]) => api.audit.markReviewed(eventIds),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.audit }),
    onError,
  })
}

/** Dry run of restoring a deletion — eligibility, what changes, possible duplicate. Owner only. */
export const useRestoreCheck = (eventId: string | null) =>
  useQuery({ queryKey: [...queryKeys.audit, "restore-check", eventId], queryFn: () => api.audit.checkRestore(eventId!), enabled: !!eventId })

/** Owner: Restore / Push Back a deleted record. Any collection may change, so everything refreshes. */
export function useRestoreDeleted() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ eventId, reason, confirmNotDuplicate }: { eventId: string; reason: string; confirmNotDuplicate?: boolean }) => api.audit.restoreDeleted(eventId, reason, { confirmNotDuplicate }),
    onSuccess: () => qc.invalidateQueries(),
    onError,
  })
}

/** One record's history, loaded when the history dialog opens. */
export const useRecordHistory = (recordId: string, enabled: boolean) => useQuery({ queryKey: [...queryKeys.audit, "record", recordId], queryFn: () => api.audit.history(recordId), enabled })

/**
 * Everything, scoped to the selected company. Analytics screens use this; when the
 * backend exists these become dedicated report endpoints.
 */
/**
 * `diesel`: which fills to load (DieselScope); `stationMonths`: also the station ledger's monthly sums, so payables and
 * ledgers stay whole when `diesel` is only some months.
 */
export function useDataset(opts?: { allCompanies?: boolean; diesel?: DieselScope; stationMonths?: boolean }): { data: Dataset | undefined; isLoading: boolean; error: unknown } {
  const [selectedScope] = useCompanyScope()
  // Diesel is organised by customer, never by internal legal entity.
  const scope = opts?.allCompanies ? "GROUP" : selectedScope
  const qs = [useSettings(), useCustomers(), useVehicles(), useDrivers(), useTrips(), useInvoices(), usePayments(), useVehicleAssignments(), useFuelStations(), useTankerLoads(), useTankers()] as const
  const [s, c, v, d, t, i, p, va, fs, tl, tk] = qs
  const de = useDieselScope(opts?.diesel ?? "all")
  const sm = useStationMonths(!!opts?.stationMonths)
  const wantSm = !!opts?.stationMonths
  const data = useMemo(() => {
    if (!s.data || !c.data || !v.data || !d.data || !t.data || !de.diesel || !i.data || !p.data || !va.data || !fs.data || !tl.data || !tk.data || (wantSm && !sm.data)) return undefined
    return scopeDataset(
      { settings: s.data, customers: c.data, vehicles: v.data, drivers: d.data, trips: t.data, diesel: de.diesel, dieselSummary: de.summary, ...(wantSm ? { stationMonths: sm.data } : {}), invoices: i.data, payments: p.data, assignments: va.data, fuelStations: fs.data, tankerLoads: tl.data, tankers: tk.data },
      scope
    )
  }, [s.data, c.data, v.data, d.data, t.data, de.diesel, de.summary, wantSm, sm.data, i.data, p.data, va.data, fs.data, tl.data, tk.data, scope])
  return { data, isLoading: qs.some((q) => q.isLoading) || de.isLoading || sm.isLoading, error: qs.find((q) => q.error)?.error ?? de.error ?? sm.error }
}

/* ------------------------------------------------------------------ Writes */

/** Refreshes the given collections — and always the audit trail, since every write adds an event. */
function useInvalidate() {
  const qc = useQueryClient()
  return (...keys: (CollectionKey | "settings")[]) =>
    Promise.all([...keys, "audit" as const, "reports" as const].map((k) => qc.invalidateQueries({ queryKey: queryKeys[k] })))
}

const onError = (e: unknown) => toast.error(e instanceof Error ? e.message : "Something went wrong")

/**
 * Runs an API call carrying the version (`updatedAt`) of the record the user's screen showed — optimistic concurrency
 * (src/lib/versions.ts): if someone else saved it since, the server refuses with a clear message instead of
 * overwriting their change. No version (a new record) = no check.
 */
const v = <T,>(id: string | undefined, version: string | undefined, call: () => T) => withVersions(id ? { [id]: version } : {}, call)

export function useSaveCustomer() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, data, version }: { id?: string; data: NewEntity<Customer>; version?: string }) =>
      v(id, version, () => id ? api.customers.update(id, data) : api.customers.create(data)),
    onSuccess: () => invalidate("customers"),
    onError,
  })
}

export function useUpdateCustomer() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, patch, version }: { id: string; patch: Partial<NewEntity<Customer>>; version?: string }) => v(id, version, () => api.customers.update(id, patch)),
    onSuccess: () => invalidate("customers"),
    onError,
  })
}

/** Archive (soft delete) or restore — records are never removed. */
export function useArchiveCustomer() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, restore, version }: { id: string; restore?: boolean; version?: string }) => v(id, version, () => (restore ? api.customers.restore(id) : api.customers.archive(id))),
    onSuccess: () => invalidate("customers"),
    onError,
  })
}

export function useSaveVehicle() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, data, version }: { id?: string; data: Partial<NewEntity<Vehicle>> & { assignedSince?: string }; version?: string }) =>
      v(id, version, () => id ? api.vehicles.update(id, data) : api.vehicles.create(data as NewEntity<Vehicle>)),
    // A customer change is a transfer: assignments change, and so do the entries' customers from today.
    onSuccess: () => invalidate("vehicles", "vehicle_assignments", "diesel_entries", "adblue_entries"),
    onError,
  })
}

/** Lock state of `month` (yyyy-MM) and whether the current role may add / change data dated in it. */
export function useMonthLock(month: string) {
  const [role] = useRole()
  const locks = useMonthLocks()
  const info = monthLockInfo(month, todayISO(), locks.data ?? [])
  const isOwner = canSetMonthLock(role) // lock / unlock: the Owner and Dev only (the Employee sees the state)
  return { info, isOwner, canEdit: canEditMonth(role, month, todayISO(), locks.data ?? []) } // locked data: Owner and Dev only
}

/** Owner: lock a month early, or unlock a closed month for users. */
export function useSetMonthLock() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ month, state }: { month: string; state: "OPEN" | "LOCKED" }) => api.monthLocks.set(month, state),
    onSuccess: () => invalidate("month_locks"),
    onError,
  })
}

/** Transfer a vehicle to another customer from an effective date (earlier months stay as they were). */
/** `toast: false` — the caller shows the API's explanation itself (the Transfer Vehicle dialog, next to the date). */
export function useTransferVehicle({ toast = true }: { toast?: boolean } = {}) {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, customerId, effectiveDate, reason, version }: { id: string; customerId: string | null; effectiveDate: string; reason?: string; version?: string }) => v(id, version, () => api.vehicles.transfer(id, customerId, effectiveDate, reason)),
    onSuccess: () => invalidate("vehicles", "vehicle_assignments", "diesel_entries", "adblue_entries"),
    onError: toast ? onError : undefined,
  })
}

/**
 * Corrects an assignment's start date (same assignment, customer and history; audited with the reason) — and, for a
 * transfer date, the previous assignment's end. `versions`: both assignments as the screen showed them. No toast on
 * failure: the dialog shows the API's explanation (e.g. an entry the new date would move) next to the date.
 */
export function useCorrectAssignmentStart() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, startDate, reason, versions }: { id: string; startDate: string; reason: string; versions: Record<string, string> }) => withVersions(versions, () => api.assignments.correctStartDate(id, { startDate, reason })),
    onSuccess: () => invalidate("vehicle_assignments", "vehicles", "diesel_entries", "adblue_entries"),
  })
}

export function useArchiveVehicle() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, restore, version }: { id: string; restore?: boolean; version?: string }) => v(id, version, () => (restore ? api.vehicles.restore(id) : api.vehicles.archive(id))),
    onSuccess: () => invalidate("vehicles"),
    onError,
  })
}

/** Drivers: Active / Inactive / Archived — never deleted. */
export function useSetDriverStatus() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, status, version }: { id: string; status: EntityStatus; version?: string }) => v(id, version, () => api.drivers.update(id, { status })),
    onSuccess: () => invalidate("drivers"),
    onError,
  })
}

/** A driver's details (the vehicle page's DL number). */
export function useUpdateDriver() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, patch, version }: { id: string; patch: Partial<NewEntity<Driver>>; version?: string }) => v(id, version, () => api.drivers.update(id, patch)),
    onSuccess: () => invalidate("drivers"),
    onError,
  })
}

/** A driver starts / stops driving a vehicle (vehicle page → Drivers & DL numbers). */
export function useVehicleDriver() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, driverId, date, remove, version }: { id: string; driverId: string; date: string; remove?: boolean; version?: string }) =>
      v(id, version, () => (remove ? api.vehicles.removeDriver(id, driverId, date) : api.vehicles.addDriver(id, driverId, date))),
    onSuccess: () => invalidate("vehicles"),
    onError,
  })
}

/** A vehicle moves to VT / VTHPL from a date (dated company history, owner 27 Nov 2026). */
export function useChangeVehicleCompany() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, companyCode, effectiveDate, version }: { id: string; companyCode: CompanyCode; effectiveDate: string; version?: string }) => v(id, version, () => api.vehicles.changeCompany(id, companyCode, effectiveDate)),
    onSuccess: () => invalidate("vehicles"),
    onError,
  })
}

export function useSaveDriver() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: (data: NewEntity<Driver>) => api.drivers.create(data),
    onSuccess: () => invalidate("drivers"),
    onError,
  })
}

export function useSaveTrip() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, data, reason, version }: { id?: string; data: TripInput; reason?: string; version?: string }) =>
      v(id, version, () => id ? api.trips.update(id, data, reason) : api.trips.create(data)),
    onSuccess: () => invalidate("trips"),
    onError,
  })
}

export function useDeleteTrip() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: ({ id, reason, version }: { id: string; reason: string; version?: string }) => v(id, version, () => api.trips.remove(id, reason)), onSuccess: () => invalidate("trips"), onError })
}

export function useUpdateDiesel() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, data, reason, version }: { id: string; data: Parameters<typeof api.diesel.update>[1]; reason?: string; version?: string }) => v(id, version, () => api.diesel.update(id, data, reason)),
    onSuccess: () => invalidate("diesel_entries", "vehicles", "mileage_alerts"), // a corrected reading can change the vehicle's last known km; a save re-checks its mileage
    onError,
  })
}

export function useCreateDiesel() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: api.diesel.create,
    onSuccess: () => invalidate("diesel_entries", "vehicles", "mileage_alerts"),
    onError,
  })
}

export function useDeleteDiesel() {
  const invalidate = useInvalidate()
  // Tanker fills return litres to the tanker; vehicles' "last known km" is unaffected.
  return useMutation({ mutationFn: ({ id, reason, version }: { id: string; reason: string; version?: string }) => v(id, version, () => api.diesel.remove(id, reason)), onSuccess: () => invalidate("diesel_entries", "vehicles", "mileage_alerts"), onError })
}

export function useCreateInvoice() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: (input: InvoiceDraftInput) => api.invoices.create(input),
    onSuccess: () => invalidate("invoices", "trips"),
    onError,
  })
}

export function useInvoiceAction() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, action, reason, version }: { id: string; action: "issue" | "cancel"; reason?: string; version?: string }) =>
      v(id, version, () => action === "issue" ? api.invoices.issue(id) : api.invoices.cancel(id, reason)),
    onSuccess: () => invalidate("invoices", "trips"),
    onError,
  })
}

export function useCreatePayment() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: (input: Omit<NewEntity<Payment>, "paymentNo">) => api.payments.create(input),
    onSuccess: () => invalidate("payments"),
    onError,
  })
}

export function useDeletePayment() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: ({ id, reason, version }: { id: string; reason: string; version?: string }) => v(id, version, () => api.payments.remove(id, reason)), onSuccess: () => invalidate("payments"), onError })
}

export function useUpdateSettings() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: (patch: Partial<Settings>) => api.settings.update(patch),
    onSuccess: () => invalidate("settings"),
    onError,
  })
}

export function useAdminAction() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ action, expenses }: { action: "reset" | "clear"; expenses?: boolean }) => (action === "reset" ? api.admin.resetDemoData() : api.admin.clearAllData({ expenses })),
    // Every cached query (Expense lists, allocations and brokers included) refetches from the cleared storage.
    onSuccess: () => qc.invalidateQueries(),
    onError,
  })
}

/** This browser's Expense records per collection (Clear all data's option; one-off read). */
export const fetchLocalExpenseCounts = () => api.admin.localExpenseCounts()

/** The full backup file, for download (one-off read, not cached). */
export const fetchBackup = () => api.admin.exportBackup()

/** Every module's list, for the business CSV export (one-off reads through the API, not cached). */
export const fetchBusinessData = () => loadBusinessData(api)

/** What a restore would do to this browser's Expense data (one-off read when a file is picked). */
export const fetchRestorePlan = (data: unknown) => api.admin.restorePlan(data)

/** Replaces all data from a backup / prepared import file (Owner and Dev; refused in the API for others). */
export function useRestoreBackup() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ data, fileName, expenses }: { data: unknown; fileName: string; expenses?: { confirmLocalOnly: number } }) => api.admin.restoreBackup(data, fileName, expenses ? { expenses } : {}),
    onSuccess: () => qc.invalidateQueries(),
    onError,
  })
}

/* ------------------------------------------------------------------ Inline master-list creation */

/** Adds a vehicle type to the master list (settings) and returns its code. */
export function useCreateVehicleType() {
  const save = useUpdateSettings()
  return async (name: string, mileage?: number) => {
    const { vehicleTypes } = await api.settings.get()
    const base = name.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "") || "TYPE"
    let code = base
    for (let i = 2; vehicleTypes.some((t) => t.code === code); i++) code = `${base}_${i}`
    const n = name.toLowerCase()
    const category = /truck|hcv|lcv|tipper|trailer|lorry/.test(n) ? "TRUCK" : /car|taxi|sedan|suv/.test(n) ? "CAR" : /van|traveller|tempo/.test(n) ? "VAN" : /pickup|pick-up|auto|ace/.test(n) ? "PICKUP" : "BUS"
    await save.mutateAsync({ vehicleTypes: [...vehicleTypes, { code, name, category, defaultSeats: null, defaultMileage: mileage || 5 }] })
    return code
  }
}

/** Creates a driver with just a name (details can be filled later) and returns its id. */
export function useCreateDriverByName() {
  const save = useSaveDriver()
  // No company: a driver's company follows from the vehicles they drive (owner, 27 Nov 2026).
  return async (name: string) => {
    const d = await save.mutateAsync({ name, phone: "", licenseNo: "", licenseValidTill: "", companyCode: null, status: "ACTIVE" })
    return d.id
  }
}

/**
 * Creates a fuel station in the one master list (vt:fuelStations) and returns its id. Used by the
 * Diesel / AdBlue entry dialogs and the Fuel Stations page — an existing name returns that station.
 */
export function useCreateFuelStation() {
  const invalidate = useInvalidate()
  return async (name: string, details?: { location?: string; creditDays?: number }) => {
    try {
      const station = await api.fuelStations.create({ name, ...details })
      await invalidate("fuel_stations")
      return station.id
    } catch (e) {
      // Not a useMutation, so nothing else reports it: every caller (Fuel Stations, the Diesel and tanker-load dialogs'
      // inline "Create …") would otherwise fail silently and leave the dialog waiting.
      onError(e)
      throw e
    }
  }
}

export function useUpdateFuelStation() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, patch, version }: { id: string; patch: { name: string; location: string; creditDays: number }; version?: string }) => v(id, version, () => api.fuelStations.update(id, patch)),
    onSuccess: () => invalidate("fuel_stations"),
    onError,
  })
}

/**
 * Fresh-start opening balances (31 Oct 2026 baseline), Owner / Dev: a station's opening balance, one tanker's
 * opening stock. Never purchases or payments.
 */
export function useSetStationOpeningBalance() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, amount, date, version }: { id: string; amount: number; date: string; version?: string }) => v(id, version, () => api.fuelStations.setOpeningBalance(id, { amount, date })),
    onSuccess: () => invalidate("fuel_stations"),
    onError,
  })
}
export function useCreateTankerOpening() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: (input: Parameters<typeof api.tankerLoads.createOpening>[0]) => api.tankerLoads.createOpening(input), onSuccess: () => invalidate("tanker_loads", "diesel_entries"), onError })
}
/** Records a payment to a fuel station (a payment voucher — reduces the station's balance). */
export function useAddFuelStationPayment() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: (input: Parameters<typeof api.fuelStationPayments.create>[0]) => api.fuelStationPayments.create(input),
    onSuccess: () => invalidate("payments"),
    onError,
  })
}

export function useUpdateFuelStationPayment() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, patch, reason, version }: { id: string; patch: Parameters<typeof api.fuelStationPayments.update>[1]; reason?: string; version?: string }) => v(id, version, () => api.fuelStationPayments.update(id, patch, reason)),
    onSuccess: () => invalidate("payments"),
    onError,
  })
}

/** TDS on a station's bills for a month (0.1%, dated the month's last day) — one per station per month. */
export function useRecordStationTds() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: (input: Parameters<typeof api.fuelStationPayments.recordTds>[0]) => api.fuelStationPayments.recordTds(input), onSuccess: () => invalidate("payments"), onError })
}

export function useDeleteFuelStationPayment() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: ({ id, reason, version }: { id: string; reason: string; version?: string }) => v(id, version, () => api.fuelStationPayments.remove(id, reason)), onSuccess: () => invalidate("payments"), onError })
}

/** Diesel Tanker: loads in, external dispenses out. Tanker-sourced fills' cost changes too (diesel_entries). */
export function useSaveTankerLoad() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, data, reason, version }: { id?: string; data: TankerLoadInput; reason?: string; version?: string }) => v(id, version, () => (id ? api.tankerLoads.update(id, data, reason) : api.tankerLoads.create(data))),
    onSuccess: () => invalidate("tanker_loads", "diesel_entries"),
    onError,
  })
}
export function useDeleteTankerLoad() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: ({ id, reason, version }: { id: string; reason: string; version?: string }) => v(id, version, () => api.tankerLoads.remove(id, reason)), onSuccess: () => invalidate("tanker_loads", "diesel_entries"), onError })
}
export function useDeleteTankerDispense() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: ({ id, reason, version }: { id: string; reason: string; version?: string }) => v(id, version, () => api.tankerDispenses.remove(id, reason)), onSuccess: () => invalidate("tanker_dispenses", "diesel_entries"), onError })
}

/** Tanker master: add / edit, archive / restore. */
export function useSaveTanker() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, data, version }: { id?: string; data: TankerInput; version?: string }) => v(id, version, () => (id ? api.tankers.update(id, data) : api.tankers.create(data))),
    onSuccess: () => invalidate("tankers"),
    onError,
  })
}
export function useArchiveTanker() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: ({ id, restore, version }: { id: string; restore?: boolean; version?: string }) => v(id, version, () => (restore ? api.tankers.restore(id) : api.tankers.archive(id))), onSuccess: () => invalidate("tankers"), onError })
}
/** Diesel moved between tankers (never a purchase). */
/** Add a transfer, or correct one (`id`: diesel:edit — Owner, Dev, Employee). */
export function useSaveTankerTransfer() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: ({ id, data, reason, version }: { id?: string; data: TankerTransferInput; reason?: string; version?: string }) => v(id, version, () => (id ? api.tankerTransfers.update(id, data, reason) : api.tankerTransfers.create(data))), onSuccess: () => invalidate("tanker_transfers", "diesel_entries"), onError })
}
export function useDeleteTankerTransfer() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: ({ id, reason, version }: { id: string; reason: string; version?: string }) => v(id, version, () => api.tankerTransfers.remove(id, reason)), onSuccess: () => invalidate("tanker_transfers", "diesel_entries"), onError })
}
/** Stock corrections with a mandatory reason — added, or corrected (`id`). */
export function useSaveTankerAdjustment() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: ({ id, data, reason, version }: { id?: string; data: TankerAdjustmentInput; reason?: string; version?: string }) => v(id, version, () => (id ? api.tankerAdjustments.update(id, data, reason) : api.tankerAdjustments.create(data))), onSuccess: () => invalidate("tanker_adjustments", "diesel_entries"), onError })
}
export function useDeleteTankerAdjustment() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: ({ id, reason, version }: { id: string; reason: string; version?: string }) => v(id, version, () => api.tankerAdjustments.remove(id, reason)), onSuccess: () => invalidate("tanker_adjustments", "diesel_entries"), onError })
}

/** Add / edit an AdBlue vendor. */
export function useSaveAdBlueVendor() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, data, version }: { id?: string; data: AdBlueVendorInput; version?: string }) => v(id, version, () => (id ? api.adblueVendors.update(id, data) : api.adblueVendors.create(data))),
    onSuccess: () => invalidate("adblue_vendors", "adblue_purchases", "adblue_entries"),
    onError,
  })
}

/** Archive or restore an AdBlue vendor (never deleted). */
export function useArchiveAdBlueVendor() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, restore, version }: { id: string; restore?: boolean; version?: string }) => v(id, version, () => (restore ? api.adblueVendors.restore(id) : api.adblueVendors.archive(id))),
    onSuccess: () => invalidate("adblue_vendors"),
    onError,
  })
}

/** Creates an AdBlue vendor from the pickers' inline "Create …" and returns its id. */
export function useCreateAdBlueVendorByName() {
  const save = useSaveAdBlueVendor()
  return async (name: string) => (await save.mutateAsync({ data: { name, defaultRate: null } })).id
}

/** AdBlue bulk purchase (add / edit). Stock and the FIFO cost of later draws change too. */
export function useSaveAdBluePurchase() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, data, reason, version }: { id?: string; data: AdBluePurchaseInput; reason?: string; version?: string }) => v(id, version, () => (id ? api.adbluePurchases.update(id, data, reason) : api.adbluePurchases.create(data))),
    onSuccess: () => invalidate("adblue_purchases", "adblue_entries", "adblue_payments"), // a new purchase may carry its first payment
    onError,
  })
}

export function useDeleteAdBluePurchase() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: ({ id, reason, version }: { id: string; reason: string; version?: string }) => v(id, version, () => api.adbluePurchases.remove(id, reason)), onSuccess: () => invalidate("adblue_purchases", "adblue_entries"), onError })
}

/** AdBlue supplier payments (the Owner, Dev and Employee — `enabled` false for anyone else: the API would refuse). */
export const useAdBluePayments = (enabled = true) => useQuery({ queryKey: queryKeys.adblue_payments, queryFn: () => api.adbluePayments.list(), enabled })
export function useCreateAdBluePayment() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: (data: AdBluePaymentInput) => api.adbluePayments.create(data), onSuccess: () => invalidate("adblue_payments"), onError })
}
export function useUpdateAdBluePayment() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, data, reason, version }: { id: string; data: Parameters<typeof api.adbluePayments.update>[1]; reason?: string; version?: string }) => v(id, version, () => api.adbluePayments.update(id, data, reason)),
    onSuccess: () => invalidate("adblue_payments"),
    onError,
  })
}
export function useAllocateAdBluePayment() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, allocations, version }: { id: string; allocations: { purchaseId: string; amount: number }[]; version?: string }) => v(id, version, () => api.adbluePayments.allocate(id, allocations)),
    onSuccess: () => invalidate("adblue_payments"),
    onError,
  })
}
/** Apply a vendor's advance credit to its purchases (no new payment: allocations added to the payments holding it). */
export function useApplyAdBlueAdvance() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: ({ vendorId, allocations }: { vendorId: string; allocations: { purchaseId: string; amount: number }[] }) => api.adbluePayments.applyAdvance(vendorId, allocations), onSuccess: () => invalidate("adblue_payments"), onError })
}
/** Delete a payment permanently (Owner / Dev, with a reason): it and its allocations are removed; the audit event keeps it. */
export function useDeleteAdBluePayment() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: ({ id, reason, version }: { id: string; reason: string; version?: string }) => v(id, version, () => api.adbluePayments.remove(id, reason)), onSuccess: () => invalidate("adblue_payments"), onError })
}

/** Archive (soft delete) or restore a fuel station. */
export function useArchiveFuelStation() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, restore, version }: { id: string; restore?: boolean; version?: string }) => v(id, version, () => (restore ? api.fuelStations.restore(id) : api.fuelStations.archive(id))),
    onSuccess: () => invalidate("fuel_stations"),
    onError,
  })
}

export function useDeleteAdBlue() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: ({ id, reason, version }: { id: string; reason: string; version?: string }) => v(id, version, () => api.adblue.remove(id, reason)), onSuccess: () => invalidate("adblue_entries"), onError })
}

export function useSaveAdBlue() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, data, reason, version }: { id?: string; data: AdBlueInput; reason?: string; version?: string }) => v(id, version, () => (id ? api.adblue.update(id, data, reason) : api.adblue.create(data))),
    onSuccess: () => invalidate("adblue_entries", "adblue_payments"),
    onError,
  })
}

/* ------------------------------------------------------------------ Industrial Diesel Supply (owner, 12 Nov 2026) */

export const useIndustrialSupplies = () => useQuery({ queryKey: queryKeys.industrial_supplies, queryFn: () => api.industrialSupplies.list() })

/** Add (no id) or edit (id + reason) a customer's industrial supply. */
export function useSaveIndustrialSupply() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, data, reason, version }: { id?: string; data: IndustrialSupplyInput; reason?: string; version?: string }) =>
      v(id, version, () => (id ? api.industrialSupplies.update(id, data, reason ?? "") : api.industrialSupplies.create(data))),
    onSuccess: () => invalidate("industrial_supplies"),
    onError,
  })
}

export function useDeleteIndustrialSupply() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: ({ id, reason, version }: { id: string; reason: string; version?: string }) => v(id, version, () => api.industrialSupplies.remove(id, reason)), onSuccess: () => invalidate("industrial_supplies"), onError })
}

/* ------------------------------------------------------------------ Tyre Data (owner, 17 Nov 2026) */

export const useTyreMasters = () => useQuery({ queryKey: queryKeys.tyre_masters, queryFn: () => api.tyreMasters.list() })
export const useTyreInvoices = (enabled = true) => useQuery({ queryKey: queryKeys.tyre_invoices, queryFn: () => api.tyreInvoices.list(), enabled })

/** Add (no id) or rename (id) a supplier, repair type, tyre brand or size. */
export function useSaveTyreMaster() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, data, version }: { id?: string; data: TyreMasterInput; version?: string }) => v(id, version, () => (id ? api.tyreMasters.update(id, { name: data.name }) : api.tyreMasters.create(data))),
    onSuccess: () => invalidate("tyre_masters"),
    onError,
  })
}

/** For a picker's "Create …": adds the value and returns its id. */
export function useCreateTyreMaster(kind: TyreMasterInput["kind"]) {
  const save = useSaveTyreMaster()
  return async (name: string) => (await save.mutateAsync({ data: { kind, name } })).id
}

export function useArchiveTyreMaster() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, restore, version }: { id: string; restore?: boolean; version?: string }) => v(id, version, () => (restore ? api.tyreMasters.restore(id) : api.tyreMasters.archive(id))),
    onSuccess: () => invalidate("tyre_masters"),
    onError,
  })
}

/** Add (no id) or edit (id, optional reason) a tyre invoice with its lines — one transaction. */
export function useSaveTyreInvoice() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, data, reason, version }: { id?: string; data: TyreInvoiceInput; reason?: string; version?: string }) => v(id, version, () => (id ? api.tyreInvoices.update(id, data, reason) : api.tyreInvoices.create(data))),
    onSuccess: () => invalidate("tyre_invoices", "tyre_payments"), // a new invoice may carry its first payment
    onError,
  })
}

export const useTyrePayments = () => useQuery({ queryKey: queryKeys.tyre_payments, queryFn: () => api.tyrePayments.list() })

/** Record a payment to a tyre supplier (allocations + explicit advance). */
export function useCreateTyrePayment() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: (data: TyrePaymentInput) => api.tyrePayments.create(data), onSuccess: () => invalidate("tyre_payments"), onError })
}

/** Correct a payment (tyres:edit): fields, TDS and — when sent — its allocations; reason for a financial change. */
export function useUpdateTyrePayment() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, data, reason, version }: { id: string; data: Parameters<typeof api.tyrePayments.update>[1]; reason?: string; version?: string }) => v(id, version, () => api.tyrePayments.update(id, data, reason)),
    onSuccess: () => invalidate("tyre_payments"),
    onError,
  })
}

/** Apply a payment's advance credit to invoices (adds allocations only). */
export function useAllocateTyrePayment() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, allocations, version }: { id: string; allocations: { invoiceId: string; amount: number }[]; version?: string }) => v(id, version, () => api.tyrePayments.allocate(id, allocations)),
    onSuccess: () => invalidate("tyre_payments"),
    onError,
  })
}

/** Delete a payment permanently (Owner / Dev, with a reason): it and its allocations are removed; the audit event keeps it. */
export function useDeleteTyrePayment() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: ({ id, reason, version }: { id: string; reason: string; version?: string }) => v(id, version, () => api.tyrePayments.remove(id, reason)), onSuccess: () => invalidate("tyre_payments"), onError })
}

export function useDeleteTyreInvoice() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: ({ id, reason, version }: { id: string; reason: string; version?: string }) => v(id, version, () => api.tyreInvoices.remove(id, reason)), onSuccess: () => invalidate("tyre_invoices"), onError })
}

/* ------------------------------------------------------------------ Vehicle Service → Maintenance (owner, 2 / 4 Dec 2026) */

/** Only for roles with Maintenance (Dev, Owner, Employee, EMP 1) — the API refuses the AdBlue profiles. */
export function useMaintenanceInvoices() {
  const can = useCan()
  return useQuery({ queryKey: queryKeys.maintenance_invoices, queryFn: () => api.maintenance.list(), enabled: can("maintenance") })
}
export function useMaintenanceMasters() {
  const can = useCan()
  return useQuery({ queryKey: queryKeys.maintenance_masters, queryFn: () => api.maintenanceMasters.list(), enabled: can("maintenance") })
}

/** Add (no id) or edit (id, reason for a financial change) a bill with its item lines — one transaction. */
export function useSaveMaintenanceInvoice() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, data, reason, version }: { id?: string; data: MaintenanceInvoiceInput; reason?: string; version?: string }) => v(id, version, () => (id ? api.maintenance.update(id, data, reason) : api.maintenance.create(data))),
    onSuccess: () => invalidate("maintenance_invoices"),
    onError,
  })
}

/**
 * Bill files removed from the database (a deleted bill, a removed file) or never finished are removed from Storage by
 * the server as the signed-in user (POST /api/erp/maintenance-files): only the Owner / Dev may (Storage rules); for
 * others it only expires unfinished uploads. Harmless to repeat; a failure is retried by the next pass.
 */
export async function cleanupMaintenanceFiles(): Promise<{ removed: number; pending: number } | null> {
  if (!isSharedBackend) return null
  const res = await fetch("/api/erp/maintenance-files", { method: "POST", cache: "no-store" })
  return res.ok ? ((await res.json()) as { removed: number; pending: number }) : null
}

/** Permanent deletion of a bill (Owner / Dev, with a reason): its items and file records go; its files leave Storage. */
export function useDeleteMaintenanceInvoice() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: async ({ id, reason, version }: { id: string; reason: string; version?: string }) => {
      await v(id, version, () => api.maintenance.remove(id, reason))
      await cleanupMaintenanceFiles().catch(() => null) // queued in the database; a failed pass is retried later
    },
    onSuccess: () => invalidate("maintenance_invoices"),
    onError,
  })
}

/**
 * Adds files to a saved bill, one by one: the API records each (PENDING, its path built from ids), the browser uploads it
 * straight to the private bucket with the user's own session (Storage rules: only this account, for 24 h, never
 * overwritten), then the API confirms it (the database checks the stored object). A file that fails stays unfinished and
 * is removed automatically after 24 hours. Returns the names that failed, with why.
 */
export function useAddMaintenanceFiles() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: async ({ invoiceId, files }: { invoiceId: string; files: File[] }) => {
      const failed: string[] = []
      if (!files.length) return failed
      const storage = (await import("@/lib/supabase/client")).createClient().storage.from("maintenance-bills")
      for (const file of files) {
        try {
          const a = await api.maintenance.addAttachment(invoiceId, { fileName: file.name, mimeType: file.type, sizeBytes: file.size })
          const up = await storage.upload(a.storagePath, file, { upsert: false, contentType: a.mimeType })
          if (up.error) throw new Error(up.error.message)
          await api.maintenance.confirmAttachment(invoiceId, a.id)
        } catch (e) {
          failed.push(`${file.name} — ${e instanceof Error ? e.message : String(e)}`)
        }
      }
      return failed
    },
    onSettled: () => invalidate("maintenance_invoices"),
  })
}

/** A short-lived (5-minute) private link to a stored bill file — Storage checks the role's Maintenance access. */
export async function maintenanceFileUrl(storagePath: string, download?: string) {
  const { data, error } = await (await import("@/lib/supabase/client")).createClient().storage.from("maintenance-bills").createSignedUrl(storagePath, 300, download ? { download } : undefined)
  if (error || !data) throw new Error(error?.message ?? "The file can't be opened right now.")
  return data.signedUrl
}

/** Remove one file (Owner / Dev, with a reason): its record goes, the file leaves Storage. */
export function useRemoveMaintenanceFile() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: async ({ invoiceId, attachmentId, reason }: { invoiceId: string; attachmentId: string; reason: string }) => {
      await api.maintenance.removeAttachment(invoiceId, attachmentId, reason)
      await cleanupMaintenanceFiles().catch(() => null)
    },
    onSuccess: () => invalidate("maintenance_invoices"),
    onError,
  })
}

/** Add (no id) or rename (id) a supplier / workshop or maintenance item. */
export function useSaveMaintenanceMaster() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, kind, name, version }: { id?: string; kind: MaintenanceMasterKind; name: string; version?: string }) => v(id, version, () => (id ? api.maintenanceMasters.update(id, { name }) : api.maintenanceMasters.create({ kind, name }))),
    onSuccess: () => invalidate("maintenance_masters"),
    onError,
  })
}
export function useArchiveMaintenanceMaster() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, restore, version }: { id: string; restore?: boolean; version?: string }) => v(id, version, () => (restore ? api.maintenanceMasters.restore(id) : api.maintenanceMasters.archive(id))),
    onSuccess: () => invalidate("maintenance_masters"),
    onError,
  })
}

/* ------------------------------------------------------------------ Expense (Phase 1: browser backend only) */

/** Only for roles that may view Expense (Dev while it is unreleased) — the API refuses the others. */
export function useExpenses() {
  const can = useCan()
  return useQuery({ queryKey: queryKeys.expenses, queryFn: () => api.expenses.list(), enabled: can("expenses") })
}

export function useSaveExpense() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, data, reason, version, confirmSameDay, spot, allocate }: { id?: string; data: ExpenseInput; reason?: string; version?: string; confirmSameDay?: boolean } & Pick<Parameters<typeof api.expenses.create>[1] & object, "spot" | "allocate">) =>
      v(id, version, () => (id ? api.expenses.update(id, data, reason, { confirmSameDay }) : api.expenses.create(data, { confirmSameDay, spot, allocate }))),
    onSuccess: () => invalidate("expenses", "broker_allocations"),
    // A second identical broker payment (PossibleDuplicateError) is answered by the payment dialog's own confirmation.
    onError: (e: unknown) => (e instanceof PossibleDuplicateError ? undefined : onError(e)),
  })
}

/** Broker Charges → which payments settled which bills (2 Dec 2026); Broker Charges viewers only. */
export function useBrokerAllocations() {
  const [role] = useRole()
  return useQuery({ queryKey: queryKeys.broker_allocations, queryFn: () => api.brokerAllocations.list(), enabled: expenseSectionAllowed(role, "BROKER") })
}
/** Allocate a payment's unallocated part (an advance) — FIFO or to chosen bills; one request id per dialog. */
export function useAllocateBrokerPayment() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ paymentId, allocate, requestId }: { paymentId: string; allocate: "FIFO" | { billId: string; amount: number }[]; requestId: string }) => api.brokerAllocations.create(paymentId, allocate, requestId),
    onSuccess: () => invalidate("broker_allocations", "expenses"),
    onError,
  })
}

/** Expense import (Phase 2B; Dev, shared database): applied batches, dry runs and apply / rollback. */
export function useExpenseImports() {
  const can = useCan()
  return useQuery({ queryKey: queryKeys.expense_import_batches, queryFn: () => api.expenseImport.list(), enabled: can("system") })
}
export function useExpenseImportPlan() {
  return useMutation({ mutationFn: ({ file, label }: { file: unknown; label: string }) => api.expenseImport.importPlan(file, label), onError })
}
export function useApplyExpenseImport() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: ({ file, label }: { file: unknown; label: string }) => api.expenseImport.importApply(file, label), onSuccess: () => invalidate("expenses", "brokers", "expense_month_locks", "expense_import_batches"), onError })
}
export function useExpenseRollbackPlan() {
  return useMutation({ mutationFn: (batchId: string) => api.expenseImport.rollbackPlan(batchId), onError })
}
export function useApplyExpenseRollback() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: ({ batchId, reason }: { batchId: string; reason: string }) => api.expenseImport.rollbackApply(batchId, reason), onSuccess: () => invalidate("expenses", "expense_import_batches"), onError })
}

/** Expense months locked after review (owner, 25 Nov 2026), for roles that may view Expense. */
export function useExpenseMonthLocks() {
  const can = useCan()
  return useQuery({ queryKey: queryKeys.expense_month_locks, queryFn: () => api.expenseMonths.list(), enabled: can("expenses") })
}

/** Lock Month: one section's month becomes read-only (no unlock in Phase 1). */
export function useLockExpenseMonth() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: ({ section, month }: { section: ExpenseSection; month: string }) => api.expenseMonths.lock(section, month), onSuccess: () => invalidate("expense_month_locks", "expenses"), onError })
}

/** The broker list (Broker Charges entry form), for roles that may view Expense. */
export function useBrokers() {
  const can = useCan()
  return useQuery({ queryKey: queryKeys.brokers, queryFn: () => api.brokers.list(), enabled: can("expenses") })
}

/** Add New Broker: saves the name (duplicates refused, spaces / case ignored) and returns the broker. */
export function useCreateBroker() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: (name: string) => api.brokers.create(name), onSuccess: () => invalidate("brokers"), onError })
}

export function useDeleteExpense() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: ({ id, reason, version }: { id: string; reason: string; version?: string }) => v(id, version, () => api.expenses.remove(id, reason)), onSuccess: () => invalidate("expenses", "broker_allocations"), onError })
}

/* ------------------------------------------------------------------ Go-live openings (owner, 3 Nov 2026) — Owner / Dev */

/** AdBlue already on hand when records begin (stock and value; never "AdBlue Purchased"). */
export function useCreateAdBlueOpening() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: (input: Parameters<typeof api.adbluePurchases.createOpening>[0]) => api.adbluePurchases.createOpening(input), onSuccess: () => invalidate("adblue_purchases", "adblue_entries"), onError })
}
/** An invoice still unpaid when records begin: original number and dates, the amount outstanding. */
export function useCreateOpeningInvoice() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: (input: Parameters<typeof api.invoices.createOpening>[0]) => api.invoices.createOpening(input), onSuccess: () => invalidate("invoices"), onError })
}
/** The odometer at the vehicle's last fill before records begin (the first fill's KM Run starts from it). */
export function useSetOpeningOdometer() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: ({ id, km, date, version }: { id: string; km: number | null; date: string; version?: string }) => v(id, version, () => api.vehicles.setOpeningOdometer(id, { km, date })),
    onSuccess: () => invalidate("vehicles", "diesel_entries"),
    onError,
  })
}
/** Go-live setup: the three company tankers and their vehicle records, if missing. */
export function useSetupTankerMasters() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: () => api.admin.setupTankerMasters(), onSuccess: () => invalidate("tankers", "vehicles"), onError })
}
