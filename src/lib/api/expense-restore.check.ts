/**
 * Restore Expense data from an export (owner, 2 Dec 2026):  npm run check:expense-restore
 * Real API on in-memory browser storage. A "Production" export is built from this workspace plus Expense records written
 * as the shared database holds them (historical shapes the entry API would refuse today), then restored:
 *   1. the plan: counts, local-only records, missing links, warnings — changes nothing;
 *   2. refused (nothing changed): local-only records not confirmed, a missing vehicle / customer / driver / allocation
 *      target, a file without Expense data, a role that can't;
 *   3. restored exactly: every Expense collection equal to the file's, figures (outstanding, advances, allocations)
 *      as calculated, compareExpenseExports identical, audit event;
 *   4. rerun: no duplicate; the default restore still keeps this browser's Expense data (C-7);
 *   5. a storage failure mid-restore rolls every key back;
 *   6. the comparison reports differences, ids in one file only and missing links.
 */
import assert from "node:assert/strict"
import { failure, loadCheckDemoData, setRole, storage } from "./test-browser"

async function main() {
  loadCheckDemoData()
  const { api } = await import("./index")
  const { exportBackup } = await import("./bootstrap")
  const { readCollection, readAuditEvents } = await import("@/lib/storage/local-store")
  const { blankExpense, billStatus, billOutstanding, paymentAdvance } = await import("@/domain/expenses")
  const { compareExpenseExports, expenseFigures, EXPENSE_RESTORE_COLLECTIONS } = await import("@/domain/expense-export")
  type Expense = import("@/lib/types").Expense
  setRole("DEV")

  const base = exportBackup()
  const [v1, v2, v3] = base.collections.vehicles!
  const cust = base.collections.customers![0]
  const drv = await api.drivers.create({ name: "Restore Check Driver", phone: "", licenseNo: "", licenseValidTill: "", companyCode: null, status: "ACTIVE" })
  const T = "2026-10-01T05:00:00.000Z"
  const rec = (id: string, section: Expense["section"], date: string, x: Partial<Expense>): Expense => ({ ...blankExpense(section, date), id, customerId: null, createdAt: T, updatedAt: T, ...x })
  // As the shared database holds them — including what today's entry rules refuse (an older bill with Amount Paid, a
  // payment without a method, a broker name with no broker record, an opening balance), and no Payment Mode.
  const prodExpenses: Expense[] = [
    rec("exp_p_rt_000001", "ROAD_TAX", "2026-09-03", { vehicleIds: [v1.id], customerId: cust.id, companyCode: "VT", companyConfirmed: true, description: "MV TAX", taxType: "Same state", amount: 30300, validFrom: "2026-10-01", validTill: "2026-12-31", remarks: "Q3 tax" }),
    rec("exp_p_in_000001", "INSURANCE", "2026-09-10", { vehicleIds: [v2.id], customerId: cust.id, companyCode: "VTHPL", provider: "New India", policyNo: "POL-77", amount: 48250.5, paymentMode: "NEFT", paymentReference: "UTR998877", validFrom: "2026-09-10", validTill: "2027-09-09" }),
    rec("exp_p_fc_000001", "FITNESS", "2026-09-12", { vehicleIds: [v3.id], companyCode: "VT", description: "FC 1 YEAR", amount: 1200 }),
    rec("exp_p_fn_000001", "FINE", "2026-09-15", { vehicleIds: [v1.id], driverId: drv.id, taxType: "Overload", amount: 2000, paymentStatus: "PAID", paymentDate: "2026-09-16", paymentReference: "CHALLAN-1", description: "Toll plaza" }),
    rec("exp_p_ob_000001", "BROKER", "2026-08-01", { entryType: "BROUGHT_FORWARD", broker: "ABC Bunk Broker", description: "Opening", amount: 5000 }),
    rec("exp_p_b1_000001", "BROKER", "2026-08-05", { entryType: "CHARGE", broker: "ABC Bunk Broker", billNo: "001", description: "Old bill", amount: 10000, paidAmount: 4000, paymentDate: "2026-08-06", paymentMode: "Cash", vehicleIds: [v1.id, v2.id], vehicleCount: 2 }),
    rec("exp_p_b2_000001", "BROKER", "2026-09-05", { entryType: "CHARGE", broker: "ABC Bunk Broker", billNo: "002", description: "Credit bill", amount: 3000, settlement: "CREDIT" }),
    rec("exp_p_b3_000001", "BROKER", "2026-09-06", { entryType: "CHARGE", broker: "ABC Bunk Broker", billNo: "003", description: "Partly paid bill", amount: 2000, settlement: "CREDIT" }),
    rec("exp_p_p1_000001", "BROKER", "2026-09-20", { entryType: "PAYMENT", broker: "ABC Bunk Broker", paidAmount: 1500, paymentDate: "2026-09-20", paymentMode: "UPI", paymentReference: "V-12", remarks: "Part payment" }),
    rec("exp_p_p2_000001", "BROKER", "2026-09-25", { entryType: "PAYMENT", broker: "ABC Bunk Broker", paidAmount: 7000, paymentDate: "2026-09-25" }), // older: no method, never allocated
    rec("exp_p_xx_000001", "BROKER", "2026-09-26", { entryType: "CHARGE", broker: "Unlisted Broker", description: "Name only", amount: 800 }),
  ]
  const prodAllocs = [
    { id: "bal_p_000000001", paymentId: "exp_p_p1_000001", billId: "exp_p_b3_000001", amount: 1500, date: "2026-09-20", requestId: null, createdAt: T, updatedAt: T },
  ]
  const prodFile = structuredClone({
    ...base,
    label: "Production export (check)",
    collections: {
      ...base.collections,
      drivers: readCollection("drivers"),
      expenses: prodExpenses,
      brokers: [{ id: "brk_p_000000001", name: "ABC Bunk Broker", createdAt: T, updatedAt: T }],
      expense_month_locks: [{ id: "eml_p_000000001", month: "2026-08", section: "BROKER" as const, createdAt: T, updatedAt: T }],
      expense_import_batches: [
        { id: "imp_p_000000001", sourceLabel: "Browser backup 27 Nov", sourceFingerprint: "ab".repeat(32), exportedAt: T, summary: { entries: 1 }, sourceSnapshot: {}, items: [{ sourceCollection: "expenses" as const, sourceId: "exp_p_rt_000001", outcome: "IMPORTED" as const, targetId: "exp_p_rt_000001", reason: "" }], createdAt: T, updatedAt: T },
      ],
      broker_allocations: prodAllocs,
    },
  })

  // This browser's own Expense data: one record the file doesn't have (local-only), one the file replaces.
  const localOnly = await api.expenses.create({ ...blankExpense("FITNESS", "2026-10-05"), vehicleIds: [v2.id], companyCode: "VT", description: "LOCAL FC", amount: 999 })
  const snapshot = () => JSON.stringify(Object.keys(storage).filter((k) => k.startsWith("vt:") && !k.startsWith("vt:ui:")).sort().map((k) => [k, storage.getItem(k)]))
  // Every data key, the audit log included (a refused call adds no event); not the session.
  const before = snapshot()

  /* 1. the plan */
  const plan = await api.admin.restorePlan(prodFile)
  assert.equal(plan.present, true)
  assert.deepEqual(plan.perCollection.find((c) => c.collection === "expenses"), { collection: "expenses", inFile: 11, local: 1, replaced: 0, added: 11, localOnly: 1 }, "plan: 11 in the file, 1 local-only")
  assert.deepEqual(plan.localOnly.map((r) => r.id), [localOnly.id], "…the local-only record named")
  assert.deepEqual(plan.missing, [], "…no missing link")
  assert.equal(plan.warnings.length, 1, "…one broker name without a broker record (a warning, restored as it is)")
  assert.equal(snapshot(), before, "the plan changes nothing")

  /* 2. refusals — nothing changed */
  const refused = async (p: Promise<unknown>, why: RegExp, msg: string) => {
    await assert.rejects(p, why, msg)
    assert.equal(snapshot(), before, `${msg}: nothing changed`)
  }
  await refused(api.admin.restoreBackup(prodFile, "prod.json", { expenses: { confirmLocalOnly: 0 } }), /1 Expense record in this browser is not in the file/, "local-only records not confirmed")
  const broken = structuredClone(prodFile)
  broken.collections.expenses![0].vehicleIds = ["veh_gone"]
  broken.collections.expenses![1].customerId = "cus_gone"
  broken.collections.expenses![3].driverId = "drv_gone"
  broken.collections.broker_allocations![0].billId = "exp_gone"
  const bp = await api.admin.restorePlan(broken)
  assert.equal(bp.missing.length, 4, "missing links listed: vehicle, customer, driver, allocation target")
  await refused(api.admin.restoreBackup(broken, "broken.json", { expenses: { confirmLocalOnly: 1 } }), /point to 4 missing records/, "missing links: refused, never skipped")
  const crossBroker = structuredClone(prodFile)
  crossBroker.collections.broker_allocations![0].billId = "exp_p_xx_000001"
  await refused(api.admin.restoreBackup(crossBroker, "x.json", { expenses: { confirmLocalOnly: 1 } }), /different brokers/, "an allocation across brokers: refused")
  const noExpense = structuredClone(prodFile) as { collections: Record<string, unknown> }
  delete noExpense.collections.expenses
  await refused(api.admin.restoreBackup(noExpense, "old.json", { expenses: { confirmLocalOnly: 1 } }), /has no Expense data/, "a file without Expense data can't replace this browser's")
  const dupIds = structuredClone(prodFile)
  dupIds.collections.expenses!.push({ ...dupIds.collections.expenses![0] })
  await refused(api.admin.restoreBackup(dupIds, "dup.json", { expenses: { confirmLocalOnly: 1 } }), /duplicate id exp_p_rt_000001/, "a file with a duplicate id: refused")
  for (const r of ["EMPLOYEE", "EMP1"] as const) {
    setRole(r)
    await refused(api.admin.restoreBackup(prodFile, "prod.json", { expenses: { confirmLocalOnly: 1 } }), /Only the Owner or Dev can restore/, `${r}: refused`)
  }

  /* 5. a storage failure mid-restore: every key rolled back (other modules too) */
  setRole("OWNER")
  failure.key = "vt:expenses"
  failure.once = true
  await refused(api.admin.restoreBackup(prodFile, "prod.json", { expenses: { confirmLocalOnly: 1 } }), /simulated storage failure on vt:expenses/, "a write failing mid-restore")
  failure.key = null

  /* 3. restored exactly */
  await api.admin.restoreBackup(prodFile, "prod.json", { expenses: { confirmLocalOnly: 1 } })
  const local = exportBackup()
  for (const k of EXPENSE_RESTORE_COLLECTIONS) assert.deepEqual(local.collections[k], prodFile.collections[k], `${k}: exactly the file's (ids, dates, amounts, methods, references, notes, vehicles in order)`)
  assert.ok(!readCollection("expenses").some((x) => x.id === localOnly.id), "the confirmed local-only record is gone")
  assert.deepEqual(readCollection("vehicles"), prodFile.collections.vehicles, "the vehicles the records point to came with them")
  const cmp = compareExpenseExports(prodFile.collections, local.collections)
  assert.equal(cmp.same, true, "compare: the browser's Expense data = the export's")
  const f = expenseFigures(local.collections)
  const exp = (id: string) => readCollection("expenses").find((x) => x.id === id)!
  const allocs = readCollection("broker_allocations")
  assert.deepEqual(
    [billStatus(exp("exp_p_b1_000001"), allocs), billOutstanding(exp("exp_p_b1_000001"), allocs), billStatus(exp("exp_p_b2_000001"), allocs), billStatus(exp("exp_p_b3_000001"), allocs), billOutstanding(exp("exp_p_b3_000001"), allocs)],
    ["PARTIAL", 6000, "CREDIT", "PARTIAL", 500],
    "historical bill (Amount Paid 4,000): Partial 6,000 · credit bill: Credit · bill with a 1,500 allocation: Partial 500"
  )
  assert.deepEqual([paymentAdvance(exp("exp_p_p1_000001"), allocs), paymentAdvance(exp("exp_p_p2_000001"), allocs)], [0, 7000], "allocated payment: no advance · older payment: all advance (no allocation invented)")
  assert.deepEqual(
    [f.totalExpense, f.totalPayments, f.paidOnBills, f.totalOutstanding, f.vendorAdvances, f.payments],
    [30300 + 48250.5 + 1200 + 2000 + 10000 + 3000 + 2000 + 800, 8500, 4000, 5000 + 6000 + 3000 + 500 + 800, 7000, { allocated: 1, partlyAllocated: 0, unallocated: 1, allocatedAmount: 1500, unallocatedAmount: 7000 }],
    "figures: expense, payments, paid on bills, outstanding, advances, allocation states"
  )
  assert.deepEqual(f.brokers["ABC BUNK BROKER"], { broker: "ABC Bunk Broker", charges: 20000, payments: 8500, outstanding: 14500, advance: 7000 }, "broker-wise")
  const ev = readAuditEvents().at(-1)!
  assert.ok(ev.action === "DATA_RESET" && /Expense included/.test(ev.label) && /11 expenses/.test(ev.label), "audited: DATA_RESET, Expense included, counts")

  /* 4. rerun: identical, no duplicate; a default restore still keeps this browser's Expense data */
  const again = await api.admin.restorePlan(prodFile)
  assert.deepEqual([again.localOnly.length, again.perCollection.find((c) => c.collection === "expenses")!.replaced], [0, 11], "rerun plan: nothing local-only, 11 replaced")
  await api.admin.restoreBackup(prodFile, "prod.json", { expenses: { confirmLocalOnly: 0 } })
  assert.deepEqual(exportBackup().collections.expenses, prodFile.collections.expenses, "rerun: the same 11 records, no duplicate")
  assert.equal(new Set(readCollection("expenses").map((x) => x.id)).size, readCollection("expenses").length)
  const other = structuredClone(prodFile)
  other.collections.expenses = []
  await api.admin.restoreBackup(other, "other.json")
  assert.equal(readCollection("expenses").length, 11, "a restore without the Expense option keeps this browser's Expense data (C-7)")

  /* 6. the comparison reports differences */
  const b = structuredClone(prodFile.collections)
  b.expenses![0].amount = 30301
  b.expenses!.pop()
  b.broker_allocations = []
  const d = compareExpenseExports(prodFile.collections, b)
  assert.equal(d.same, false)
  assert.deepEqual(d.ids.find((x) => x.collection === "expenses")!.onlyInA, ["exp_p_xx_000001"], "ids in one file only")
  assert.deepEqual(d.ids.find((x) => x.collection === "broker_allocations")!.onlyInA, ["bal_p_000000001"])
  assert.deepEqual(d.changed.find((x) => x.collection === "expenses")!.ids, ["exp_p_rt_000001"], "records that differ")
  assert.ok(d.rows.some((r) => r.figure === "Total expense" && r.a !== r.b) && d.rows.some((r) => r.figure === "Vendor advances" && r.a === 7000 && r.b === 8500), "figures that differ")
  assert.ok(!d.brokerRows.every(d.brokerSame), "broker-wise difference")
  assert.equal(compareExpenseExports(broken.collections, broken.collections).same, false, "a file with missing links is never 'identical'")

  /* 7. Clear all data (owner, 2 Dec 2026): Expense kept by default (C-7); deleted — all five, cache too — only when chosen */
  {
    const { expenseLinkProblems } = await import("@/domain/expense-export")
    setRole("OWNER")
    await api.admin.restoreBackup(prodFile, "prod.json", { expenses: { confirmLocalOnly: 0 } })
    const KEYS = ["vt:expenses", "vt:brokers", "vt:expenseMonthLocks", "vt:expenseImportBatches", "vt:brokerAllocations"]
    const counts = () => api.admin.localExpenseCounts()
    const full = { expenses: 11, brokers: 1, expense_month_locks: 1, expense_import_batches: 1, broker_allocations: 1 }
    assert.deepEqual(await counts(), full, "the Clear dialog's count: every Expense collection")
    // Warm every cache the app reads Expense through (storage cache and the API lists).
    assert.equal((await api.expenses.list()).length, 11)
    assert.equal((await api.brokerAllocations.list()).length, 1)
    assert.equal((await api.brokers.list()).length, 1)

    await api.admin.clearAllData()
    assert.deepEqual(await counts(), full, "Clear all data without the option: Expense kept (C-7)")
    assert.equal(readCollection("customers").length, 0, "…the rest cleared")

    const keep = snapshot()
    for (const r of ["EMPLOYEE", "EMP1"] as const) {
      setRole(r)
      await assert.rejects(api.admin.clearAllData({ expenses: true }), /Only the Owner or Dev/, `${r} can't clear`)
      assert.equal(snapshot(), keep, `${r}: nothing changed`)
    }
    setRole("OWNER")
    failure.key = "vt:auditEvents"
    failure.once = true
    await assert.rejects(api.admin.clearAllData({ expenses: true }), /simulated storage failure on vt:auditEvents/, "a failed write at the end of the clear")
    assert.equal(snapshot(), keep, "…rolls every key back: Expense data still there")
    assert.equal((await api.expenses.list()).length, 11, "…and the cache reads the restored data")

    const events = readAuditEvents().length
    await api.admin.clearAllData({ expenses: true })
    for (const k of KEYS) assert.equal(storage.getItem(k), null, `${k} removed from storage`)
    assert.deepEqual(await counts(), { expenses: 0, brokers: 0, expense_month_locks: 0, expense_import_batches: 0, broker_allocations: 0 }, "every Expense collection empty")
    assert.deepEqual([(await api.expenses.list()).length, (await api.brokerAllocations.list()).length, (await api.brokers.list()).length, (await api.expenseMonths.list()).length], [0, 0, 0, 0], "no stale cached record: entries, allocations, brokers, month locks")
    assert.deepEqual(expenseLinkProblems(exportBackup().collections).missing, [], "no orphaned allocation or link left behind")
    assert.equal(readCollection("tankers").length, 3, "…the clean workspace (three tankers)")
    assert.equal(storage.getItem("vt:ui:role"), "OWNER", "the session is kept")
    assert.equal(readAuditEvents().length, events + 1, "the audit trail is kept, plus the clear's event")
    assert.match(readAuditEvents().at(-1)!.label, /Expense data deleted too \(15 records\)/)

    // Restore after a clear: without the option the (empty) local Expense data is kept; with it, replaced.
    await api.admin.restoreBackup(prodFile, "prod.json")
    assert.equal(readCollection("expenses").length, 0, "restore without the Expense option: local Expense data unchanged")
    await api.admin.restoreBackup(prodFile, "prod.json", { expenses: { confirmLocalOnly: 0 } })
    assert.deepEqual(exportBackup().collections.expenses, prodFile.collections.expenses, "restore with it: replaced by the file's")
  }

  console.log("expense restore: plan, refusals (local-only, missing links, no Expense data, duplicates, roles), exact restore, figures, rerun, rollback, comparison; clear all data with / without Expense, cache, rollback: all checks passed")
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
