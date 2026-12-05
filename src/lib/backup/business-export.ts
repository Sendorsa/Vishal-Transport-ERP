/**
 * Settings → Data → Export Complete Database (CSV) — the BUSINESS export (owner, 4 Dec 2026): the ERP's data as its screens
 * present it, one CSV per module list, all in one ZIP. Not database tables: readable labels, ids resolved to names, and
 * the derived figures the screens show (KM since last fill, mileage, ledgers, outstanding, status), calculated by the
 * same domain functions the pages use. The technical, restorable copy is the Complete database backup (JSON).
 *
 * The data comes from the ERP's own reads (`api.*.list()`), so it is exactly what the signed-in role may see, already as
 * the screens get it: each fill's / AdBlue entry's customer from the vehicle's assignment on its date, tanker fills saved
 * without a rate at the tanker's average cost, AdBlue stock draws at their FIFO cost.
 *
 * One-to-many data gets its own file (invoice lines, tyre invoice lines, payment allocations, route rates, vehicle
 * histories), so no total is ever repeated on several rows. Every record of every list is included — archived, ended
 * and historical ones too; nothing is filtered by status or period.
 */
import { withRuns } from "@/domain/adblue"
import { NO_VENDOR_LABEL } from "@/domain/adblue-inventory"
import { ALLOCATION_STATUS_LABEL as ADBLUE_ALLOCATION_LABEL, allocationStatus as adblueAllocationStatus, gstOf, paidByPurchase, PAYABLE_KIND_LABEL, payablesOf, payableLabel, purchasePay, PURCHASE_PAY_LABEL, purchaseValue, settledOf as adblueSettled, unallocated as adblueUnallocated, vendorAccounts as adblueAccounts } from "@/domain/adblue-payments"
import { categoryName, invoiceViews } from "@/domain/analytics"
import { vehicleDrivers } from "@/domain/compliance"
import { fillMileage, previousOdometers } from "@/domain/diesel"
import { effectiveAmount, EMI_STATUS_LABEL, loanState } from "@/domain/emi"
import { currentDeployment } from "@/domain/drivers"
import { BILL_STATUS_LABEL, BROKER_ENTRY_LABEL, EXPENSE_SECTIONS, allocatedFromPayment, allocatedToBill, billOutstanding, billStatus, brokerAccounts, customerOfRecord, customerOnDate, isBrokerBill, isBrokerPayment, paymentAdvance, textKey, validityOf, VALIDITY_LABEL } from "@/domain/expenses"
import { PRICING_MODELS } from "@/domain/pricing"
import { invoiceTotals as maintenanceTotals, OFFICE_LABEL as MAINTENANCE_OFFICE } from "@/domain/maintenance"
import { historyOf } from "@/domain/status-history"
import { ledgerFor, openingOf, stationLedger } from "@/domain/station-ledger"
import { fillAmount, isStockPool, isTankerFill, loadsAsStationPurchases, tankerLabel, tankerLedger, tankerMoves, tankerOf, valueTankers } from "@/domain/tanker"
import { ALLOCATION_STATUS_LABEL as TYRE_ALLOCATION_LABEL, allocationStatus as tyreAllocationStatus, invoicePay, kmRun, OFFICE_LABEL, paidByInvoice, PAY_STATUS_LABEL, settledOf as tyreSettled, TYRE_MASTER_LABEL, tyreTotals, unallocated as tyreUnallocated } from "@/domain/tyre"
import { statusLabel } from "@/components/shared/status-badge"
import { businessUnitLabel, fuelLabel } from "@/lib/constants"
import { csvField } from "@/lib/csv"
import { monthKey, round2 } from "@/lib/format"
import { roleLabel } from "@/lib/permissions"
import type { AdBlueEntry, AdBluePayment, AdBluePurchase, AdBlueVendor, BrokerAllocation, Broker, Customer, DieselEntry, Driver, Expense, ExpenseMonthLock, ExpenseSection, FuelStation, IndustrialSupply, Invoice, MonthLock, Payment, Role, Settings, Tanker, TankerAdjustment, TankerDispense, TankerLoad, TankerTransfer, Trip, TyreInvoice, TyreMaster, TyrePayment, Vehicle, VehicleAssignment, MaintenanceInvoice, MaintenanceMaster, MileageAlert, EmiAdjustment, EmiDeduction, EmiLoan, EmiNotification } from "@/lib/types"
import type { api as Api } from "@/lib/api"
import { zipStored } from "./zip"

/** Everything the export reads — the ERP's lists as `api.*.list()` returns them. */
export interface BusinessData {
  settings: Settings
  customers: Customer[]
  vehicles: Vehicle[]
  drivers: Driver[]
  assignments: VehicleAssignment[]
  trips: Trip[]
  diesel: DieselEntry[]
  fuelStations: FuelStation[]
  tankers: Tanker[]
  tankerLoads: TankerLoad[]
  tankerDispenses: TankerDispense[]
  tankerTransfers: TankerTransfer[]
  tankerAdjustments: TankerAdjustment[]
  industrialSupplies: IndustrialSupply[]
  adblue: AdBlueEntry[]
  adbluePurchases: AdBluePurchase[]
  adblueVendors: AdBlueVendor[]
  adbluePayments: AdBluePayment[]
  tyreMasters: TyreMaster[]
  tyreInvoices: TyreInvoice[]
  tyrePayments: TyrePayment[]
  maintenanceMasters: MaintenanceMaster[]
  maintenanceInvoices: MaintenanceInvoice[]
  mileageAlerts: MileageAlert[]
  expenses: Expense[]
  brokers: Broker[]
  brokerAllocations: BrokerAllocation[]
  expenseMonthLocks: ExpenseMonthLock[]
  invoices: Invoice[]
  payments: Payment[]
  monthLocks: MonthLock[]
  /** Finance → EMI (5 Dec 2026): null where it isn't kept (the shared database — EMI is browser data only for now). */
  emi: { loans: EmiLoan[]; deductions: EmiDeduction[]; adjustments: EmiAdjustment[]; notifications: EmiNotification[] } | null
}

/**
 * Every list, through the ERP's API: one gated read (api.admin.businessData — Dev and the Owner only, refused on the
 * server for every other role), which reads each module's list as its screen does, with the role's permissions.
 */
export const loadBusinessData = (api: typeof Api): Promise<BusinessData> => api.admin.businessData()

export type Cell = string | number | null | undefined
export interface CsvTable {
  /** Path in the ZIP, e.g. "fuel/diesel-entries.csv". */
  file: string
  module: string
  description: string
  columns: string[]
  rows: Cell[][]
}

/** One file: one row per item, `spec` = [column label, value] in column order. */
function sheet<T>(file: string, module: string, description: string, items: T[], spec: [string, (x: T) => Cell][]): CsvTable {
  return { file, module, description, columns: spec.map(([c]) => c), rows: items.map((x) => spec.map(([, f]) => f(x))) }
}

const yes = (b: boolean | null | undefined) => (b ? "Yes" : "No")
const join = (xs: (string | null | undefined)[]) => xs.filter(Boolean).join("; ")
const byDate = <T extends { date: string; createdAt?: string; id: string }>(xs: T[]) =>
  [...xs].sort((a, b) => a.date.localeCompare(b.date) || (a.createdAt ?? "").localeCompare(b.createdAt ?? "") || a.id.localeCompare(b.id))
const sum = <T,>(xs: T[], f: (x: T) => number) => round2(xs.reduce((t, x) => t + f(x), 0))
const taxTypeLabel = (t: string) => (t === "IGST" ? "IGST" : t === "CGST_SGST" ? "CGST + SGST" : t)

