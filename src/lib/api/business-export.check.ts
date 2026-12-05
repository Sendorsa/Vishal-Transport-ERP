/**
 * Runnable check for Settings → Data → Export Complete Database (CSV) — the business export (owner, 4 Dec 2026):
 *   npm run check:business-export
 * The real API on in-memory demo data (clock 10 Nov 2026, 10:00 IST), plus records added through the API in every module
 * the demo data leaves empty (tankers, industrial supply, AdBlue, tyres, the five Expense sections, month locks), an
 * archived customer with awkward text, an archived vehicle and an ended assignment. Then the ZIP is read back with an
 * independent ZIP / CSV reader and compared with what the ERP itself reports:
 *   1. Files: every module file and _contents.csv / _README.txt; the exclusions named; UTF-8 BOM; RFC 4180 round trip.
 *   2. Labels: the screens' column labels; no database identifiers (no snake_case header, no internal id in any cell).
 *   3. Completeness: one row per record of every list (archived, inactive, ended, historical included).
 *   4. Values = the ERP's: diesel previous odometer / KM since last fill / mileage = the vehicle page's read
 *      (api.diesel.listVehicle); invoice received / outstanding / status = invoiceViews; station purchased / paid /
 *      closing = the Dashboard's vendorPayables; AdBlue cost = api.adblue.list (FIFO); tanker fill at average cost;
 *      tyre totals and broker outstanding hand-checked.
 *   5. No duplicated totals: Σ of every amount column = Σ of the records; lines and allocations sum to their parents.
 *   6. Who may export (owner, 4 Dec 2026): DEV and OWNER — the same complete export (but EMI, Dev's only); EMP1, EMPLOYEE, TATA_ADBLUE and
 *      ADBLUE refused by the API (api.admin.businessData) before anything is read, and the AdBlue profiles also by the
 *      server's method list; the UI rule (canExportBusinessCsv) agrees; the Owner gets no JSON backup / system access.
 *   7. Large: 20,000 more fills — every one exported, totals equal.
 */
import assert from "node:assert/strict"
import { crc32 } from "node:zlib"
import { loadCheckDemoData, setRole } from "./test-browser"

const NOW = new Date("2026-11-10T04:30:00.000Z").getTime()
const RealDate = Date
class FixedDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length) super(...(args as [string]))
    else super(NOW)
  }
  static now() {
    return NOW
  }
}
globalThis.Date = FixedDate as DateConstructor

/** Reads the ZIP (STORED entries) independently of the writer: every entry's CRC-32 by node's zlib. */
function unzip(chunks: Uint8Array[]) {
  const buf = Buffer.concat(chunks)
  const end = buf.length - 22
  assert.equal(buf.readUInt32LE(end), 0x06054b50, "ZIP: end record")
  const files = new Map<string, string>()
  let p = buf.readUInt32LE(end + 16)
  for (let k = 0; k < buf.readUInt16LE(end + 10); k++) {
    const [crc, size, nameLen, at] = [buf.readUInt32LE(p + 16), buf.readUInt32LE(p + 24), buf.readUInt16LE(p + 28), buf.readUInt32LE(p + 42)]
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8")
    const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28)
    const data = buf.subarray(start, start + size)
    assert.equal(crc32(data), crc, `ZIP: ${name} CRC-32`)
    files.set(name, data.toString("utf8"))
    p += 46 + nameLen
  }
  return files
}

/** RFC 4180: a BOM, then records each ending in "\n"; quoted fields may hold commas, quotes ("") and line breaks. */
function parseCsv(text: string): string[][] {
  assert.ok(text.startsWith("﻿"), "CSV: UTF-8 byte-order mark")
  const rows: string[][] = []
  let i = 1
  while (i < text.length) {
    const row: string[] = []
    for (;;) {
      let v = ""
      if (text[i] === '"') {
        i++
        for (;;) {
          const q = text.indexOf('"', i)
          assert.ok(q >= 0, "CSV: quoted field closed")
          v += text.slice(i, q)
          i = q + 1
          if (text[i] !== '"') break
          v += '"'
          i++
        }
      } else {
        const j = [",", "\n"].map((c) => text.indexOf(c, i)).filter((x) => x >= 0).reduce((a, b) => Math.min(a, b), text.length)
        v = text.slice(i, j)
        i = j
      }
      row.push(v)
      if (text[i] === ",") {
        i++
        continue
      }
      assert.equal(text[i], "\n", "CSV: every record ends with a line feed")
      i++
      break
    }
    rows.push(row)
  }
  return rows
}

