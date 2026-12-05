import type { Metadata } from "next"
import { EmiRegister } from "@/features/emi/emi-register"

export const metadata: Metadata = { title: "EMI" }

export default function EmiPage() {
  return <EmiRegister />
}