/** Every module's CSV files, built from the ERP's data (`today`: India date — status, overdue days, ledger months). */
export function buildBusinessTables(d: BusinessData, today: string): CsvTable[] {
  const customer = new Map(d.customers.map((c) => [c.id, c]))
  const vehicle = new Map(d.vehicles.map((v) => [v.id, v]))
  const driver = new Map(d.drivers.map((x) => [x.id, x]))
  const station = new Map(d.fuelStations.map((s) => [s.id, s]))
  const tanker = new Map(d.tankers.map((t) => [t.id, t]))
  const trip = new Map(d.trips.map((t) => [t.id, t]))
  const invoice = new Map(d.invoices.map((i) => [i.id, i]))
  const master = new Map(d.tyreMasters.map((m) => [m.id, m]))
  const adVendor = new Map(d.adblueVendors.map((v) => [v.id, v]))
  const tyreInvoice = new Map(d.tyreInvoices.map((i) => [i.id, i]))
  const expense = new Map(d.expenses.map((x) => [x.id, x]))
  const vehicleType = new Map(d.settings.vehicleTypes.map((t) => [t.code, t.name]))
  const cust = (id: string | null | undefined, none = "") => (id ? (customer.get(id)?.name ?? `Unknown customer (${id})`) : none)
  const reg = (id: string | null | undefined) => (id ? (vehicle.get(id)?.regNo ?? `Unknown vehicle (${id})`) : "")
  const drv = (id: string | null | undefined) => (id ? (driver.get(id)?.name ?? `Unknown driver (${id})`) : "")
  const stn = (id: string | null | undefined) => (id ? (station.get(id)?.name ?? `Unknown fuel station (${id})`) : "")
  const tnk = (id: string) => (tanker.get(id) ? tankerLabel(tanker.get(id)!) : `Unknown tanker (${id})`)
  const mst = (id: string | null | undefined) => (id ? (master.get(id)?.name ?? `Unknown (${id})`) : "")
  const adv = (id: string | null | undefined) => (id ? (adVendor.get(id)?.name ?? `Unknown vendor (${id})`) : "")
  const typeName = (code: string) => vehicleType.get(code) ?? code

  /* ------------------------------------------------------------------ Operations */
  const openAssignment = new Map(d.assignments.filter((a) => a.endDate === null).map((a) => [a.vehicleId, a]))
  const vehicles = [...d.vehicles].sort((a, b) => a.regNo.localeCompare(b.regNo))
  const customers = [...d.customers].sort((a, b) => a.name.localeCompare(b.name))
  const views = invoiceViews({ invoices: d.invoices, payments: d.payments } as Parameters<typeof invoiceViews>[0], today)
  const outstandingOf = (customerId: string) => sum(views.filter((v) => v.customerId === customerId), (v) => v.outstanding)

  const tables: CsvTable[] = [
    sheet("operations/customers.csv", "Operations → Customers", "Every customer (all statuses), with its pricing terms and invoice outstanding today.", customers, [
      ["Customer", (c) => c.name],
      ["Short Name", (c) => c.shortName],
      ["Code", (c) => c.code],
      ["Legal Name", (c) => c.legalName],
      ["Company", (c) => c.companyCode],
      ["Business", (c) => businessUnitLabel(c.businessUnit)],
      ["Pricing", (c) => PRICING_MODELS[c.pricing.model]?.label ?? c.pricing.model],
      ["Rate", (c) => c.pricing.rate],
      ["Included Km", (c) => c.pricing.includedKm],
      ["Extra Km Rate", (c) => c.pricing.extraKmRate],
      ["Driver Bata", (c) => c.pricing.driverBata],
      ["GSTIN", (c) => c.gstin],
      ["City", (c) => c.city],
      ["State", (c) => c.state],
      ["State Code", (c) => c.stateCode],
      ["Contact Person", (c) => c.contactName],
      ["Phone", (c) => c.phone],
      ["Email", (c) => c.email],
      ["Credit Days", (c) => c.creditDays],
      ["Outstanding", (c) => outstandingOf(c.id)],
      ["Status", (c) => statusLabel(c.status)],
      ["Notes", (c) => c.notes],
    ]),
    sheet(
      "operations/customer-route-rates.csv",
      "Operations → Customers",
      "Each customer's route rates (one row per route).",
      customers.flatMap((c) => c.pricing.routes.map((r) => ({ c, r }))),
      [
        ["Customer", (x) => x.c.name],
        ["Route", (x) => x.r.route],
        ["Distance (km)", (x) => x.r.distanceKm],
        ["Rate", (x) => x.r.rate],
      ]
    ),
    sheet("operations/vehicles.csv", "Operations → Vehicles", "Every vehicle (all statuses): where it is deployed now, its drivers, documents and go-live opening odometer.", vehicles, [
      ["Vehicle Number", (v) => v.regNo],
      ["Company", (v) => v.companyCode],
      ["Deployed at", (v) => (v.assignedCustomerId ? cust(v.assignedCustomerId) : "Spare")],
      ["Assigned Since", (v) => openAssignment.get(v.id)?.startDate],
      ["Vehicle Type", (v) => typeName(v.typeCode)],
      ["Make", (v) => v.make],
      ["Model", (v) => v.model],
      ["Year", (v) => v.year || null],
      ["Seats", (v) => v.seats],
      ["Fuel Type", (v) => fuelLabel(v.fuelType)],
      ["Ownership", (v) => statusLabel(v.ownership)],
      ["Owner Name", (v) => v.ownerName],
      ["Driver", (v) => (v.defaultDriverId ? drv(v.defaultDriverId) : v.ownership === "ATTACHED" ? "Owner's driver" : "")],
      ["Current Drivers", (v) => join(vehicleDrivers(v, d.drivers).map((x) => x.driver.name))],
      ["Standard Mileage (km/L)", (v) => v.mileageKmpl],
      ["Odometer (km)", (v) => v.odometerKm],
      ["Opening Odometer (km)", (v) => v.openingOdometerKm],
      ["Opening Odometer Date", (v) => v.openingOdometerDate],
      ["Insurance Provider", (v) => v.insurance?.provider],
      ["Policy Number", (v) => v.insurance?.policyNo],
      ["Insurance Valid Till", (v) => v.insurance?.validTill],
      ["Insurance Premium", (v) => v.insurance?.premium],
      ["Road Tax Valid Till", (v) => v.roadTax?.validTill],
      ["Road Tax Amount", (v) => v.roadTax?.amount],
      ["Road Tax Period", (v) => (v.roadTax?.period === "ANNUAL" ? "Annual" : v.roadTax?.period === "QUARTERLY" ? "Quarterly" : v.roadTax?.period)],
      ["Fitness Valid Till", (v) => v.fitnessValidTill],
      ["Permit Valid Till", (v) => v.permitValidTill],
      ["PUC Valid Till", (v) => v.pucValidTill],
      ["EMI Amount", (v) => v.emiAmount],
      ["Status", (v) => statusLabel(v.status)],
      ["Notes", (v) => v.notes],
    ]),
    sheet(
      "operations/vehicle-assignments.csv",
      "Operations → Vehicles (assignment history)",
      "Which customer each vehicle worked for, and when (Vehicle Assignment History). Blank To = current.",
      [...d.assignments].sort((a, b) => reg(a.vehicleId).localeCompare(reg(b.vehicleId)) || a.startDate.localeCompare(b.startDate)),
      [
        ["Vehicle Number", (a) => reg(a.vehicleId)],
        ["Customer", (a) => cust(a.customerId, "Spare")],
        ["From", (a) => a.startDate],
        ["To", (a) => a.endDate],
        ["Status", (a) => (a.endDate === null ? "Current" : "Ended")],
      ]
    ),
    sheet(
      "operations/vehicle-drivers.csv",
      "Operations → Vehicles (driver history)",
      "Who drove each vehicle, and when. Blank To = drives it now.",
      vehicles.flatMap((v) => [...(v.driverPeriods ?? [])].sort((a, b) => a.startDate.localeCompare(b.startDate)).map((p) => ({ v, p }))),
      [
        ["Vehicle Number", (x) => x.v.regNo],
        ["Driver", (x) => drv(x.p.driverId)],
        ["DL Number", (x) => driver.get(x.p.driverId)?.licenseNo],
        ["From", (x) => x.p.startDate],
        ["To", (x) => x.p.endDate],
      ]
    ),
    sheet(
      "operations/vehicle-company-history.csv",
      "Operations → Vehicles (company history)",
      "The company (VT / VTHPL) each vehicle belonged to, and when — recorded company changes only. Blank To = now.",
      vehicles.flatMap((v) => [...(v.companyPeriods ?? [])].sort((a, b) => a.startDate.localeCompare(b.startDate)).map((p) => ({ v, p }))),
      [
        ["Vehicle Number", (x) => x.v.regNo],
        ["Company", (x) => x.p.companyCode],
        ["From", (x) => x.p.startDate],
        ["To", (x) => x.p.endDate],
      ]
    ),
    sheet(
      "operations/vehicle-document-alerts.csv",
      "Operations → Vehicles (resolved document alerts)",
      "Document expiry alerts that ended because the expiry date was updated (kept as history).",
      vehicles.flatMap((v) => (v.documentAlertHistory ?? []).map((a) => ({ v, a }))),
      [
        ["Vehicle Number", (x) => x.v.regNo],
        ["Document", (x) => x.a.document],
        ["Registration at the Time", (x) => x.a.regNo],
        ["Expiry Date", (x) => x.a.expiryDate],
        ["Alert Date", (x) => x.a.alertDate],
        ["Updated To", (x) => x.a.newExpiryDate ?? "Not recorded"],
        ["Resolved At (UTC)", (x) => x.a.resolvedAt],
      ]
    ),
    sheet(
      "operations/status-history.csv",
      "Operations → Customers / Vehicles (status history)",
      "Each customer's and vehicle's dated status periods (Active, Inactive, Archived, In workshop). Blank To = current.",
      [
        ...customers.flatMap((c) => historyOf(c).map((p) => ({ kind: "Customer", name: c.name, p }))),
        ...vehicles.flatMap((v) => historyOf(v).map((p) => ({ kind: "Vehicle", name: v.regNo, p }))),
      ],
      [
        ["Record Type", (x) => x.kind],
        ["Name", (x) => x.name],
        ["Status", (x) => statusLabel(x.p.status)],
        ["From", (x) => x.p.startDate],
        ["To", (x) => x.p.endDate],
      ]
    ),
    sheet("operations/drivers.csv", "Operations → Drivers", "Every driver (all statuses), with the company and vehicles they drive today.", [...d.drivers].sort((a, b) => a.name.localeCompare(b.name)), [
      ["Driver", (x) => x.name],
      ["Father's Name", (x) => x.fatherName],
      ["Date of Birth", (x) => x.dateOfBirth],
      ["Address", (x) => x.address],
      ["Phone", (x) => x.phone],
      ["DL Number", (x) => x.licenseNo],
      ["DL Expiry", (x) => x.licenseValidTill],
      ["Current Company", (x) => currentDeployment(x.id, d.vehicles, today).label],
      ["Current Vehicle", (x) => join(currentDeployment(x.id, d.vehicles, today).vehicles.map((v) => v.regNo))],
      ["Company (as recorded, older drivers)", (x) => x.companyCode],
      ["Status", (x) => statusLabel(x.status)],
    ]),
    sheet("operations/trips.csv", "Operations → Trips", "Every trip, with its revenue breakdown and invoice.", byDate(d.trips), [
      ["Date", (t) => t.date],
      ["Trip", (t) => t.tripNo],
      ["Company", (t) => t.companyCode],
      ["Customer", (t) => cust(t.customerId)],
      ["Vehicle", (t) => reg(t.vehicleId)],
      ["Driver", (t) => (t.driverId ? drv(t.driverId) : "Owner-driven")],
      ["Route", (t) => t.route],
      ["Start KM", (t) => t.startKm],
      ["End KM", (t) => t.endKm],
      ["Km", (t) => t.distanceKm],
      ["Pricing", (t) => PRICING_MODELS[t.pricingModel]?.label ?? t.pricingModel],
      ["Base Amount", (t) => t.baseAmount],
      ["Extra Km Amount", (t) => t.extraKmAmount],
      ["Driver Bata", (t) => t.bataAmount],
      ["Toll & Parking", (t) => t.tollParking],
      ["Revenue", (t) => t.revenue],
      ["Status", (t) => statusLabel(t.status === "COMPLETED" ? (t.invoiceId ? "INVOICED" : "UNBILLED") : t.status)],
      ["Invoice", (t) => (t.invoiceId ? (invoice.get(t.invoiceId)?.invoiceNo ?? t.invoiceId) : "")],
      ["Notes", (t) => t.notes],
    ]),
  ]

  /* ------------------------------------------------------------------ Fuel: Diesel */
  const prev = previousOdometers(d.diesel, d.vehicles)
  const tankerRecords = { loads: d.tankerLoads, fills: d.diesel, external: d.tankerDispenses, transfers: d.tankerTransfers, adjustments: d.tankerAdjustments, industrial: d.industrialSupplies }
  const valuation = valueTankers(tankerRecords)
  tables.push(
    sheet("fuel/diesel-entries.csv", "Fuel → Diesel", "Every vehicle fuel entry (Diesel, Petrol, EV), from fuel stations and from the company tankers, with KM since last fill and mileage as the vehicle pages show them.", byDate(d.diesel), [
      ["Date", (e) => e.date],
      ["Vehicle Number", (e) => reg(e.vehicleId)],
      ["Customer", (e) => cust(e.customerId, "Unallocated")],
      ["Company", (e) => e.companyCode],
      ["Source", (e) => (isTankerFill(e) ? `Tanker · ${tnk(tankerOf(e))}` : stn(e.vendorId))],
      ["Fuel Type", (e) => fuelLabel(vehicle.get(e.vehicleId)?.fuelType ?? "DIESEL")],
      ["Quantity", (e) => e.litres],
      ["Unit", (e) => (vehicle.get(e.vehicleId)?.fuelType === "EV" ? "kWh" : "L")],
      ["Rate ₹/L", (e) => e.rate],
      ["Amount", (e) => e.amount],
      ["Rate Basis", (e) => (e.averageCost ? "Tanker average cost (no rate recorded)" : "As recorded")],
      ["Bill No.", (e) => e.billNo],
      ["Previous Odometer", (e) => prev.get(e.id) ?? null],
      ["Odometer", (e) => e.odometerKm],
      ["KM since last fill", (e) => kmSince(e)],
      ["Mileage (km per L / kWh)", (e) => fillMileage(kmSince(e), e.litres)],
      ["Payment", (e) => (isTankerFill(e) ? "From tanker" : statusLabel(e.paymentMode))],
      ["Notes", (e) => e.notes],
    ])
  )
  function kmSince(e: DieselEntry) {
    const p = prev.get(e.id) ?? null
    return p === null || e.odometerKm === null ? null : e.odometerKm - p
  }
  // Mileage alerts (owner, 4 / 5 Dec 2026): every flag — unread, marked as read and cleared (the history).
  tables.push(
    sheet("fuel/diesel-mileage-alerts.csv", "Fuel → Diesel (mileage alerts)", "Fills flagged for a mileage 1.5 km/L or more from the vehicle's expected mileage: unread, marked as read (not yet resolved) and cleared (resolved).", byDate(d.mileageAlerts), [
      ["Date", (a) => a.date],
      ["Vehicle Number", (a) => reg(a.vehicleId)],
      ["Customer", (a) => cust(a.customerId, "Unallocated")],
      ["Recorded Mileage (km/L)", (a) => a.recordedKmpl],
      ["Expected Mileage (km/L)", (a) => a.expectedKmpl],
      ["Deviation (km/L)", (a) => round2(a.recordedKmpl - a.expectedKmpl)],
      ["Direction", (a) => (a.recordedKmpl > a.expectedKmpl ? "Higher than expected" : "Lower than expected")],
      ["Expected From", (a) => (a.basis === "RATED" ? "Rated mileage" : "Recent average (median of earlier fills)")],
      ["Status", (a) => (a.status === "OPEN" ? "Unread" : a.status === "REVIEWED" ? "Marked as read" : "Cleared (edited or deleted)")],
      ["Read At (UTC)", (a) => a.reviewedAt],
      ["Read By", (a) => a.reviewedBy],
      ["Cleared At (UTC)", (a) => a.resolvedAt],
    ])
  )

  /* ------------------------------------------------------------------ Fuel: Fuel Stations */
  const stations = [...d.fuelStations].filter((s) => !s.isTanker).sort((a, b) => a.name.localeCompare(b.name))
  const purchases = [...d.diesel, ...loadsAsStationPurchases(d.tankerLoads, d.tankers)]
  const ledgers = new Map(stations.map((s) => [s.id, stationLedger(s.id, purchases, d.payments, monthKey(today), openingOf(s))]))
  tables.push(
    sheet("fuel/fuel-stations.csv", "Fuel → Fuel Stations", "Every fuel station (all statuses) and its all-time ledger: Opening + Fuel Purchased − Payments Made = Closing Balance (+ = we owe the station).", stations, [
      ["Fuel Station", (s) => s.name],
      ["Location", (s) => s.location],
      ["VT Outlet", (s) => yes(s.isInterCompany)],
      ["Credit Days", (s) => s.creditDays],
      ["Opening Balance", (s) => s.openingBalance ?? null],
      ["Opening Balance Date", (s) => s.openingBalanceDate],
      ["Fuel Purchased", (s) => ledgerFor(ledgers.get(s.id)!).purchased],
      ["Payments Made", (s) => ledgerFor(ledgers.get(s.id)!).paid],
      ["Closing Balance", (s) => ledgerFor(ledgers.get(s.id)!).closing],
      ["Status", (s) => statusLabel(s.status)],
    ]),
    sheet(
      "fuel/fuel-station-ledger.csv",
      "Fuel → Fuel Stations (monthly ledger)",
      "Each station's month-by-month ledger. Payments Made = vouchers + cash at the office + cash at pump + TDS.",
      stations.flatMap((s) => ledgers.get(s.id)!.map((r) => ({ s, r }))),
      [
        ["Fuel Station", (x) => x.s.name],
        ["Month", (x) => x.r.month],
        ["Opening Balance", (x) => x.r.opening],
        ["Fuel Purchased", (x) => x.r.purchased],
        ["Payments Made", (x) => x.r.paid],
        ["Paid by Voucher (bank)", (x) => x.r.vouchers],
        ["Paid in Cash (office)", (x) => x.r.manualCash],
        ["Cash at Pump", (x) => x.r.cashAtPump],
        ["TDS", (x) => x.r.tds],
        ["Closing Balance", (x) => x.r.closing],
      ]
    )
  )

  /* ------------------------------------------------------------------ Fuel: Diesel Tankers */
  const through = monthKey(today)
  const moves = tankerMoves(tankerRecords)
  const tankers = [...d.tankers].sort((a, b) => a.name.localeCompare(b.name))
  tables.push(
    sheet("fuel/tankers.csv", "Fuel → Diesel Tankers", "Every tanker (all statuses) with its stock today at weighted-average cost. A stock pool holds the history recorded before the tankers were split.", tankers, [
      ["Tanker", (t) => t.name],
      ["Registration", (t) => t.regNo],
      ["Kind", (t) => (isStockPool(t) ? "Stock pool (history before tankers were split)" : "Company tanker")],
      ["Vehicle", (t) => reg(t.vehicleId)],
      ["Capacity (L)", (t) => t.capacityLitres],
      ["Current Stock (L)", (t) => round2(valuation.stock.get(t.id)?.litres ?? 0)],
      ["Stock Value", (t) => round2(valuation.stock.get(t.id)?.value ?? 0)],
      ["Average Rate / L", (t) => valuation.stock.get(t.id)?.avgRate ?? null],
      ["Status", (t) => statusLabel(t.status)],
      ["Notes", (t) => t.notes],
    ]),
    sheet(
      "fuel/tanker-ledger.csv",
      "Fuel → Diesel Tankers (monthly ledger)",
      "Each tanker's monthly stock in litres: Opening + Opening Stock + Loaded + Transfers In + Adjustments − Dispensed − Industrial − Transfers Out = Closing.",
      tankers.flatMap((t) => tankerLedger(moves, t.id, through).map((r) => ({ t, r }))),
      [
        ["Tanker", (x) => tankerLabel(x.t)],
        ["Month", (x) => x.r.month],
        ["Opening Inventory (L)", (x) => x.r.opening],
        ["Opening Stock (L)", (x) => x.r.openingStock],
        ["Loaded (L)", (x) => x.r.loaded],
        ["Purchase Cost", (x) => x.r.loadedCost],
        ["Transfers In (L)", (x) => x.r.transferIn],
        ["Transfers Out (L)", (x) => x.r.transferOut],
        ["Adjustments (L)", (x) => x.r.adjusted],
        ["Dispensed (L)", (x) => x.r.dispensed],
        ["Industrial (L)", (x) => x.r.industrial],
        ["Closing Inventory (L)", (x) => x.r.closing],
      ]
    ),
    sheet("fuel/tanker-loads.csv", "Fuel → Diesel Tankers (loads)", "Diesel loaded into the tankers (bought from a fuel station), and opening stock.", byDate(d.tankerLoads), [
      ["Date", (l) => l.date],
      ["Tanker", (l) => tnk(tankerOf(l))],
      ["Supplier / Fuel Station", (l) => (l.opening ? "Opening stock" : stn(l.stationId))],
      ["Invoice", (l) => l.invoiceNo],
      ["Litres Loaded", (l) => l.litres],
      ["Rate / L", (l) => l.rate],
      ["Purchase Cost", (l) => l.amount],
      ["Opening Stock", (l) => yes(l.opening)],
      ["Notes", (l) => l.notes],
    ]),
    sheet("fuel/tanker-dispenses.csv", "Fuel → Diesel Tankers (dispenses)", "Diesel dispensed to vehicles NOT in the ERP, at the tanker's average cost. Fills of registered vehicles from a tanker are in diesel-entries.csv (Source = Tanker).", byDate(d.tankerDispenses), [
      ["Date", (x) => x.date],
      ["Tanker", (x) => tnk(tankerOf(x))],
      ["Vehicle", (x) => x.vehicleNo],
      ["Details", (x) => x.notes],
      ["Litres Dispensed", (x) => x.litres],
      ["Rate / L", (x) => (x.litres ? round2((valuation.costOf.get(x.id) ?? 0) / x.litres) : null)],
      ["Amount", (x) => fillAmount({ id: x.id, litres: x.litres, rate: 0 }, valuation.costOf)],
    ]),
    sheet(
      "fuel/tanker-transfers-adjustments.csv",
      "Fuel → Diesel Tankers (transfers & stock adjustments)",
      "Diesel moved between tankers, and stock corrections (+ adds litres, − removes them).",
      byDate([
        ...d.tankerTransfers.map((t) => ({ id: t.id, date: t.date, createdAt: t.createdAt, type: "Transfer", what: `${tnk(t.fromTankerId)} → ${tnk(t.toTankerId)}`, litres: t.litres, detail: t.notes })),
        ...d.tankerAdjustments.map((a) => ({ id: a.id, date: a.date, createdAt: a.createdAt, type: "Adjustment", what: tnk(a.tankerId), litres: a.litres, detail: a.reason })),
      ]),
      [
        ["Date", (x) => x.date],
        ["Type", (x) => x.type],
        ["Tanker(s)", (x) => x.what],
        ["Litres", (x) => x.litres],
        ["Reason / Notes", (x) => x.detail],
      ]
    ),
    sheet("fuel/industrial-supplies.csv", "Fuel → Diesel (Industrial Use)", "Diesel supplied to customers for industrial use (generators, machinery) — never a vehicle fill.", byDate(d.industrialSupplies), [
      ["Date", (x) => x.date],
      ["Customer", (x) => cust(x.customerId)],
      ["Quantity (L)", (x) => x.litres],
      ["Rate / L", (x) => x.rate],
      ["Total Amount", (x) => x.amount],
      ["Purpose", (x) => x.purpose],
      ["Source tankers", (x) => x.allocations.map((a) => `${tnk(a.tankerId)} ${a.litres} L`).join(" + ")],
      ["Remarks", (x) => x.remarks],
    ]),
    sheet(
      "fuel/industrial-supply-tankers.csv",
      "Fuel → Diesel (Industrial Use)",
      "Which tankers each industrial supply came out of (litres only; the amount is on the supply).",
      byDate(d.industrialSupplies).flatMap((s) => s.allocations.map((a) => ({ s, a }))),
      [
        ["Date", (x) => x.s.date],
        ["Customer", (x) => cust(x.s.customerId)],
        ["Tanker", (x) => tnk(x.a.tankerId)],
        ["Litres", (x) => x.a.litres],
      ]
    )
  )

  /* ------------------------------------------------------------------ AdBlue */
  const paidPurchase = paidByPurchase(d.adbluePayments)
  const payables = new Map(payablesOf(d.adbluePurchases, d.adblue).map((p) => [p.id, p]))
  const adAccounts = new Map(adblueAccounts([...payables.values()], d.adbluePayments).map((a) => [a.vendorId, a]))
  tables.push(
    sheet("adblue/adblue-entries.csv", "AdBlue (vehicle entries)", "Every vehicle AdBlue entry: drawn from stock (FIFO cost from its vendor's batches) or bought directly, with KM run and cost per KM.", byDate(withRuns(d.adblue)), [
      ["Date", (e) => e.date],
      ["Vehicle Number", (e) => reg(e.vehicleId)],
      ["Customer", (e) => cust(e.customerId, "Unallocated")],
      ["Source", (e) => (e.source === "DIRECT" ? "Direct purchase" : "From stock")],
      ["Source Vendor", (e) => e.sourceVendor ?? (e.source === "DIRECT" ? e.vendorName : NO_VENDOR_LABEL)],
      ["Previous Odometer", (e) => e.prevKm],
      ["Odometer", (e) => e.closingKm],
      ["KM Run", (e) => e.kmRun],
      ["AdBlue (L)", (e) => e.quantityLitres],
      ["Rate / L", (e) => e.costRate ?? null],
      ["Cost", (e) => e.amount],
      ["KM / L AdBlue", (e) => (e.kmRun && e.quantityLitres ? Number((e.kmRun / e.quantityLitres).toFixed(1)) : null)],
      ["Cost / KM", (e) => (e.kmRun ? round2(e.amount / e.kmRun) : null)],
      ["Payment", (e) => (e.source === "DIRECT" ? (e.paymentMode === "CREDIT" ? "Credit" : e.paymentMode) : "")],
      ["Fuel Station (older entries)", (e) => stn(e.vendorId)],
      ["Bill / Invoice No.", (e) => e.invoiceNo],
      ["Notes", (e) => e.notes],
    ]),
    sheet("adblue/adblue-purchases.csv", "AdBlue (bulk purchases)", "Bulk AdBlue bought into stock: Purchase Value = Taxable + GST; paid / outstanding from the payments allocated to it.", byDate(d.adbluePurchases), [
      ["Date", (p) => p.date],
      ["Vendor", (p) => p.vendorName || adv(p.adblueVendorId) || NO_VENDOR_LABEL],
      ["Product", (p) => p.product],
      ["Buckets", (p) => p.buckets],
      ["Litres per Bucket", (p) => p.litresPerBucket],
      ["Litres", (p) => p.totalLitres],
      ["Price per Bucket", (p) => p.pricePerBucket],
      ["Taxable", (p) => p.totalCost],
      ["GST %", (p) => p.gstRate ?? 0],
      ["GST", (p) => gstOf(p.totalCost, p.gstRate)],
      ["Purchase Value", (p) => purchaseValue(p)],
      ["Paid", (p) => (p.opening ? null : purchasePay(purchaseValue(p), paidPurchase.get(p.id) ?? 0).paid)],
      ["Outstanding", (p) => (p.opening ? null : purchasePay(purchaseValue(p), paidPurchase.get(p.id) ?? 0).outstanding)],
      ["Payment", (p) => (p.opening ? "Not a purchase (opening stock)" : PURCHASE_PAY_LABEL[purchasePay(purchaseValue(p), paidPurchase.get(p.id) ?? 0).status])],
      ["Voucher / Invoice", (p) => p.invoiceNo],
      ["Opening Stock", (p) => yes(p.opening)],
      ["Notes", (p) => p.notes],
    ]),
    sheet("adblue/adblue-vendors.csv", "AdBlue (vendors)", "Every AdBlue vendor (all statuses) and its account: purchases (bulk + direct on credit), payments, outstanding and advance.", [...d.adblueVendors].sort((a, b) => a.name.localeCompare(b.name)), [
      ["Vendor", (v) => v.name],
      ["Default Rate / L", (v) => v.defaultRate],
      ["Contact Person", (v) => v.contactPerson],
      ["Phone", (v) => v.phone],
      ["Litres Purchased", (v) => adAccounts.get(v.id)?.litres ?? 0],
      ["Purchase Value", (v) => adAccounts.get(v.id)?.purchased ?? 0],
      ["Paid (bank / cash)", (v) => adAccounts.get(v.id)?.cashPaid ?? 0],
      ["TDS", (v) => adAccounts.get(v.id)?.tds ?? 0],
      ["Total Settled", (v) => adAccounts.get(v.id)?.settled ?? 0],
      ["Outstanding", (v) => adAccounts.get(v.id)?.outstanding ?? 0],
      ["Advance", (v) => adAccounts.get(v.id)?.advance ?? 0],
      ["Balance", (v) => adAccounts.get(v.id)?.balance ?? 0],
      ["Status", (v) => statusLabel(v.status)],
      ["Notes", (v) => v.notes],
    ]),
    sheet("adblue/adblue-payments.csv", "AdBlue (vendor payments)", "Payments to AdBlue vendors: Total Settled = Amount Paid + TDS; the unallocated part is an advance.", byDate(d.adbluePayments), [
      ["Payment Date", (p) => p.date],
      ["Vendor", (p) => adv(p.vendorId)],
      ["Amount Paid", (p) => p.amount],
      ["TDS %", (p) => p.tdsRate],
      ["TDS Amount", (p) => p.tdsAmount ?? 0],
      ["Total Settled", (p) => adblueSettled(p)],
      ["Allocated", (p) => round2(adblueSettled(p) - adblueUnallocated(p))],
      ["Advance", (p) => adblueUnallocated(p)],
      ["Payment Mode", (p) => p.mode],
      ["Reference", (p) => p.utr],
      ["Paid By", (p) => p.companyCode],
      ["Status", (p) => ADBLUE_ALLOCATION_LABEL[adblueAllocationStatus(p)]],
      ["Notes", (p) => p.notes],
    ]),
    sheet(
      "adblue/adblue-payment-allocations.csv",
      "AdBlue (vendor payments)",
      "Which purchases each AdBlue payment settled (bulk purchases and direct purchases on credit).",
      byDate(d.adbluePayments).flatMap((p) => p.allocations.map((a) => ({ p, a, x: payables.get(a.purchaseId) }))),
      [
        ["Payment Date", (r) => r.p.date],
        ["Vendor", (r) => adv(r.p.vendorId)],
        ["Payment Reference", (r) => r.p.utr],
        ["Purchase", (r) => (r.x ? payableLabel(r.x) : `Unknown purchase (${r.a.purchaseId})`)],
        ["Purchase Type", (r) => (r.x ? PAYABLE_KIND_LABEL[r.x.kind] : r.a.direct ? "Direct" : "Bulk")],
        ["Vehicle", (r) => reg(r.x?.vehicleId)],
        ["Amount Allocated", (r) => r.a.amount],
      ]
    )
  )

  /* ------------------------------------------------------------------ Vehicle Service → Tyre */
  const tyrePaid = paidByInvoice(d.tyrePayments)
  const tyreView = (x: TyreInvoice) => {
    const totals = tyreTotals(x.items)
    return { totals, pay: invoicePay(totals.grandTotal, tyrePaid.get(x.id) ?? 0) }
  }
  const tyreCompany = (x: TyreInvoice) => (x.office ? OFFICE_LABEL : cust(x.customerId))
  tables.push(
    sheet("vehicle-service/tyre-invoices.csv", "Vehicle Service → Tyre (register)", "Every tyre / repair invoice: totals = Σ its lines; paid / outstanding from the payments allocated to it.", byDate(d.tyreInvoices), [
      ["Date", (x) => x.date],
      ["Bill No.", (x) => x.billNo],
      ["Company", tyreCompany],
      ["Vehicle", (x) => reg(x.vehicleId)],
      ["Vehicle Type", (x) => typeName(vehicle.get(x.vehicleId)?.typeCode ?? "")],
      ["Supplier", (x) => mst(x.supplierId)],
      ["Mode of Purchase", (x) => x.purchaseMode],
      ["Payment Mode", (x) => x.paymentMode],
      ["Payment Details", (x) => x.paymentDetails],
      ["Repair Items", (x) => x.items.length],
      ["Base Value", (x) => tyreView(x).totals.baseValue],
      ["CGST", (x) => tyreView(x).totals.cgst],
      ["SGST", (x) => tyreView(x).totals.sgst],
      ["IGST", (x) => tyreView(x).totals.igst],
      ["Invoice Total", (x) => tyreView(x).totals.grandTotal],
      ["Paid", (x) => tyreView(x).pay.paid],
      ["Outstanding", (x) => tyreView(x).pay.outstanding],
      ["Payment Status", (x) => PAY_STATUS_LABEL[tyreView(x).pay.status]],
      ["Remarks", (x) => x.remarks],
    ]),
    sheet(
      "vehicle-service/tyre-invoice-items.csv",
      "Vehicle Service → Tyre (invoice lines)",
      "Every line of every tyre invoice: base = quantity × rate, GST split by tax type, total = base + GST.",
      byDate(d.tyreInvoices).flatMap((x) => x.items.map((i, n) => ({ x, i, n }))),
      [
        ["Date", (r) => r.x.date],
        ["Bill No.", (r) => r.x.billNo],
        ["Vehicle", (r) => reg(r.x.vehicleId)],
        ["Supplier", (r) => mst(r.x.supplierId)],
        ["Line", (r) => r.n + 1],
        ["Repair Type", (r) => mst(r.i.repairTypeId)],
        ["Brand", (r) => mst(r.i.brandId)],
        ["Size", (r) => mst(r.i.sizeId)],
        ["Tyre Number", (r) => r.i.tyreNumber],
        ["Opening KM", (r) => r.i.openingKm],
        ["Closing KM", (r) => r.i.closingKm],
        ["KM Run", (r) => kmRun(r.i)],
        ["Quantity", (r) => r.i.quantity],
        ["Rate", (r) => r.i.rate],
        ["GST %", (r) => r.i.gstRate],
        ["Tax Type", (r) => taxTypeLabel(r.i.taxType)],
        ["Base Value", (r) => r.i.baseValue],
        ["CGST", (r) => r.i.cgst],
        ["SGST", (r) => r.i.sgst],
        ["IGST", (r) => r.i.igst],
        ["Total Value", (r) => r.i.totalValue],
        ["Removing Number", (r) => r.i.removingNumber],
        ["Remarks", (r) => r.i.remarks],
      ]
    ),
    sheet("vehicle-service/tyre-payments.csv", "Vehicle Service → Tyre (vendor payments)", "Payments to tyre suppliers: Total Settled = Actual Paid + TDS; the unallocated part is an advance.", byDate(d.tyrePayments), [
      ["Payment Date", (p) => p.date],
      ["Vendor", (p) => mst(p.supplierId)],
      ["Reference", (p) => p.utr],
      ["Bill Reference", (p) => p.reference],
      ["Mode", (p) => p.mode],
      ["Total Settled", (p) => tyreSettled(p)],
      ["TDS %", (p) => p.tdsRate ?? null],
      ["TDS Amount", (p) => p.tdsAmount ?? 0],
      ["Actual Paid", (p) => p.amount],
      ["Allocated", (p) => round2(tyreSettled(p) - tyreUnallocated(p))],
      ["Advance", (p) => tyreUnallocated(p)],
      ["Paid By", (p) => p.companyCode],
      ["Status", (p) => TYRE_ALLOCATION_LABEL[tyreAllocationStatus(p)]],
      ["Notes", (p) => p.notes],
    ]),
    sheet(
      "vehicle-service/tyre-payment-allocations.csv",
      "Vehicle Service → Tyre (vendor payments)",
      "Which tyre invoices each payment settled.",
      byDate(d.tyrePayments).flatMap((p) => p.allocations.map((a) => ({ p, a, x: tyreInvoice.get(a.invoiceId) }))),
      [
        ["Payment Date", (r) => r.p.date],
        ["Vendor", (r) => mst(r.p.supplierId)],
        ["Payment Reference", (r) => r.p.utr],
        ["Invoice Bill No.", (r) => r.x?.billNo ?? `Unknown invoice (${r.a.invoiceId})`],
        ["Invoice Date", (r) => r.x?.date],
        ["Vehicle", (r) => reg(r.x?.vehicleId)],
        ["Amount Allocated", (r) => r.a.amount],
      ]
    ),
    sheet("vehicle-service/tyre-masters.csv", "Vehicle Service → Tyre (masters)", "Tyre suppliers, repair types, brands and sizes (archived ones too).", [...d.tyreMasters].sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name)), [
      ["List", (m) => TYRE_MASTER_LABEL[m.kind]?.one ?? m.kind],
      ["Name", (m) => m.name],
      ["Status", (m) => statusLabel(m.status)],
    ])
  )

  /* ------------------------------------------------------------------ Vehicle Service → Maintenance (4 Dec 2026) */
  const mTotals = (x: MaintenanceInvoice) => maintenanceTotals(x)
  const maintenanceBills = byDate(d.maintenanceInvoices)
  tables.push(
    sheet("vehicle-service/maintenance-bills.csv", "Vehicle Service → Maintenance (register)", "Every maintenance bill (deleted bills are gone — the audit log keeps them): totals = Σ its item prices + tax − its discount (taken off after GST).", maintenanceBills, [
      ["Date", (x) => x.date],
      ["Invoice", (x) => x.invoiceNo],
      ["Company", (x) => (x.office ? MAINTENANCE_OFFICE : cust(x.customerId))],
      ["Vehicle", (x) => reg(x.vehicleId)],
      ["Vehicle Type", (x) => typeName(vehicle.get(x.vehicleId)?.typeCode ?? "")],
      ["Supplier / Workshop", (x) => x.supplierName],
      ["Service KM", (x) => x.serviceKm],
      ["Items", (x) => x.items.length],
      ["Base", (x) => mTotals(x).base],
      ["Tax Type", (x) => (x.taxType === "IGST" ? "IGST" : "SGST + CGST")],
      ["Tax Rate %", (x) => x.taxRate],
      ["SGST", (x) => mTotals(x).sgst],
      ["CGST", (x) => mTotals(x).cgst],
      ["IGST", (x) => mTotals(x).igst],
      ["Tax", (x) => mTotals(x).tax],
      // Discount (owner, 5 Dec 2026): taken off after GST — Total = Base + Tax − Discount Amount.
      ["Total Before Discount", (x) => mTotals(x).beforeDiscount],
      ["Discount Type", (x) => (x.discountType === "PERCENT" ? "Percentage" : x.discountType === "AMOUNT" ? "Fixed amount" : "")],
      ["Discount Value", (x) => (x.discountType ? (x.discountValue ?? 0) : null)],
      ["Discount Amount", (x) => mTotals(x).discount],
      ["Total", (x) => mTotals(x).total],
      ["Files", (x) => x.attachments.length],
      ["Remarks", (x) => x.remarks],
    ]),
    sheet(
      "vehicle-service/maintenance-bill-items.csv",
      "Vehicle Service → Maintenance (bill items)",
      "Every item line of every bill (Σ item prices = the bill's Base).",
      maintenanceBills.flatMap((x) => x.items.map((i, n) => ({ x, i, n }))),
      [
        ["Date", (r) => r.x.date],
        ["Invoice", (r) => r.x.invoiceNo],
        ["Vehicle", (r) => reg(r.x.vehicleId)],
        ["Supplier / Workshop", (r) => r.x.supplierName],
        ["Line", (r) => r.n + 1],
        ["Maintenance Item", (r) => r.i.itemName],
        ["Price", (r) => r.i.price],
      ]
    ),
    sheet(
      "vehicle-service/maintenance-bill-files.csv",
      "Vehicle Service → Maintenance (bill files)",
      "Every file attached to a bill (the files themselves are in Supabase Storage — see docs/DATABASE_BACKUP_AND_RESTORE.md).",
      maintenanceBills.flatMap((x) => x.attachments.map((a) => ({ x, a }))),
      [
        ["Date", (r) => r.x.date],
        ["Invoice", (r) => r.x.invoiceNo],
        ["Vehicle", (r) => reg(r.x.vehicleId)],
        ["File", (r) => r.a.fileName],
        ["Type", (r) => (r.a.mimeType === "application/pdf" ? "PDF" : r.a.mimeType === "image/png" ? "PNG" : "JPG")],
        ["Size (bytes)", (r) => r.a.sizeBytes],
        ["Status", (r) => (r.a.status === "STORED" ? "Stored" : "Upload not finished")],
      ]
    ),
    sheet("vehicle-service/maintenance-lists.csv", "Vehicle Service → Maintenance (lists)", "Maintenance suppliers / workshops and items (archived ones too).", [...d.maintenanceMasters].sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name)), [
      ["List", (m) => (m.kind === "SUPPLIER" ? "Supplier / workshop" : "Maintenance item")],
      ["Name", (m) => m.name],
      ["Status", (m) => statusLabel(m.status)],
    ])
  )

  /* ------------------------------------------------------------------ Expense */
  const customerOn = customerOnDate(d.assignments)
  const section = (s: ExpenseSection) => byDate(d.expenses.filter((x) => x.section === s))
  const regs = (x: Expense) => join(x.vehicleIds.map(reg))
  const company = (x: Expense) => cust(customerOfRecord(x, customerOn))
  const validity = (x: Expense) => VALIDITY_LABEL[validityOf(x, d.expenses.filter((y) => y.section === x.section), today)].label
  const allocs = d.brokerAllocations
  const FINE_PAY = { PAID: "Paid", PARTIAL: "Partly paid", UNPAID: "Unpaid" } as const
  tables.push(
    sheet("expense/road-tax.csv", "Expense → Road Tax", "Every road tax payment. Customer Company = the vehicle's customer on the date; Paying Company = who paid.", section("ROAD_TAX"), [
      ["Date", (x) => x.date],
      ["Vehicle Number", regs],
      ["Customer Company", company],
      ["Type", (x) => x.taxType],
      ["Tax From", (x) => x.validFrom],
      ["Tax Valid Till", (x) => x.validTill],
      ["Description", (x) => x.description],
      ["Amount", (x) => x.amount],
      ["Paying Company", (x) => x.companyCode ?? "Not recorded"],
      ["Paying Company Check", (x) => (x.companyConfirmed ? "" : "Check")],
      ["Status", validity],
      ["Remarks", (x) => x.remarks],
    ]),
    sheet("expense/insurance.csv", "Expense → Insurance", "Every insurance premium.", section("INSURANCE"), [
      ["Date", (x) => x.date],
      ["Vehicle Number", regs],
      ["Company", company],
      ["Type", (x) => x.description],
      ["Policy Number", (x) => x.policyNo],
      ["Insurance Provider", (x) => x.provider],
      ["Start Date", (x) => x.validFrom],
      ["Expiry Date", (x) => x.validTill],
      ["Premium Amount", (x) => x.amount],
      ["Payment Mode", (x) => x.paymentMode],
      ["Payment Reference", (x) => x.paymentReference],
      ["Paid By", (x) => x.companyCode],
      ["Status", validity],
      ["Remarks", (x) => x.remarks],
    ]),
    sheet("expense/fitness.csv", "Expense → Fitness", "Every fitness (FC) payment.", section("FITNESS"), [
      ["Date", (x) => x.date],
      ["Vehicle Number", regs],
      ["Company", company],
      ["Type", (x) => x.description],
      ["Valid From", (x) => x.validFrom],
      ["Valid Till", (x) => x.validTill],
      ["Amount", (x) => x.amount],
      ["Paid By", (x) => x.companyCode],
      ["Status", validity],
      ["Remarks", (x) => x.remarks],
    ]),
    sheet("expense/fines.csv", "Expense → Fines", "Every fine, with the driver from the driver master.", section("FINE"), [
      ["Date", (x) => x.date],
      ["Vehicle Number", regs],
      ["Company", company],
      ["Type", (x) => x.taxType],
      ["Driver", (x) => drv(x.driverId)],
      ["DL Number", (x) => (x.driverId ? driver.get(x.driverId)?.licenseNo : "")],
      ["Fine Amount", (x) => x.amount],
      ["Payment Status", (x) => (x.paymentStatus ? FINE_PAY[x.paymentStatus] : "")],
      ["Payment Date", (x) => x.paymentDate],
      ["Payment Mode", (x) => x.paymentMode],
      ["Payment Reference", (x) => x.paymentReference],
      ["Paid By", (x) => x.companyCode],
      ["Description", (x) => x.description],
      ["Remarks", (x) => x.remarks],
    ]),
    sheet("expense/broker-bills.csv", "Expense → Broker Charges (bills)", "Broker bills and opening balances: Outstanding = Bill Amount − Amount Paid on the bill − payments allocated to it.", byDate(d.expenses.filter(isBrokerBill)), [
      ["Date", (x) => x.date],
      ["Vehicle Number", regs],
      ["Vehicles", (x) => x.vehicleCount || x.vehicleIds.length || null],
      ["Company", (x) => x.operatingCompany],
      ["Broker Name", (x) => x.broker],
      ["Type", (x) => BROKER_ENTRY_LABEL[x.entryType ?? "CHARGE"]],
      ["Bill No.", (x) => x.billNo],
      ["Description", (x) => x.description],
      ["Purpose", (x) => x.purpose],
      ["Bill Amount", (x) => x.amount],
      ["Amount Paid on Bill", (x) => x.paidAmount],
      ["Allocated Payments", (x) => allocatedToBill(x.id, allocs)],
      ["Outstanding", (x) => billOutstanding(x, allocs)],
      ["Status", (x) => BILL_STATUS_LABEL[billStatus(x, allocs)]],
      ["Payment Mode", (x) => (x.settlement === "SPOT" ? "Paid on Spot" : x.settlement === "CREDIT" ? "Credit" : "")],
      ["Method", (x) => x.paymentMode],
      ["Payment Reference", (x) => x.paymentReference],
      ["Cleared Date", (x) => x.paymentDate],
      ["Paid By", (x) => x.companyCode],
      ["Remarks", (x) => x.remarks],
    ]),
    sheet("expense/broker-payments.csv", "Expense → Broker Charges (payments)", "Bulk payments to brokers: the part not allocated to bills is an advance with the broker.", byDate(d.expenses.filter(isBrokerPayment)), [
      ["Date", (x) => x.date],
      ["Broker Name", (x) => x.broker],
      ["Payment Amount", (x) => x.paidAmount],
      ["Method", (x) => x.paymentMode],
      ["Reference / Voucher", (x) => x.paymentReference],
      ["Allocated to Bills", (x) => allocatedFromPayment(x.id, allocs)],
      ["Advance", (x) => paymentAdvance(x, allocs)],
      ["Paid By", (x) => x.companyCode],
      ["Remarks", (x) => x.remarks],
    ]),
    sheet(
      "expense/broker-allocations.csv",
      "Expense → Broker Charges (allocations)",
      "Which bills each broker payment settled.",
      byDate(allocs).map((a) => ({ a, pay: expense.get(a.paymentId), bill: expense.get(a.billId) })),
      [
        ["Date", (r) => r.a.date],
        ["Broker Name", (r) => r.pay?.broker ?? r.bill?.broker],
        ["Payment Date", (r) => r.pay?.date ?? `Unknown payment (${r.a.paymentId})`],
        ["Payment Reference", (r) => r.pay?.paymentReference],
        ["Bill Date", (r) => r.bill?.date ?? `Unknown bill (${r.a.billId})`],
        ["Bill No.", (r) => r.bill?.billNo],
        ["Bill Type", (r) => (r.bill ? BROKER_ENTRY_LABEL[r.bill.entryType ?? "CHARGE"] : "")],
        ["Amount", (r) => r.a.amount],
      ]
    ),
    sheet(
      "expense/broker-accounts.csv",
      "Expense → Broker Charges (outstanding)",
      "Per broker: bills and opening balance, what settled them, payments, outstanding and advance — every broker in the broker list, with or without entries.",
      (() => {
        const accounts = brokerAccounts(d.expenses, allocs)
        const keys = new Set(accounts.map((a) => a.key))
        return [...accounts, ...d.brokers.filter((b) => !keys.has(textKey(b.name))).map((b) => ({ broker: b.name, key: textKey(b.name), charges: 0, settled: 0, payments: 0, outstanding: 0, advance: 0 }))].sort((a, b) => a.broker.localeCompare(b.broker))
      })(),
      [
        ["Broker", (a) => a.broker],
        ["Bills & Opening Balance", (a) => a.charges],
        ["Settled on Bills", (a) => a.settled],
        ["Payments", (a) => a.payments],
        ["Outstanding", (a) => a.outstanding],
        ["Advance", (a) => a.advance],
        ["In Broker List", (a) => yes(d.brokers.some((b) => textKey(b.name) === a.key))],
      ]
    )
  )

  /* ------------------------------------------------------------------ Finance */
  tables.push(
    sheet("finance/invoices.csv", "Finance → Invoices", "Every invoice (drafts, cancelled and go-live opening invoices too). Received / Outstanding / Status from the receipts allocated to it.", byDate(views), [
      ["Invoice", (v) => v.invoiceNo],
      ["Company", (v) => v.companyCode],
      ["Customer", (v) => cust(v.customerId)],
      ["Invoice Date", (v) => v.date],
      ["Due Date", (v) => v.dueDate],
      ["Period From", (v) => v.periodFrom],
      ["Period To", (v) => v.periodTo],
      ["Lines", (v) => v.lines.length],
      ["Taxable", (v) => v.subtotal],
      ["Tax Type", (v) => taxTypeLabel(v.taxType)],
      ["Tax Rate %", (v) => v.taxRate],
      ["CGST", (v) => v.cgst],
      ["SGST", (v) => v.sgst],
      ["IGST", (v) => v.igst],
      ["Total", (v) => v.total],
      ["Received", (v) => v.settled],
      ["Outstanding", (v) => v.outstanding],
      ["Days Overdue", (v) => v.daysOverdue],
      ["Status", (v) => statusLabel(v.paymentStatus)],
      ["Document Status", (v) => statusLabel(v.status)],
      ["Opening Invoice", (v) => yes(v.opening)],
      ["Notes", (v) => v.notes],
    ]),
    sheet(
      "finance/invoice-lines.csv",
      "Finance → Invoices (lines)",
      "Every invoice line (Σ line amounts = the invoice's Taxable).",
      byDate(d.invoices).flatMap((i) => i.lines.map((l, n) => ({ i, l, n }))),
      [
        ["Invoice", (r) => r.i.invoiceNo],
        ["Customer", (r) => cust(r.i.customerId)],
        ["Invoice Date", (r) => r.i.date],
        ["Line", (r) => r.n + 1],
        ["Description", (r) => r.l.description],
        ["SAC", (r) => r.l.sac],
        ["Quantity", (r) => r.l.quantity],
        ["Unit", (r) => r.l.unit],
        ["Rate", (r) => r.l.rate],
        ["Amount", (r) => r.l.amount],
        ["Vehicle", (r) => reg(r.l.vehicleId)],
        ["Trips", (r) => join(r.l.tripIds.map((t) => trip.get(t)?.tripNo ?? t))],
      ]
    ),
    sheet("finance/payments.csv", "Finance → Payments", "Every payment voucher and receipt — fuel station payments and their TDS included. Total Settled = Amount + TDS.", byDate(d.payments), [
      ["Date", (p) => p.date],
      ["Voucher", (p) => p.paymentNo],
      ["Company", (p) => p.companyCode],
      ["Direction", (p) => statusLabel(p.direction)],
      ["Party Type", (p) => p.partyType.charAt(0) + p.partyType.slice(1).toLowerCase()],
      ["Party", (p) => p.partyName || cust(p.customerId) || stn(p.vendorId)],
      ["Customer", (p) => cust(p.customerId)],
      ["Fuel Station / Vendor", (p) => stn(p.vendorId)],
      ["Category", (p) => (p.direction === "IN" ? "Receipt" : categoryName(d.settings, p.categoryCode))],
      ["Vehicle", (p) => reg(p.vehicleId)],
      ["Mode", (p) => p.mode],
      ["Reference", (p) => p.reference],
      ["Amount", (p) => p.amount],
      ["TDS", (p) => p.tdsAmount],
      ["TDS %", (p) => p.tdsRate ?? null],
      ["Total Settled", (p) => round2(p.amount + p.tdsAmount)],
      ["Paid Against", (p) => p.forMonth],
      ["Invoices", (p) => (p.direction === "IN" ? join(p.allocations.map((a) => invoice.get(a.invoiceId)?.invoiceNo ?? a.invoiceId)) || "Advance" : "")],
      ["Notes", (p) => p.notes],
    ]),
    sheet(
      "finance/receipt-allocations.csv",
      "Finance → Payments (receipts)",
      "Which invoices each receipt settled.",
      byDate(d.payments).flatMap((p) => p.allocations.map((a) => ({ p, a }))),
      [
        ["Receipt Voucher", (r) => r.p.paymentNo],
        ["Date", (r) => r.p.date],
        ["Customer", (r) => cust(r.p.customerId) || r.p.partyName],
        ["Invoice", (r) => invoice.get(r.a.invoiceId)?.invoiceNo ?? `Unknown invoice (${r.a.invoiceId})`],
        ["Amount", (r) => r.a.amount],
      ]
    )
  )

  /* ------------------------------------------------------------------ Settings */
  tables.push(
    sheet("settings/companies.csv", "Settings → Companies", "The group's companies as printed on invoices.", d.settings.companies, [
      ["Code", (c) => c.code],
      ["Name", (c) => c.name],
      ["Legal Name", (c) => c.legalName],
      ["GSTIN", (c) => c.gstin],
      ["PAN", (c) => c.pan],
      ["Address", (c) => c.address],
      ["City", (c) => c.city],
      ["State", (c) => c.state],
      ["State Code", (c) => c.stateCode],
      ["Phone", (c) => c.phone],
      ["Email", (c) => c.email],
      ["Bank Name", (c) => c.bankName],
      ["Bank Account", (c) => c.bankAccount],
      ["IFSC", (c) => c.ifsc],
      ["Invoice Prefix", (c) => c.invoicePrefix],
      ["Primary", (c) => yes(c.isPrimary)],
      ["Parent Company", (c) => c.parentCode],
    ]),
    sheet("settings/vehicle-types.csv", "Settings → Vehicle types", "Vehicle types.", d.settings.vehicleTypes, [
      ["Code", (t) => t.code],
      ["Name", (t) => t.name],
      ["Category", (t) => t.category],
      ["Default Seats", (t) => t.defaultSeats],
      ["Default Mileage (km/L)", (t) => t.defaultMileage],
    ]),
    sheet("settings/expense-categories.csv", "Settings → Payment categories", "Payment categories (Settlement categories pay off a liability and are not P&L expense).", d.settings.expenseCategories, [
      ["Code", (c) => c.code],
      ["Name", (c) => c.name],
      ["Kind", (c) => (c.kind === "SETTLEMENT" ? "Settlement" : "Expense")],
      ["Vehicle-linked", (c) => yes(c.vehicleLinked)],
      ["Active", (c) => yes(c.active)],
    ]),
    sheet(
      "settings/business-settings.csv",
      "Settings → Tax",
      "Tax settings.",
      [
        ["Default GST Rate %", d.settings.defaultTaxRate],
        ["TDS Rate %", d.settings.tdsRate],
        ["SAC Code", d.settings.sacCode],
      ] as [string, Cell][],
      [
        ["Setting", (x) => x[0]],
        ["Value", (x) => x[1]],
      ]
    ),
    sheet(
      "settings/month-locks.csv",
      "Month locks",
      "Months locked or unlocked by the Owner / Dev (Monthly Sheet Lock), and Expense months locked after review.",
      [
        ...[...d.monthLocks].sort((a, b) => a.month.localeCompare(b.month)).map((l) => ({ module: "All modules (Monthly Sheet Lock)", month: l.month, state: l.state === "LOCKED" ? "Locked" : "Open", by: l.changedBy as string, at: l.updatedAt })),
        ...[...d.expenseMonthLocks].sort((a, b) => a.month.localeCompare(b.month)).map((l) => ({ module: `Expense · ${l.section ? EXPENSE_SECTIONS[l.section].title : "every section"}`, month: l.month, state: "Locked", by: "", at: l.createdAt })),
      ],
      [
        ["Module", (x) => x.module],
        ["Month", (x) => x.month],
        ["State", (x) => x.state],
        ["Changed By (role)", (x) => (x.by ? roleLabel(x.by as Role) : "")],
        ["Changed At (UTC)", (x) => x.at],
      ]
    )
  )

  /* ------------------------------------------------------------------ Finance → EMI (owner, 5 Dec 2026; browser data only) */
  if (d.emi) {
    const e = d.emi
    const loanOf = new Map(e.loans.map((l) => [l.id, l]))
    const stateOf = new Map(e.loans.map((l) => [l.id, loanState(l, e.deductions.filter((x) => x.loanId === l.id), e.adjustments.filter((x) => x.loanId === l.id))]))
    const acct = (loanId: string) => loanOf.get(loanId)?.source.loanAccountNo ?? `Unknown loan (${loanId})`
    const loans = [...e.loans].sort((a, b) => a.source.row - b.source.row)
    tables.push(
      sheet("finance/emi-loans.csv", "Finance → EMI", "Every EMI loan (one row of the 'Pvt ltd loan' sheet each): the sheet's values as imported, the terms (corrections included) and the current state the EMI register shows.", loans, [
        ["Sheet Row", (l) => l.source.row],
        ["SL NO", (l) => l.source.serialNo],
        ["Loan Account Number", (l) => l.source.loanAccountNo],
        ["Debit Account", (l) => l.source.debitAccount],
        ["Financed Amount", (l) => l.source.financedAmount],
        ["Invoice Number", (l) => l.source.invoiceNo],
        ["Vehicle / Description", (l) => l.source.vehicle],
        ["Company / Reference", (l) => l.source.company],
        ["Start Date (sheet)", (l) => l.source.startDate],
        ["End Date (sheet)", (l) => l.source.endDate],
        ["Pending EMI (sheet)", (l) => l.source.pendingEmi],
        ["Amount (sheet)", (l) => l.source.amount],
        ["Counts As Of", (l) => l.countsAsOf],
        ["Start Date", (l) => l.startDate],
        ["Monthly Bank Debit", (l) => l.monthlyDebit],
        ["Original EMI Count", (l) => l.emiCount],
        ["Initial Outstanding Balance", (l) => l.initialBalance],
        ["Remaining Balance (sheet column O)", (l) => l.source.remainingBalance ?? null],
        ["Initial Balance Basis", (l) => (l.balanceBasis === "SHEET" ? "Column O (remaining loan balance)" : l.balanceBasis === "DERIVED" ? "Pending EMI × Amount (earlier import)" : "Entered (correction)")],
        ["Total Deducted", (l) => stateOf.get(l.id)!.deducted],
        ["Current Outstanding Balance", (l) => stateOf.get(l.id)!.balance],
        ["Remaining EMIs", (l) => stateOf.get(l.id)!.remaining],
        ["Next Due Date", (l) => stateOf.get(l.id)!.nextDue],
        ["Status", (l) => EMI_STATUS_LABEL[stateOf.get(l.id)!.status]],
      ]),
      sheet("finance/emi-deductions.csv", "Finance → EMI (deductions)", "Every processed EMI, as processed (an adjusted one: its current amount in 'Amount Now').", byDate(e.deductions.map((x) => ({ ...x, date: x.dueDate }))), [
        ["Due Date", (x) => x.dueDate],
        ["Loan Account Number", (x) => acct(x.loanId)],
        ["Scheduled EMI", (x) => x.scheduledAmount],
        ["Amount Deducted", (x) => x.amount],
        ["Amount Now (after adjustments)", (x) => effectiveAmount(x, e.adjustments)],
        ["Balance Before", (x) => x.balanceBefore],
        ["Balance After", (x) => x.balanceAfter],
        ["EMIs Before", (x) => x.emisBefore],
        ["EMIs After", (x) => x.emisAfter],
        ["Status After", (x) => EMI_STATUS_LABEL[x.statusAfter]],
        ["Processed At (UTC)", (x) => x.processedAt],
      ]),
      sheet("finance/emi-adjustments.csv", "Finance → EMI (adjustments)", "Corrections of processed EMIs: the amount the bank actually debited (the deduction itself is kept).", byDate(e.adjustments.map((x) => ({ ...x, date: x.createdAt.slice(0, 10) }))), [
        ["Recorded At (UTC)", (x) => x.createdAt],
        ["Loan Account Number", (x) => acct(x.loanId)],
        ["EMI Due Date", (x) => e.deductions.find((y) => y.id === x.deductionId)?.dueDate ?? ""],
        ["Previous Amount", (x) => x.previousAmount],
        ["Actual Amount", (x) => x.actualAmount],
        ["Reason", (x) => x.reason],
      ]),
      sheet("finance/emi-notifications.csv", "Finance → EMI Notifications", "Every EMI notification (one per processed EMI), read and unread.", byDate(e.notifications.map((x) => ({ ...x, date: x.dueDate }))), [
        ["Deduction Date", (x) => x.dueDate],
        ["Loan Account Number", (x) => x.loanAccountNo],
        ["Vehicle / Description", (x) => x.vehicle],
        ["Company / Reference", (x) => x.company],
        ["Scheduled EMI", (x) => x.scheduledAmount],
        ["Actual Deduction", (x) => x.amount],
        ["Previous Balance", (x) => x.balanceBefore],
        ["New Balance", (x) => x.balanceAfter],
        ["Previous EMI Count", (x) => x.emisBefore],
        ["New EMI Count", (x) => x.emisAfter],
        ["Loan Status", (x) => EMI_STATUS_LABEL[x.status]],
        ["Read", (x) => yes(!!x.readAt)],
        ["Created At (UTC)", (x) => x.createdAt],
      ])
    )
  }
  return tables
}

