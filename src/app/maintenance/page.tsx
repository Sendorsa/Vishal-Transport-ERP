import type { Metadata } from "next"
import { MaintenanceRegister } from "@/features/maintenance/maintenance-register"

export const metadata: Metadata = { title: "Maintenance" }

export default function MaintenancePage() {
  return <MaintenanceRegister />
}
