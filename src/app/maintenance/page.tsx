import type { Metadata } from "next"
import { MaintenanceRegister } from "@/features/maintenance/maintenance-register"

export const metadata: Metadata = { title: "Maintenance" }

export default async function MaintenancePage(props: PageProps<"/maintenance">) {
  const { view } = await props.searchParams
  return <MaintenanceRegister initialView={view === "archived" ? "archived" : "active"} />
}
