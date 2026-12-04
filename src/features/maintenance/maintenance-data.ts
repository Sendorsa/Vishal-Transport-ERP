"use client"

import { useMemo } from "react"
import { assignmentIndex, assignmentOn } from "@/domain/assignments"
import { invoiceTotals, OFFICE_FILTER, OFFICE_LABEL, type MaintenanceMaster, type MaintenanceMasterKind, type MaintenanceView } from "@/domain/maintenance"
import { useCustomers, useMaintenanceInvoices, useMaintenanceMasters, useMonthLocks, useSettings, useVehicleAssignments, useVehicles } from "@/lib/api/hooks"

/**
 * Everything the Maintenance screens read (shaped like useTyreData): bills as views (names and totals resolved), the
 * lists, the vehicles, a vehicle's company on a date — the ERP's own records through the API (the shared database or
 * this browser's store), with the role's permissions.
 */
export function useMaintenanceData() {
  const invoices = useMaintenanceInvoices()
  const masters = useMaintenanceMasters()
  const vehicles = useVehicles()
  const customers = useCustomers()
  const assignments = useVehicleAssignments()
  const settings = useSettings()
  const locks = useMonthLocks()
  return useMemo(() => {
    const vehicle = new Map((vehicles.data ?? []).map((v) => [v.id, v]))
    const customer = new Map((customers.data ?? []).map((c) => [c.id, c]))
    const master = new Map((masters.data ?? []).map((m) => [m.id, m]))
    const vehicleType = new Map((settings.data?.vehicleTypes ?? []).map((t) => [t.code, t.name]))
    const typeOf = (vehicleId: string) => {
      const code = vehicle.get(vehicleId)?.typeCode ?? ""
      return vehicleType.get(code) ?? code
    }
    const companyName = (id: string | null | undefined) => (id ? customer.get(id)?.shortName || customer.get(id)?.name || "—" : "—")
    const idx = assignmentIndex(assignments.data ?? [])
    /** The vehicle's customer on `date` (assignment history) — a preview; the API decides when the bill is saved. */
    const customerOn = (vehicleId: string, date: string) => (vehicleId && date ? (assignmentOn(idx, vehicleId, date)?.customerId ?? null) : null)
    const views: MaintenanceView[] = (invoices.data ?? []).map((x) => {
      const now = master.get(x.supplierId)?.name
      return {
        ...x,
        regNo: vehicle.get(x.vehicleId)?.regNo ?? "Unknown vehicle",
        vehicleType: typeOf(x.vehicleId),
        company: x.office ? OFFICE_LABEL : companyName(x.customerId),
        supplierNow: now && now !== x.supplierName ? now : null,
        totals: invoiceTotals(x),
      }
    })
    const list = masters.data ?? []
    const options = (kind: MaintenanceMasterKind, keep: string[] = []) =>
      list
        .filter((m) => m.kind === kind && (m.status === "ACTIVE" || keep.includes(m.id)))
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((m) => ({ value: m.id, label: m.status === "ARCHIVED" ? `${m.name} (archived)` : m.name }))
    return {
      ready: !!(invoices.data && masters.data && vehicles.data && customers.data && assignments.data && settings.data && locks.data),
      /** Monthly Sheet Lock overrides (who may change which month: canEditMonth). */
      locks: locks.data ?? [],
      error: invoices.error ?? masters.error,
      views,
      vehicles: vehicles.data ?? [],
      masters: list,
      vehicle,
      master,
      typeOf,
      companyName,
      customerOn,
      options,
      /** How many bills use a list entry (the Lists dialog). */
      usage: (m: MaintenanceMaster) => (invoices.data ?? []).filter((x) => (m.kind === "SUPPLIER" ? x.supplierId === m.id : x.items.some((i) => i.itemId === m.id))).length,
    }
  }, [invoices.data, invoices.error, masters.data, masters.error, vehicles.data, customers.data, assignments.data, settings.data, locks.data])
}
export type MaintenanceData = ReturnType<typeof useMaintenanceData>

/** Filter options for the register and the Monthly Sheet, from the bills themselves. */
export function maintenanceFilterOptions(d: MaintenanceData) {
  const by = <T,>(list: T[], key: (x: T) => [string, string]) =>
    [...new Map(list.map(key).filter(([k]) => k)).entries()].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label))
  return {
    company: [...by(d.views.filter((v) => !v.office), (v) => [v.customerId ?? "", v.company]), ...(d.views.some((v) => v.office) ? [{ value: OFFICE_FILTER, label: OFFICE_LABEL }] : [])],
    supplier: by(d.views, (v) => [v.supplierId, d.master.get(v.supplierId)?.name ?? v.supplierName]),
    vehicle: by(d.views, (v) => [v.vehicleId, v.regNo]),
    vehicleType: by(d.views, (v) => [v.vehicleType, v.vehicleType]),
    item: by(
      d.views.flatMap((v) => v.items),
      (i) => [i.itemId, d.master.get(i.itemId)?.name ?? i.itemName]
    ),
    taxType: [
      { value: "CGST_SGST", label: "SGST + CGST" },
      { value: "IGST", label: "IGST" },
    ],
  }
}
