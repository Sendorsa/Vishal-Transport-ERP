"use client"

import { useMemo } from "react"
import { invoiceTotals, OFFICE_FILTER, OFFICE_LABEL, type MaintenanceMaster, type MaintenanceMasterKind, type MaintenanceView } from "@/domain/maintenance"
import { prototype, usePrototypeState } from "./prototype-store"

/**
 * Everything the Maintenance screens read (owner, 2 Dec 2026), shaped like useTyreData: invoices as views (names and
 * totals resolved), the lists, vehicles, the vehicle's company on a date. Today it reads the GUI prototype's in-memory
 * store; connecting the real Maintenance API later replaces this hook's body, not the screens.
 */
export function useMaintenanceData() {
  const s = usePrototypeState()
  return useMemo(() => {
    const vehicle = new Map(s.vehicles.map((v) => [v.id, v]))
    const customer = new Map(s.customers.map((c) => [c.id, c]))
    const master = new Map(s.masters.map((m) => [m.id, m]))
    const companyName = (id: string | null | undefined) => (id ? (customer.get(id)?.name ?? "—") : "—")
    /** The vehicle's customer on `date` (assignment history, inclusive dates; open-ended = current). */
    const customerOn = (vehicleId: string, date: string) =>
      vehicleId && date ? (s.assignments.find((a) => a.vehicleId === vehicleId && a.startDate <= date && (a.endDate === null || a.endDate >= date))?.customerId ?? null) : null
    const views: MaintenanceView[] = s.invoices.map((x) => {
      const v = vehicle.get(x.vehicleId)
      const now = master.get(x.supplierId)?.name
      return {
        ...x,
        regNo: v?.regNo ?? "Unknown vehicle",
        vehicleType: v?.type ?? "",
        company: x.office ? OFFICE_LABEL : companyName(x.customerId),
        supplierNow: now && now !== x.supplierName ? now : null,
        totals: invoiceTotals(x),
      }
    })
    const options = (kind: MaintenanceMasterKind, keep: string[] = []) =>
      s.masters
        .filter((m) => m.kind === kind && (m.status === "ACTIVE" || keep.includes(m.id)))
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((m) => ({ value: m.id, label: m.status === "ARCHIVED" ? `${m.name} (archived)` : m.name }))
    return {
      ready: s.vehicles.length > 0,
      views,
      vehicles: s.vehicles,
      customers: s.customers,
      masters: s.masters,
      vehicle,
      master,
      companyName,
      customerOn,
      options,
      /** How many invoices use a list entry (the Lists dialog). */
      usage: (m: MaintenanceMaster) => s.invoices.filter((x) => (m.kind === "SUPPLIER" ? x.supplierId === m.id : x.items.some((i) => i.itemId === m.id))).length,
    }
  }, [s])
}
export type MaintenanceData = ReturnType<typeof useMaintenanceData>

/** Writes — today the prototype's in-memory store (nothing leaves the tab); later the Maintenance API. */
export const useMaintenanceActions = () => prototype

/** Filter options for the register and the Monthly Sheet, from the invoices themselves. */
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
