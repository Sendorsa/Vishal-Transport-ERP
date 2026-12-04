/**
 * Diesel → mileage anomaly alerts (owner, 4 Dec 2026). When a fill is saved (created or edited) its recorded mileage is
 * compared with the vehicle's expected mileage; a difference of 1.5 km/L or more, either way, flags it for review. A
 * flag never stops a save. Pure rules — the API stores the flags (MileageAlert) and the screens count them.
 *
 *   Recorded mileage = the fill's own mileage, exactly as the vehicle page shows it: KM since last fill ÷ litres
 *                      (fillMileage, 2 decimals) — none for a first fill, a missing reading or a non-positive KM.
 *   Expected mileage = the vehicle's Rated mileage (Vehicles → "Rated mileage (km/L)", `mileageKmpl`) when it is set;
 *                      otherwise the median mileage of the vehicle's last (up to 10) valid fills before this one, if
 *                      there are at least 5; otherwise none — no benchmark is invented and the fill isn't checked.
 *   Flagged          = |recorded − expected| ≥ 1.5 km/L (both rounded to 2 decimals: 6.5 vs 5 flags, 6 vs 5 doesn't).
 *
 * Only Diesel and Petrol fills (km per litre); EV charging (km per kWh) isn't checked.
 */
import { round2 } from "@/lib/format"
import type { DieselEntry, MileageAlert, Vehicle } from "@/lib/types"
import { fillMileage, fillOrder, UNALLOCATED } from "./diesel"

export const MILEAGE_TOLERANCE = 1.5
/** The historical baseline needs at least this many earlier valid fills… */
export const HISTORY_MIN_FILLS = 5
/** …and uses at most this many (the most recent). */
export const HISTORY_FILLS = 10

export const BASIS_LABEL: Record<MileageAlert["basis"], string> = { RATED: "rated mileage", HISTORY: "the vehicle's recent average (median of earlier fills)" }

export interface MileageCheck {
  recordedKmpl: number
  expectedKmpl: number
  basis: MileageAlert["basis"]
  /** recorded − expected: + higher than expected, − lower. */
  deviation: number
  anomalous: boolean
}

/** A fill's mileage from its previous reading — the vehicle page's own figure (fillMileage). */
export function recordedMileage(e: Pick<DieselEntry, "odometerKm" | "litres">, prevOdometer: number | null) {
  const since = prevOdometer === null || e.odometerKm === null ? null : e.odometerKm - prevOdometer
  return fillMileage(since, e.litres)
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return round2(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2)
}

/** The benchmark: the rated mileage, else the recent median of earlier valid fills (≥ 5), else none. */
export function expectedMileage(vehicle: Pick<Vehicle, "mileageKmpl">, earlierMileages: number[]): { kmpl: number; basis: MileageAlert["basis"] } | null {
  if (vehicle.mileageKmpl > 0) return { kmpl: round2(vehicle.mileageKmpl), basis: "RATED" }
  const recent = earlierMileages.slice(-HISTORY_FILLS)
  return recent.length >= HISTORY_MIN_FILLS ? { kmpl: median(recent), basis: "HISTORY" } : null
}

/**
 * One fill against its vehicle's benchmark. `fills` = the vehicle's fills; `prev` = each fill's previous reading
 * (previousOdometers). null = not checkable (EV, no recorded mileage, no benchmark).
 */
export function checkFill(vehicle: Pick<Vehicle, "fuelType" | "mileageKmpl">, fills: DieselEntry[], prev: ReadonlyMap<string, number | null>, entryId: string): MileageCheck | null {
  if (vehicle.fuelType === "EV") return null
  const e = fills.find((x) => x.id === entryId)
  if (!e) return null
  const recorded = recordedMileage(e, prev.get(e.id) ?? null)
  if (recorded === null) return null
  const ordered = [...fills].sort(fillOrder)
  const earlier = ordered
    .slice(0, ordered.findIndex((x) => x.id === e.id))
    .map((x) => recordedMileage(x, prev.get(x.id) ?? null))
    .filter((m): m is number => m !== null)
  const expected = expectedMileage(vehicle, earlier)
  if (!expected) return null
  const deviation = round2(recorded - expected.kmpl)
  return { recordedKmpl: recorded, expectedKmpl: expected.kmpl, basis: expected.basis, deviation, anomalous: Math.abs(deviation) >= MILEAGE_TOLERANCE }
}

/**
 * Three states (owner, 5 Dec 2026): OPEN = unread (a red count), REVIEWED = read but unresolved (a red dot, no count),
 * CLEARED = resolved — the fill was edited back within ±1.5 km/L or deleted (nothing shown). Reading never resolves.
 */
export const isOpenAlert = (a: Pick<MileageAlert, "status">) => a.status === "OPEN"
export const isReadAlert = (a: Pick<MileageAlert, "status">) => a.status === "REVIEWED"
export const isUnresolvedAlert = (a: Pick<MileageAlert, "status">) => a.status !== "CLEARED"
export const deviationOf = (a: Pick<MileageAlert, "recordedKmpl" | "expectedKmpl">) => round2(a.recordedKmpl - a.expectedKmpl)
export const directionOf = (a: Pick<MileageAlert, "recordedKmpl" | "expectedKmpl">) => (deviationOf(a) > 0 ? "HIGHER" : "LOWER")

/** Which alerts a badge covers: all, one customer's (`UNALLOCATED` for fills without one) or one vehicle's. */
export type AlertScope = { customerId?: string; vehicleId?: string }
export const inAlertScope = (a: Pick<MileageAlert, "customerId" | "vehicleId">, s: AlertScope) =>
  (s.vehicleId === undefined || a.vehicleId === s.vehicleId) && (s.customerId === undefined || (a.customerId ?? UNALLOCATED) === s.customerId)

/**
 * What a badge shows for a scope (the sidebar and phone tab: all; a customer card; a vehicle): the unread count as a red
 * number; with none unread but a read alert still unresolved, a red dot; otherwise nothing — never a 0.
 */
export function alertBadge(alerts: Pick<MileageAlert, "status" | "customerId" | "vehicleId">[], scope: AlertScope = {}) {
  const mine = alerts.filter((a) => inAlertScope(a, scope))
  const unread = mine.filter(isOpenAlert).length
  const read = mine.filter(isReadAlert).length
  return { unread, read, show: unread ? ("COUNT" as const) : read ? ("DOT" as const) : null }
}
