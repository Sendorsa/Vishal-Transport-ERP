import type { Metadata } from "next"
import { MaintenanceMonthlySheet } from "@/features/maintenance/maintenance-monthly-sheet"

export const metadata: Metadata = { title: "Maintenance Monthly Sheet" }

export default function MaintenanceMonthlySheetPage() {
  return <MaintenanceMonthlySheet />
}