async function main() {
  const { api } = await import("./index")
  const { loadBusinessData, buildBusinessTables, businessExportZip, NOT_IN_BUSINESS_EXPORT } = await import("@/lib/backup/business-export")
  const { invoiceViews, vendorPayables } = await import("@/domain/analytics")
  const { blankExpense } = await import("@/domain/expenses")
  const { TANKER_SOURCE_ID } = await import("@/domain/tanker")
  const { readCollection, writeCollection } = await import("@/lib/storage/local-store")
  const { todayISO, round2 } = await import("@/lib/format")
  const today = todayISO()
  assert.equal(today, "2026-11-10")
  loadCheckDemoData()
  setRole("OWNER")

  /* ---------------------------------------------------------------- data in every module, through the API */
  const vehicles = await api.vehicles.list()
  const fills = await api.diesel.list()
  const lastFill = (id: string) => fills.filter((e) => e.vehicleId === id).sort((a, b) => b.date.localeCompare(a.date))[0]
  const [V, V2] = vehicles.filter((v) => v.status === "ACTIVE" && v.fuelType === "DIESEL" && v.assignedCustomerId && lastFill(v.id)?.odometerKm != null && lastFill(v.id).date <= "2026-11-01")
  const C = V.assignedCustomerId!
  const custName = (await api.customers.list()).find((c) => c.id === C)!.name
  const station = (await api.fuelStations.list()).find((s) => !s.isTanker && s.status === "ACTIVE")!
  const odo0 = lastFill(V.id).odometerKm!
  const fillInput = (date: string, litres: number, odometerKm: number, extra: object = {}) => ({ date, vehicleId: V.id, customerId: C, vendorId: station.id, litres, rate: 95.5, odometerKm, billNo: "B-1", paymentMode: "CREDIT" as const, companyCode: V.companyCode, ...extra })
  const f1 = await api.diesel.create(fillInput("2026-11-05", 40, odo0 + 300))
  const f2 = await api.diesel.create(fillInput("2026-11-07", 50, odo0 + 800, { paymentMode: "CASH" }))

  // An archived customer with awkward text (comma, quotes, line break, Unicode); an archived vehicle; a transfer (ended assignment).
  const AWKWARD = 'Sharma "Quote", Ltd\nनमस्ते — ₹'
  const base = (await api.customers.list())[0]
  const customerInput = Object.fromEntries(Object.entries(base).filter(([k]) => !["id", "createdAt", "updatedAt", "statusHistory"].includes(k))) as Omit<typeof base, "id" | "createdAt" | "updatedAt">
  const awkward = await api.customers.create({ ...customerInput, code: "AWK", shortName: "Awkward", name: AWKWARD, notes: "line1\r\nline2, \"q\"" })
  await api.customers.archive(awkward.id)
  const archivedVehicle = vehicles.find((v) => v.status === "ACTIVE" && v.id !== V.id && v.id !== V2.id)!
  await api.vehicles.archive(archivedVehicle.id)
  const moved = vehicles.find((v) => v.status === "ACTIVE" && v.assignedCustomerId && ![V.id, V2.id, archivedVehicle.id].includes(v.id))!
  await api.vehicles.transfer(moved.id, null, "2026-11-10", "Check: back to spare")

  // Diesel Tankers: two tankers, a load, a transfer, an adjustment, an outside dispense, industrial supply, and an older
  // tanker fill saved without a rate (costed at the tanker's average, as reports show it).
  const tank = { vehicleId: null, capacityLitres: 12000, notes: "" }
  const jio = await api.tankers.create({ ...tank, name: "JIO", regNo: "TN70AX9480" })
  const office = await api.tankers.create({ ...tank, name: "Office", regNo: "KA53C0538" })
  await api.tankerLoads.create({ tankerId: jio.id, date: "2026-11-02", stationId: station.id, invoiceNo: "L-1", litres: 1000, rate: 90, notes: "" })
  await api.tankerTransfers.create({ date: "2026-11-03", fromTankerId: jio.id, toTankerId: office.id, litres: 200, notes: "to office" })
  await api.tankerAdjustments.create({ date: "2026-11-04", tankerId: office.id, litres: -10, reason: "Dip reading" })
  await api.tankerDispenses.create({ tankerId: jio.id, date: "2026-11-04", vehicleNo: "KA01AB1234", litres: 40, notes: "Personal car" })
  await api.industrialSupplies.create({ customerId: C, date: "2026-11-06", litres: 50, rate: 92.5, purpose: "Generator operation", remarks: "", allocations: [{ tankerId: jio.id, litres: 30 }, { tankerId: office.id, litres: 20 }] })
  const at = new Date().toISOString()
  writeCollection("diesel_entries", [...readCollection("diesel_entries"), { id: "dsl_tankold", createdAt: at, updatedAt: at, companyCode: V2.companyCode, date: "2026-11-08", vehicleId: V2.id, customerId: V2.assignedCustomerId, vendorId: TANKER_SOURCE_ID, tankerId: jio.id, litres: 100, rate: 0, amount: 0, odometerKm: null, billNo: "", paymentMode: "CREDIT" }])

  // AdBlue: a vendor, a bulk purchase with GST, part-paid; a stock draw; a direct purchase on credit, paid by a payment.
  const adv = await api.adblueVendors.create({ name: "Check AdBlue Co", defaultRate: 45 })
  const purchase = await api.adbluePurchases.create({ date: "2026-11-01", adblueVendorId: adv.id, product: "AdBlue", buckets: 10, litresPerBucket: 20, pricePerBucket: 900, invoiceNo: "AB-1", notes: "", gstRate: 18, payment: { type: "PARTIAL", amount: 5000, mode: "NEFT", utr: "UTR-AB1", date: "2026-11-01" } })
  const odoA = V.odometerKm + 10_000
  await api.adblue.create({ vehicleId: V.id, customerId: C, date: "2026-11-02", closingKm: odoA, quantityLitres: 15, invoiceNo: "", notes: "", source: "STOCK", adblueVendorId: adv.id })
  await api.adblue.create({ vehicleId: V.id, customerId: C, date: "2026-11-06", closingKm: odoA + 1500, quantityLitres: 10, invoiceNo: "", notes: "", source: "STOCK", adblueVendorId: adv.id })
  const direct = await api.adblue.create({ vehicleId: V.id, customerId: C, date: "2026-11-08", closingKm: odoA + 2500, quantityLitres: 20, invoiceNo: "D-1", notes: "", source: "DIRECT", adblueVendorId: adv.id, rate: 50, paymentMode: "CREDIT" })
  await api.adbluePayments.create({ date: "2026-11-09", vendorId: adv.id, amount: 1500, mode: "UPI", utr: "UTR-AB2", allocations: [{ purchaseId: direct.id, amount: 1000 }], acceptAdvance: true })

  // Tyre: masters, an invoice with two lines (CGST + SGST and IGST), part-paid; an Office / No Customer invoice.
  const m = async (kind: "SUPPLIER" | "REPAIR_TYPE" | "BRAND" | "SIZE", name: string) => api.tyreMasters.create({ kind, name })
  const [sup, rep, brand, size] = [await m("SUPPLIER", "Check Tyres"), await m("REPAIR_TYPE", "Check New Tyre"), await m("BRAND", "Check Brand"), await m("SIZE", "295/80 R22.5")]
  const tyre = await api.tyreInvoices.create({ date: "2026-11-03", vehicleId: V.id, supplierId: sup.id, billNo: "T-1", items: [{ repairTypeId: rep.id, brandId: brand.id, sizeId: size.id, tyreNumber: "TN-9", openingKm: 1000, closingKm: 41000, quantity: 2, rate: 1000, gstRate: 18, taxType: "CGST_SGST" }, { repairTypeId: rep.id, quantity: 1, rate: 333.33, gstRate: 5, taxType: "IGST" }] })
  await api.tyreInvoices.create({ date: "2026-11-10", vehicleId: moved.id, office: true, supplierId: sup.id, billNo: "T-2", items: [{ repairTypeId: rep.id, quantity: 1, rate: 500, gstRate: 18, taxType: "CGST_SGST" }] })
  await api.tyrePayments.create({ date: "2026-11-09", supplierId: sup.id, amount: 1000, mode: "NEFT", utr: "UTR-T1", allocations: [{ invoiceId: tyre.id, amount: 1000 }] })

  // Expense: every section; broker bills (credit and paid on the spot) and a payment allocated oldest first.
  const ex = (section: Parameters<typeof blankExpense>[0], patch: object, opts?: object) => api.expenses.create({ ...blankExpense(section, "2026-11-05"), ...patch } as ReturnType<typeof blankExpense>, opts)
  await ex("ROAD_TAX", { vehicleIds: [V.id], companyCode: "VT", description: "MV TAX", taxType: "Same state", amount: 12000, validFrom: "2026-11-01", validTill: "2027-01-31" })
  await ex("INSURANCE", { vehicleIds: [V.id], companyCode: "VT", description: "Comprehensive", provider: "Check Insurance", policyNo: "P-1", amount: 45000, validFrom: "2026-11-01", validTill: "2027-10-31", paymentMode: "NEFT", paymentReference: "INS-1" })
  await ex("FITNESS", { vehicleIds: [V.id], companyCode: "VTHPL", description: "FC 1 YEAR", amount: 1500, validFrom: "2026-11-01", validTill: "2027-10-31" })
  const drv = (await api.drivers.list())[0]
  await ex("FINE", { vehicleIds: [V.id], taxType: "Overspeed", amount: 1000, paymentStatus: "PAID", paymentDate: "2026-11-06", driverId: drv.id })
  await api.brokers.create("Check Broker")
  await ex("BROKER", { entryType: "CHARGE", broker: "Check Broker", billNo: "BB-1", description: "Bunk", amount: 800, vehicleIds: [V.id, V2.id], vehicleCount: 2, settlement: "CREDIT" })
  await ex("BROKER", { entryType: "CHARGE", broker: "Check Broker", billNo: "BB-2", description: "Bunk", amount: 300, date: "2026-11-06", settlement: "SPOT" }, { spot: { date: "2026-11-06", paymentMode: "UPI" } })
  await ex("BROKER", { entryType: "PAYMENT", broker: "Check Broker", paidAmount: 1000, amount: 0, paymentMode: "Cash", date: "2026-11-08", paymentDate: "2026-11-08" }, { allocate: "FIFO" })

  // Maintenance (4 Dec 2026): a bill with two items and its lists.
  const mSup = await api.maintenanceMasters.create({ kind: "SUPPLIER", name: "Check Auto Works" })
  const mOil = await api.maintenanceMasters.create({ kind: "ITEM", name: "Engine oil change" })
  const mPad = await api.maintenanceMasters.create({ kind: "ITEM", name: "Brake pads" })
  const mBill = await api.maintenance.create({ invoiceNo: "MB-1", date: "2026-11-05", vehicleId: V.id, supplierId: mSup.id, serviceKm: 120000, taxType: "CGST_SGST", taxRate: 18, items: [{ itemId: mOil.id, price: 4500.05 }, { itemId: mPad.id, price: 3200 }], remarks: "" })

  // Month locks (Monthly Sheet Lock and an Expense month).
  await api.monthLocks.set("2026-09", "LOCKED")
  await api.expenseMonths.lock("FITNESS", "2026-10")

  /* ---------------------------------------------------------------- export, as Dev */
  setRole("DEV")
  const data = await loadBusinessData(api)
  const exp = businessExportZip(buildBusinessTables(data, today), new Date())
  const files = unzip(exp.zip)
  const csv = new Map([...files].filter(([n]) => n.endsWith(".csv")).map(([n, t]) => [n, parseCsv(t)]))
  /** A file's rows as {label: value}. */
  const rows = (file: string) => {
    const [head, ...body] = csv.get(file) ?? assert.fail(`${file} is missing`)
    return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])))
  }
  const num = (s: string | undefined) => (s === "" || s === undefined ? null : Number(s))
  const total = (file: string, col: string) => round2(rows(file).reduce((t, r) => t + (num(r[col]) ?? 0), 0))
  const sumOf = <T,>(xs: T[], f: (x: T) => number) => round2(xs.reduce((t, x) => t + f(x), 0))

  /* 1. Files */
  const contents = rows("_contents.csv")
  assert.deepEqual([...files.keys()].sort(), ["_README.txt", "_contents.csv", ...contents.map((c) => c.File)].sort(), "the ZIP = _README.txt, _contents.csv and every file it lists")
  for (const c of contents) assert.equal(num(c.Rows), rows(c.File).length, `_contents.csv: ${c.File} row count`)
  for (const folder of ["operations/", "fuel/", "adblue/", "vehicle-service/", "expense/", "finance/", "settings/"]) assert.ok(contents.some((c) => c.File.startsWith(folder)), `a ${folder} folder`)
  for (const x of NOT_IN_BUSINESS_EXPORT) assert.ok(files.get("_README.txt")!.includes(x), `README names what isn't included: ${x.slice(0, 30)}…`)
  assert.ok(files.get("_README.txt")!.startsWith("﻿"))

  /* 2. Labels: the screens' columns; no database identifiers anywhere */
  const LABELS: Record<string, string[]> = {
    "operations/vehicles.csv": ["Vehicle Number", "Company", "Deployed at", "Assigned Since", "Vehicle Type", "Driver", "Status"],
    "operations/customers.csv": ["Customer", "Business", "Pricing", "Outstanding", "Status"],
    "operations/drivers.csv": ["Driver", "DL Number", "DL Expiry", "Current Company", "Current Vehicle", "Phone", "Status"],
    "operations/trips.csv": ["Date", "Trip", "Customer", "Vehicle", "Driver", "Route", "Km", "Revenue", "Status"],
    "fuel/diesel-entries.csv": ["Date", "Vehicle Number", "Customer", "Source", "Fuel Type", "Bill No.", "Rate ₹/L", "Amount", "Previous Odometer", "Odometer", "KM since last fill", "Payment"],
    "fuel/fuel-stations.csv": ["Fuel Station", "Opening Balance", "Fuel Purchased", "Payments Made", "Closing Balance"],
    "fuel/tanker-ledger.csv": ["Month", "Opening Inventory (L)", "Loaded (L)", "Transfers In (L)", "Transfers Out (L)", "Adjustments (L)", "Dispensed (L)", "Industrial (L)", "Closing Inventory (L)"],
    "fuel/tanker-loads.csv": ["Date", "Tanker", "Supplier / Fuel Station", "Invoice", "Litres Loaded", "Rate / L", "Purchase Cost", "Notes"],
    "fuel/industrial-supplies.csv": ["Date", "Quantity (L)", "Rate / L", "Total Amount", "Purpose", "Source tankers", "Remarks"],
    "adblue/adblue-entries.csv": ["Date", "Previous Odometer", "Odometer", "KM Run", "AdBlue (L)", "Source Vendor", "Rate / L", "Cost", "KM / L AdBlue", "Cost / KM"],
    "adblue/adblue-purchases.csv": ["Date", "Vendor", "Product", "Buckets", "Litres", "Taxable", "GST", "Purchase Value", "Outstanding", "Payment", "Voucher / Invoice", "Notes"],
    "adblue/adblue-payments.csv": ["Payment Date", "Vendor", "Total Settled", "Payment Mode", "Status"],
    "vehicle-service/tyre-invoices.csv": ["Date", "Bill No.", "Company", "Vehicle", "Vehicle Type", "Supplier", "Repair Items", "Invoice Total"],
    "vehicle-service/tyre-payments.csv": ["Payment Date", "Vendor", "Reference", "Mode", "Total Settled", "TDS %", "TDS Amount", "Actual Paid", "Status"],
    "expense/road-tax.csv": ["Date", "Vehicle Number", "Customer Company", "Type", "Tax From", "Tax Valid Till", "Description", "Amount", "Paying Company", "Status", "Remarks"],
    "expense/insurance.csv": ["Policy Number", "Insurance Provider", "Start Date", "Expiry Date", "Premium Amount", "Payment Mode", "Payment Reference", "Paid By"],
    "expense/fines.csv": ["Driver", "Fine Amount", "Payment Status", "Payment Date", "Payment Reference", "Description"],
    "expense/broker-bills.csv": ["Date", "Vehicle Number", "Company", "Broker Name", "Type", "Bill No.", "Description", "Bill Amount", "Outstanding", "Status", "Payment Mode", "Remarks"],
    "expense/broker-payments.csv": ["Date", "Broker Name", "Payment Amount", "Method", "Reference / Voucher", "Allocated to Bills", "Advance", "Remarks"],
    "finance/invoices.csv": ["Invoice", "Customer", "Taxable", "Total", "Outstanding", "Status"],
    "finance/payments.csv": ["Date", "Voucher", "Party", "Mode", "Reference", "TDS", "Amount"],
  }
  for (const [file, labels] of Object.entries(LABELS)) for (const l of labels) assert.ok(csv.get(file)![0].includes(l), `${file}: the screen's "${l}" column`)
  const ID = /\b(cus|veh|drv|dsl|adb|adp|adv|abp|inv|pay|trp|vas|dv|tnk|tkl|tkd|tkt|tka|ind|tym|tyr|tpy|exp|brk|bal|eml)_[a-z0-9]/
  for (const [file, [head, ...body]] of csv) {
    for (const h of head) assert.ok(!/^[a-z0-9]+(_[a-z0-9]+)+$/.test(h) && h !== "id", `${file}: "${h}" is a label, not a database column`)
    for (const r of body) for (const c of r) assert.ok(!ID.test(c) && !c.startsWith("Unknown "), `${file}: an internal id or unresolved link in "${c.slice(0, 60)}"`)
  }

  /* 3. Completeness: one row per record */
  const COUNTS: [string, number][] = [
    ["operations/customers.csv", data.customers.length],
    ["operations/vehicles.csv", data.vehicles.length],
    ["operations/drivers.csv", data.drivers.length],
    ["operations/vehicle-assignments.csv", data.assignments.length],
    ["operations/trips.csv", data.trips.length],
    ["operations/customer-route-rates.csv", sumOf(data.customers, (c) => c.pricing.routes.length)],
    ["fuel/diesel-entries.csv", data.diesel.length],
    ["fuel/fuel-stations.csv", data.fuelStations.filter((s) => !s.isTanker).length],
    ["fuel/tankers.csv", data.tankers.length],
    ["fuel/tanker-loads.csv", data.tankerLoads.length],
    ["fuel/tanker-dispenses.csv", data.tankerDispenses.length],
    ["fuel/tanker-transfers-adjustments.csv", data.tankerTransfers.length + data.tankerAdjustments.length],
    ["fuel/industrial-supplies.csv", data.industrialSupplies.length],
    ["fuel/industrial-supply-tankers.csv", sumOf(data.industrialSupplies, (s) => s.allocations.length)],
    ["adblue/adblue-entries.csv", data.adblue.length],
    ["adblue/adblue-purchases.csv", data.adbluePurchases.length],
    ["adblue/adblue-vendors.csv", data.adblueVendors.length],
    ["adblue/adblue-payments.csv", data.adbluePayments.length],
    ["adblue/adblue-payment-allocations.csv", sumOf(data.adbluePayments, (p) => p.allocations.length)],
    ["vehicle-service/tyre-invoices.csv", data.tyreInvoices.length],
    ["vehicle-service/tyre-invoice-items.csv", sumOf(data.tyreInvoices, (x) => x.items.length)],
    ["vehicle-service/tyre-payments.csv", data.tyrePayments.length],
    ["vehicle-service/tyre-payment-allocations.csv", sumOf(data.tyrePayments, (p) => p.allocations.length)],
    ["vehicle-service/tyre-masters.csv", data.tyreMasters.length],
    ["expense/road-tax.csv", data.expenses.filter((x) => x.section === "ROAD_TAX").length],
    ["expense/insurance.csv", data.expenses.filter((x) => x.section === "INSURANCE").length],
    ["expense/fitness.csv", data.expenses.filter((x) => x.section === "FITNESS").length],
    ["expense/fines.csv", data.expenses.filter((x) => x.section === "FINE").length],
    ["expense/broker-bills.csv", data.expenses.filter((x) => x.section === "BROKER" && x.entryType !== "PAYMENT").length],
    ["expense/broker-payments.csv", data.expenses.filter((x) => x.section === "BROKER" && x.entryType === "PAYMENT").length],
    ["expense/broker-allocations.csv", data.brokerAllocations.length],
    ["finance/invoices.csv", data.invoices.length],
    ["finance/invoice-lines.csv", sumOf(data.invoices, (i) => i.lines.length)],
    ["finance/payments.csv", data.payments.length],
    ["finance/receipt-allocations.csv", sumOf(data.payments, (p) => p.allocations.length)],
    ["settings/month-locks.csv", data.monthLocks.length + data.expenseMonthLocks.length],
    ["vehicle-service/maintenance-bills.csv", data.maintenanceInvoices.length],
    ["vehicle-service/maintenance-bill-items.csv", sumOf(data.maintenanceInvoices, (x) => x.items.length)],
    ["vehicle-service/maintenance-lists.csv", data.maintenanceMasters.length],
    ["fuel/diesel-mileage-alerts.csv", data.mileageAlerts.length],
  ]
  for (const [file, n] of COUNTS) {
    assert.equal(rows(file).length, n, `${file}: one row per record`)
    assert.ok(n > 0, `${file}: the check covers it with data`)
  }
  assert.equal(data.expenses.length, 8, "every Expense record created")
  assert.equal(rows("vehicle-service/maintenance-bill-files.csv").length, 0, "Maintenance files: the browser-only workspace has none (Storage)")
  const mRow = rows("vehicle-service/maintenance-bills.csv").find((r) => r.Invoice === "MB-1")!
  const { invoiceTotals: mTot } = await import("@/domain/maintenance")
  assert.deepEqual([mRow.Vehicle, mRow["Supplier / Workshop"], num(mRow.Base), num(mRow.Total), mRow.Company], [V.regNo, "Check Auto Works", 7700.05, mTot(mBill).total, custName], "a Maintenance bill: names, base and total as the register shows them")
  assert.equal(total("vehicle-service/maintenance-bill-items.csv", "Price"), total("vehicle-service/maintenance-bills.csv", "Base"), "Σ Maintenance item prices = Σ bill bases (no total repeated)")
  const awk = rows("operations/customers.csv").find((r) => r.Code === "AWK")!
  assert.deepEqual([awk.Customer, awk.Status, awk.Notes], [AWKWARD, "Archived", "line1\r\nline2, \"q\""], "an archived customer, with commas, quotes, line breaks and Unicode exactly")
  assert.ok(rows("operations/status-history.csv").some((r) => r.Name === AWKWARD && r.Status === "Archived"), "…and its status history")
  assert.equal(rows("operations/vehicles.csv").find((r) => r["Vehicle Number"] === archivedVehicle.regNo)!.Status, "Archived", "an archived vehicle")
  for (const s of new Set(data.vehicles.map((v) => v.status))) assert.ok(rows("operations/vehicles.csv").some((r) => r.Status === { ACTIVE: "Active", INACTIVE: "Inactive", ARCHIVED: "Archived", MAINTENANCE: "In workshop" }[s]), `vehicle status ${s} as the screen labels it`)
  assert.equal(rows("operations/vehicles.csv").find((r) => r["Vehicle Number"] === V.regNo)!["Deployed at"], custName, "Deployed at: the customer's name")
  assert.deepEqual(rows("operations/vehicle-assignments.csv").filter((r) => r["Vehicle Number"] === moved.regNo).map((r) => [r.To, r.Status]).slice(-2), [["2026-11-09", "Ended"], ["", "Current"]], "a transfer: the ended assignment kept, the new one current")
  assert.equal(rows("operations/vehicles.csv").find((r) => r["Vehicle Number"] === moved.regNo)!["Deployed at"], "Spare")

  /* 4. Values = the ERP's */
  // Diesel: every fill's previous odometer = the vehicle page's read (an independent API path), KM since and mileage from it.
  const dieselRows = rows("fuel/diesel-entries.csv")
  const byVehicle = new Map<string, typeof dieselRows>()
  for (const r of dieselRows) byVehicle.set(r["Vehicle Number"], [...(byVehicle.get(r["Vehicle Number"]) ?? []), r])
  for (const v of data.vehicles) {
    const page = (await api.diesel.listVehicle(v.id)).sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    const out = byVehicle.get(v.regNo) ?? []
    assert.equal(out.length, page.length, `${v.regNo}: every fill`)
    page.forEach((e, k) => {
      const r = out[k]
      assert.deepEqual([r.Date, num(r.Quantity), num(r.Amount), num(r.Odometer), num(r["Previous Odometer"])], [e.date, e.litres, e.amount, e.odometerKm, e.prevOdometerKm ?? null], `${v.regNo} ${e.date}: the vehicle page's values`)
      const since = e.prevOdometerKm == null || e.odometerKm == null ? null : e.odometerKm - e.prevOdometerKm
      assert.equal(num(r["KM since last fill"]), since, `${v.regNo} ${e.date}: KM since last fill`)
      assert.equal(num(r["Mileage (km per L / kWh)"]), since !== null && since > 0 && e.litres > 0 ? round2(since / e.litres) : null, `${v.regNo} ${e.date}: mileage`)
    })
  }
  const r2 = dieselRows.find((r) => r["Vehicle Number"] === V.regNo && r.Date === f2.date)!
  assert.deepEqual([num(r2["KM since last fill"]), num(r2["Mileage (km per L / kWh)"]), r2.Customer, r2.Source, r2.Payment, num(r2["Rate ₹/L"]), num(r2.Amount)], [500, 10, custName, station.name, "Cash", 95.5, round2(50 * 95.5)], "a fill: 500 km on 50 L = 10 km/L, names resolved")
  assert.equal(num(dieselRows.find((r) => r.Date === f1.date && r["Vehicle Number"] === V.regNo)!["KM since last fill"]), 300)
  const old = dieselRows.find((r) => r.Date === "2026-11-08" && r.Source.startsWith("Tanker"))!
  assert.deepEqual([old.Source, old["Rate Basis"], num(old["Rate ₹/L"]), num(old.Amount), old.Payment], ["Tanker · JIO · TN70AX9480", "Tanker average cost (no rate recorded)", 90, 9000, "From tanker"], "a rate-less tanker fill at the tanker's average cost, as reports show it")
  // Invoices: received / outstanding / status = the Invoices screen's (invoiceViews).
  const views = new Map(invoiceViews({ invoices: data.invoices, payments: data.payments } as Parameters<typeof invoiceViews>[0], today).map((v) => [v.invoiceNo, v]))
  const LABEL: Record<string, string> = { DRAFT: "Draft", UNPAID: "Unpaid", PARTIAL: "Partially paid", PAID: "Paid", OVERDUE: "Overdue", CANCELLED: "Cancelled" }
  for (const r of rows("finance/invoices.csv")) {
    const v = views.get(r.Invoice)!
    assert.deepEqual([num(r.Total), num(r.Received), num(r.Outstanding), r.Status, num(r["Days Overdue"])], [v.total, v.settled, v.outstanding, LABEL[v.paymentStatus], v.daysOverdue], `${r.Invoice}: the Invoices screen's figures`)
  }
  // Fuel stations: = the Dashboard's vendor payables (every station with activity).
  const stations = rows("fuel/fuel-stations.csv")
  const dataset = { ...data, fuelStations: data.fuelStations, tankerLoads: data.tankerLoads, tankers: data.tankers } as unknown as Parameters<typeof vendorPayables>[0]
  for (const p of vendorPayables(dataset)) {
    const r = stations.find((s) => s["Fuel Station"] === p.vendor.name)!
    assert.deepEqual([num(r["Fuel Purchased"]), num(r["Payments Made"]), num(r["Closing Balance"])], [p.purchased, p.paid, p.closing], `${p.vendor.name}: the Dashboard's payables`)
  }
  const ledger = rows("fuel/fuel-station-ledger.csv")
  for (const s of stations) {
    const mine = ledger.filter((r) => r["Fuel Station"] === s["Fuel Station"])
    for (const r of mine) assert.equal(num(r["Closing Balance"]), round2(num(r["Opening Balance"])! + num(r["Fuel Purchased"])! - num(r["Payments Made"])!), `${s["Fuel Station"]} ${r.Month}: Opening + Purchased − Paid = Closing`)
    if (mine.length) assert.equal(num(mine.at(-1)!["Closing Balance"]), num(s["Closing Balance"]), `${s["Fuel Station"]}: the ledger ends at the closing balance`)
  }
  // Tankers: JIO 1000 − 200 − 40 − 30 − 100 = 630 L; Office 200 − 10 − 20 = 170 L.
  const tankRows = rows("fuel/tankers.csv")
  assert.deepEqual(tankRows.filter((t) => t.Kind === "Company tanker").map((t) => [t.Tanker, num(t["Current Stock (L)"]), num(t["Stock Value"])]), [["JIO", 630, 56700], ["Office", 170, 15300]], "tanker stock and value at average cost")
  assert.equal(num(rows("fuel/tanker-dispenses.csv")[0].Amount), 3600, "an outside dispense at the tanker's average cost")
  const names: Record<string, string> = { [jio.id]: "JIO · TN70AX9480", [office.id]: "Office · KA53C0538" }
  assert.equal(rows("fuel/industrial-supplies.csv")[0]["Source tankers"], data.industrialSupplies[0].allocations.map((a) => `${names[a.tankerId]} ${a.litres} L`).join(" + "), "source tankers as the Industrial screen lists them")
  // AdBlue: cost = the API's (FIFO); purchase value and payment status.
  const adRows = rows("adblue/adblue-entries.csv")
  for (const e of data.adblue) assert.ok(adRows.some((r) => r.Date === e.date && num(r["AdBlue (L)"]) === e.quantityLitres && num(r.Cost) === e.amount), `AdBlue ${e.date}: the API's cost`)
  const second = adRows.find((r) => r.Date === "2026-11-06")!
  assert.deepEqual([num(second["KM Run"]), num(second["KM / L AdBlue"]), num(second["Cost / KM"]), second["Source Vendor"]], [1500, 150, round2(num(second.Cost)! / 1500), "Check AdBlue Co"], "AdBlue KM run, km per litre, cost per km")
  const pr = rows("adblue/adblue-purchases.csv").find((r) => r["Voucher / Invoice"] === "AB-1")!
  assert.deepEqual([num(pr.Taxable), num(pr.GST), num(pr["Purchase Value"]), num(pr.Paid), num(pr.Outstanding), pr.Payment], [9000, 1620, 10620, 5000, 5620, "Partially Paid"], "an AdBlue purchase: GST, value, paid, outstanding")
  assert.equal(purchase.totalCost, 9000)
  const vend = rows("adblue/adblue-vendors.csv").find((r) => r.Vendor === "Check AdBlue Co")!
  assert.deepEqual([num(vend["Purchase Value"]), num(vend.Outstanding), num(vend.Advance)], [11620, 5620, 500], "the AdBlue vendor's account (bulk + direct on credit, advance)")
  // Tyre: line totals, invoice total = Σ lines, paid / outstanding.
  const tyreRow = rows("vehicle-service/tyre-invoices.csv").find((r) => r["Bill No."] === "T-1")!
  const t1 = round2(2000 * 1.18) + round2(333.33 + round2(333.33 * 0.05))
  assert.deepEqual([num(tyreRow["Invoice Total"]), num(tyreRow.Paid), num(tyreRow.Outstanding), tyreRow["Payment Status"], tyreRow.Company], [t1, 1000, round2(t1 - 1000), "Partially Paid", custName], "a tyre invoice's totals and payment")
  assert.equal(rows("vehicle-service/tyre-invoices.csv").find((r) => r["Bill No."] === "T-2")!.Company, "Office / No Customer")
  const items = rows("vehicle-service/tyre-invoice-items.csv").filter((r) => r["Bill No."] === "T-1")
  assert.deepEqual(items.map((r) => [r["Repair Type"], r.Brand, r["Tax Type"], num(r["KM Run"]), num(r["Total Value"])]), [["Check New Tyre", "Check Brand", "CGST + SGST", 40000, 2360], ["Check New Tyre", "", "IGST", null, round2(333.33 + round2(333.33 * 0.05))]], "tyre lines: names, tax type, KM run")
  // Expense: customer and status as the screens show them; broker outstanding and advance.
  const road = rows("expense/road-tax.csv")[0]
  assert.deepEqual([road["Vehicle Number"], road["Customer Company"], road["Paying Company"], road.Status], [V.regNo, custName, "VT", "Active"], "road tax as the screen shows it")
  assert.deepEqual([rows("expense/fines.csv")[0].Driver, rows("expense/fines.csv")[0]["Payment Status"]], [drv.name, "Paid"], "a fine's driver from the driver master")
  const bills = rows("expense/broker-bills.csv")
  assert.deepEqual(bills.map((b) => [b["Bill No."], b["Vehicle Number"], num(b.Outstanding), b.Status, b["Payment Mode"]]), [["BB-1", `${V.regNo}; ${V2.regNo}`, 0, "Paid", "Credit"], ["BB-2", "", 0, "Paid", "Paid on Spot"]], "broker bills: several vehicles in one row, settled oldest first")
  const bp = rows("expense/broker-payments.csv").find((r) => r.Method === "Cash")!
  assert.deepEqual([num(bp["Allocated to Bills"]), num(bp.Advance)], [800, 200], "a broker payment: 800 to the credit bill, 200 advance")
  assert.deepEqual(rows("expense/broker-accounts.csv").map((a) => [a.Broker, num(a.Outstanding), num(a.Advance)]), [["Check Broker", 0, 200]], "the broker's account")
  assert.deepEqual(rows("settings/month-locks.csv").map((r) => [r.Module, r.Month, r.State]), [["All modules (Monthly Sheet Lock)", "2026-09", "Locked"], ["Expense · Fitness", "2026-10", "Locked"]], "month locks")

  /* 5. No duplicated totals: Σ exported = Σ records; children sum to their parents */
  assert.equal(total("fuel/diesel-entries.csv", "Amount"), sumOf(data.diesel, (e) => e.amount), "Σ diesel Amount = Σ fills")
  assert.equal(total("fuel/diesel-entries.csv", "Quantity"), sumOf(data.diesel, (e) => e.litres), "Σ diesel litres")
  assert.equal(total("operations/trips.csv", "Revenue"), sumOf(data.trips, (t) => t.revenue), "Σ trip revenue")
  assert.equal(total("finance/invoices.csv", "Total"), sumOf(data.invoices, (i) => i.total), "Σ invoice totals")
  assert.equal(total("finance/payments.csv", "Amount"), sumOf(data.payments, (p) => p.amount), "Σ payments")
  assert.equal(total("finance/receipt-allocations.csv", "Amount"), sumOf(data.payments, (p) => sumOf(p.allocations, (a) => a.amount)), "Σ receipt allocations")
  for (const i of data.invoices) assert.equal(sumOf(rows("finance/invoice-lines.csv").filter((r) => r.Invoice === i.invoiceNo), (r) => num(r.Amount)!), sumOf(i.lines, (l) => l.amount), `${i.invoiceNo}: Σ lines = its lines, never repeated`)
  assert.equal(total("vehicle-service/tyre-invoice-items.csv", "Total Value"), total("vehicle-service/tyre-invoices.csv", "Invoice Total"), "Σ tyre lines = Σ tyre invoice totals")
  assert.equal(total("vehicle-service/tyre-payment-allocations.csv", "Amount Allocated"), total("vehicle-service/tyre-invoices.csv", "Paid"), "Σ tyre allocations = Σ paid")
  assert.equal(total("adblue/adblue-entries.csv", "Cost"), sumOf(data.adblue, (e) => e.amount), "Σ AdBlue cost")
  assert.equal(total("fuel/industrial-supply-tankers.csv", "Litres"), total("fuel/industrial-supplies.csv", "Quantity (L)"), "Σ industrial tanker litres = Σ supplied")
  assert.equal(total("expense/broker-allocations.csv", "Amount"), sumOf(data.brokerAllocations, (a) => a.amount), "Σ broker allocations")
  assert.equal(total("operations/customers.csv", "Outstanding"), total("finance/invoices.csv", "Outstanding"), "Σ customer outstanding = Σ invoice outstanding")

  /* 6. Who may export: DEV and OWNER; never EMP1, EMPLOYEE or the AdBlue profiles */
  const { can, canExportBusinessCsv } = await import("@/lib/permissions")
  const { profileCall } = await import("@/lib/server/erp/profiles")
  const ROLE_RULES = [["DEV", true], ["OWNER", true], ["EMP1", false], ["EMPLOYEE", false], ["TATA_ADBLUE", false], ["ADBLUE", false]] as const
  const devFiles = exp.tables.map((t) => `${t.file}:${t.rows.length}`)
  for (const [role, allowed] of ROLE_RULES) {
    assert.equal(canExportBusinessCsv(role), allowed, `${role}: Export CSV ${allowed ? "shown" : "hidden"} in Settings → Data`)
    setRole(role)
    if (allowed) {
      const mine = businessExportZip(buildBusinessTables(await loadBusinessData(api), today), new Date())
      // EMI (owner, 5 Dec 2026) is Dev's only: its files are in Dev's export, never the Owner's; everything else the same.
      const notEmi = (f: string) => !f.startsWith("finance/emi-")
      assert.deepEqual(mine.tables.map((t) => `${t.file}:${t.rows.length}`).filter(notEmi), devFiles.filter(notEmi), `${role}: the same complete export (EMI aside)`)
      assert.equal(mine.tables.some((t) => !notEmi(t.file)), role === "DEV", `${role}: EMI files ${role === "DEV" ? "included" : "never included"}`)
    } else await assert.rejects(loadBusinessData(api), /Only the Owner or Dev can export the business data/, `${role}: the API refuses the export`)
    // The JSON backup / restore and system administration stay Dev's: the Owner's CSV access grants none of it.
    for (const r of ["system", "accounts"] as const) assert.equal(can(role, r), role === "DEV", `${role}: ${r} is Dev only`)
  }
  for (const role of ["TATA_ADBLUE", "ADBLUE"] as const) assert.equal(profileCall(role, "admin.businessData", async () => 1), null, `${role}: admin.businessData is off the server's method list`)
  setRole("DEV")

  /* 7. Large: 20,000 more fills, every one exported */
  const template = readCollection("diesel_entries").find((e) => e.id === f1.id)!
  writeCollection("diesel_entries", [...readCollection("diesel_entries"), ...Array.from({ length: 20_000 }, (_, k) => ({ ...template, id: `dsl_big${k}`, date: "2026-11-09", odometerKm: null, litres: 1 + (k % 7), amount: round2((1 + (k % 7)) * 95.5), billNo: `BIG-${k}` }))])
  const big = await loadBusinessData(api)
  const bigZip = businessExportZip(buildBusinessTables(big, today), new Date())
  const bigRows = parseCsv(unzip(bigZip.zip).get("fuel/diesel-entries.csv")!).slice(1)
  assert.equal(bigRows.length, big.diesel.length, "20,000+ fills: every one")
  assert.ok(bigRows.length > 22_000)
  assert.equal(round2(bigRows.reduce((t, r) => t + Number(r[csv.get("fuel/diesel-entries.csv")![0].indexOf("Amount")]), 0)), sumOf(big.diesel, (e) => e.amount), "…and their total")

  console.log(`business export: ${contents.length} module files (${exp.rows} rows) — the screens' labels, names not ids, every record (archived and historical too), the ERP's own derived figures (KM since last fill, mileage, ledgers, outstanding, status), no total repeated, no partial export for a restricted role, 20,000+ fills: all checks passed`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