/** Not in the business export — named in _README.txt, never silently dropped. */
export const NOT_IN_BUSINESS_EXPORT = [
  "Audit trail (Audit Log, edit history, deletion reviews) — technical history; in the Complete database backup (JSON).",
  "User accounts, roles, permissions and customer access — system administration; in the JSON backup.",
  "Expense import batches — Dev's record of imports from browser backups; in the JSON backup.",
  "The internal 'Diesel Tanker' fuel source — not a station; its fills are in fuel/diesel-entries.csv (Source = Tanker).",
  "Maintenance bill file contents — kept in Supabase Storage; listed in vehicle-service/maintenance-bill-files.csv.",
  "Supabase Auth, Storage files and database objects — see docs/DATABASE_BACKUP_AND_RESTORE.md.",
  "Finance → EMI from the shared database — EMI is kept in each browser only for now (localhost phase) and is Dev's only; its CSVs (finance/emi-*.csv) come from Dev's browser-backend export.",
]

const BOM = "﻿"
const text = (c: Cell) => (c === null || c === undefined ? "" : typeof c === "number" ? (Number.isFinite(c) ? String(c) : "") : c)
/** One CSV file as the app writes CSV (src/lib/csv.ts: RFC 4180 quoting, header row of labels) with a BOM for Excel. */
export const tableCsv = (t: Pick<CsvTable, "columns" | "rows">) => BOM + [t.columns, ...t.rows].map((r) => `${r.map((c) => csvField(text(c))).join(",")}\n`).join("")

