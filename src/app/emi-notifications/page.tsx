import type { Metadata } from "next"
import { EmiNotifications } from "@/features/emi/emi-notifications"

export const metadata: Metadata = { title: "EMI Notifications" }

export default function EmiNotificationsPage() {
  return <EmiNotifications />
}
