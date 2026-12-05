import type { Metadata } from "next"
import { EmiLoanDetail } from "@/features/emi/emi-loan-detail"

export const metadata: Metadata = { title: "EMI loan" }

export default async function EmiLoanPage(props: PageProps<"/emi/[id]">) {
  const { id } = await props.params
  return <EmiLoanDetail id={id} />
}