export interface BusinessExport {
  zip: Uint8Array<ArrayBuffer>[]
  files: string[]
  tables: CsvTable[]
  rows: number
}

/** The ZIP: every module CSV, plus _README.txt and _contents.csv (every file, its module and row count). */
export function businessExportZip(tables: CsvTable[], exportedAt: Date): BusinessExport {
  const enc = new TextEncoder()
  const rows = tables.reduce((n, t) => n + t.rows.length, 0)
  const contents = tableCsv({ columns: ["File", "Module", "Rows", "What it holds"], rows: tables.map((t) => [t.file, t.module, t.rows.length, t.description]) })
  const readme = [
    "Vishal Transport ERP — complete business data export (CSV)",
    `Exported at ${exportedAt.toISOString()} (UTC). ${tables.length} files, ${rows} rows.`,
    "",
    "The ERP's records as its screens present them, one folder per module: every record — archived, inactive, ended and historical ones included — with names instead of internal ids and the figures the screens calculate (KM since last fill, mileage, ledgers, outstanding, status).",
    "One-to-many details (invoice lines, tyre invoice lines, payment allocations, route rates, vehicle histories) are separate files, so no total is repeated. _contents.csv lists every file.",
    "",
    "Format: UTF-8 with a byte-order mark; one header row of readable labels; a field with a comma, quote or line break is quoted (quotes doubled).",
    "Dates: YYYY-MM-DD. Months: YYYY-MM. Times marked (UTC) are ISO 8601 UTC. Money and quantities: plain numbers as stored (₹, 2 decimals for money), no currency symbol or thousands separators. Blank = not recorded / not applicable.",
    "This export is for reading and analysis. Restoring the database uses the Complete database backup (JSON).",
    "",
    "Not included:",
    ...NOT_IN_BUSINESS_EXPORT.map((x) => `- ${x}`),
    "",
  ].join("\n")
  const files = [
    { name: "_README.txt", data: enc.encode(BOM + readme) },
    { name: "_contents.csv", data: enc.encode(contents) },
    ...tables.map((t) => ({ name: t.file, data: enc.encode(tableCsv(t)) })),
  ]
  return { zip: zipStored(files, exportedAt), files: files.map((f) => f.name), tables, rows }
}

export const businessExportFileName = (at: Date) => `vishal-erp-business-data-${at.toISOString().replace(/[:.]/g, "-").slice(0, 19)}.zip`
