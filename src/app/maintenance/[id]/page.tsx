import type { Metadata } from "next"
import { MaintenanceInvoiceDetail } from "@/features/maintenance/maintenance-invoice-detail"

export const metadata: Metadata = { title: "Maintenance invoice" }

export default async function MaintenanceInvoicePage(props: PageProps<"/maintenance/[id]">) {
  const { id } = await props.params
  const { from } = await props.searchParams
  return <MaintenanceInvoiceDetail id={id} fromSheet={from === "sheet"} />
}
