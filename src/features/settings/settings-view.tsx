"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { Building2, Check, Database, Download, Plus, RotateCcw, Trash2, Upload, X } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { DataTable } from "@/components/shared/data-table"
import { FormModal } from "@/components/shared/form-modal"
import { Field, NoAccess, PageSkeleton } from "@/components/shared/misc"
import { PageHeader } from "@/components/shared/page-header"
import { SimpleSelect } from "@/components/shared/simple-select"
import { StatusBadge } from "@/components/shared/status-badge"
import { ExpenseImportPanel } from "./expense-import"
import { assembleSystemBackup, backupFileName } from "@/lib/backup/assemble-system-backup"
import { buildBusinessTables, businessExportFileName, businessExportZip } from "@/lib/backup/business-export"
import { fetchBackup, fetchBusinessData, fetchLocalExpenseCounts, fetchRestorePlan, useAdminAction, useRestoreBackup, useSettings, useSetupTankerMasters, useUpdateSettings } from "@/lib/api/hooks"
import { isSharedBackend } from "@/lib/api/client"
import { can as roleCan, hasOwnerAuthority } from "@/lib/permissions"
import { useCan, useRole, useSession } from "@/lib/app-state"
import { STATES } from "@/lib/constants"
import { formatDate, todayISO } from "@/lib/format"
import { can as canRole, canExportBusinessCsv, ROLES, type Resource } from "@/lib/permissions"
import { storageUsage } from "@/lib/storage/local-store"
import type { ExpenseRestorePlan } from "@/lib/api/bootstrap"
import { formatINR } from "@/lib/format"
import type { CompanyProfile, ExpenseCategory, Settings, VehicleType } from "@/lib/types"
import { cn } from "@/lib/utils"

export function SettingsView() {
  const can = useCan()
  const settings = useSettings()
  const update = useUpdateSettings()
  const editable = can("settings", "edit")

  if (!can("settings")) return <NoAccess what="settings" />
  if (settings.isLoading || !settings.data) return <PageSkeleton />
  const s = settings.data

  const patch = async (p: Partial<Settings>, msg = "Settings saved") => {
    await update.mutateAsync(p)
    toast.success(msg)
  }

  return (
    <div>
      <PageHeader
        title="Settings"
        description="Company profiles, master lists and demo controls."
        actions={
          <Button asChild variant="outline" size="sm">
            <Link href="/settings/users">User accounts</Link>
          </Button>
        }
      />
      <Tabs defaultValue="company">
        <TabsList className="max-w-full justify-start overflow-x-auto">
          <TabsTrigger value="company">Company profile</TabsTrigger>
          <TabsTrigger value="categories">Expense categories</TabsTrigger>
          <TabsTrigger value="types">Vehicle types</TabsTrigger>
          <TabsTrigger value="roles">Roles</TabsTrigger>
          <TabsTrigger value="data">Data</TabsTrigger>
        </TabsList>

        <TabsContent value="company" className="mt-4 space-y-4">
          <GroupStructure companies={s.companies} />
          <div className="grid gap-4 xl:grid-cols-2">
            {s.companies.map((c) => (
              <CompanyCard
                key={JSON.stringify(c)}
                company={c}
                editable={editable}
                pending={update.isPending}
                onSave={(next) => patch({ companies: s.companies.map((x) => (x.code === next.code ? next : x)) }, `${next.name} saved`)}
              />
            ))}
          </div>
          <Card size="sm">
            <CardHeader>
              <CardTitle className="text-sm font-semibold">Tax defaults</CardTitle>
            </CardHeader>
            <CardContent>
              <TaxDefaults settings={s} editable={editable} onSave={(p) => patch(p)} />
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="categories" className="mt-4">
          <CategoryManager items={s.expenseCategories} editable={editable} onChange={(expenseCategories) => patch({ expenseCategories })} />
        </TabsContent>


        <TabsContent value="types" className="mt-4">
          <VehicleTypeManager items={s.vehicleTypes} editable={editable} onChange={(vehicleTypes) => patch({ vehicleTypes })} />
        </TabsContent>

        <TabsContent value="roles" className="mt-4">
          <RolesPanel />
        </TabsContent>

        <TabsContent value="data" className="mt-4">
          {isSharedBackend ? <SharedDataPanel /> : <DataPanel />}
        </TabsContent>
      </Tabs>
    </div>
  )
}

/* ------------------------------------------------------------------ Company */

function GroupStructure({ companies }: { companies: CompanyProfile[] }) {
  const parent = companies.find((c) => c.isPrimary)
  const children = companies.filter((c) => c.parentCode === parent?.code)
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="text-sm font-semibold">Group structure</CardTitle>
        <CardDescription>One tenant · VT is the primary company and manages VTHPL and the Vishal Gasoline outlet.</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col gap-2 text-sm md:flex-row md:items-center">
          <div className="rounded-lg border bg-muted/40 px-3 py-2 font-medium">Vishal Group</div>
          <span className="hidden text-muted-foreground md:inline">→</span>
          {parent && (
            <div className="rounded-lg border px-3 py-2">
              <div className="font-medium">{parent.name} (primary)</div>
              <div className="text-xs text-muted-foreground">Goods transport · Property · Vishal Gasoline (Jio-bp)</div>
            </div>
          )}
          <span className="hidden text-muted-foreground md:inline">→ manages →</span>
          {children.map((c) => (
            <div key={c.code} className="rounded-lg border px-3 py-2">
              <div className="font-medium">{c.legalName}</div>
              <div className="text-xs text-muted-foreground">Staff & school buses · Taxi · Manpower</div>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  )
}

function CompanyCard({ company, editable, pending, onSave }: { company: CompanyProfile; editable: boolean; pending: boolean; onSave: (c: CompanyProfile) => void }) {
  const [c, setC] = useState(company)
  const dirty = JSON.stringify(c) !== JSON.stringify(company)
  const set = <K extends keyof CompanyProfile>(k: K) => (v: CompanyProfile[K]) => setC((x) => ({ ...x, [k]: v }))
  const text = (k: keyof CompanyProfile, label: string, cls?: string) => (
    <Field label={label} className={cls}>
      <Input value={String(c[k] ?? "")} disabled={!editable} onChange={(e) => set(k)(e.target.value as never)} />
    </Field>
  )
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-sm font-semibold">
          <Building2 className="size-4" /> {company.name}
          <StatusBadge status={company.code} />
          {company.isPrimary && <StatusBadge status="PRIMARY" label="Primary" tone="green" />}
        </CardTitle>
      </CardHeader>
      <CardContent className="grid gap-3 sm:grid-cols-2">
        {text("legalName", "Legal name", "sm:col-span-2")}
        {text("gstin", "GSTIN")}
        {text("pan", "PAN")}
        {text("address", "Address", "sm:col-span-2")}
        {text("city", "City")}
        <Field label="State">
          <SimpleSelect
            value={c.state}
            disabled={!editable}
            onChange={(v) => setC((x) => ({ ...x, state: v, stateCode: STATES.find((st) => st.name === v)?.code ?? x.stateCode }))}
            options={STATES.map((st) => ({ value: st.name, label: `${st.name} (${st.code})` }))}
          />
        </Field>
        {text("phone", "Phone")}
        {text("email", "Email")}
        {text("bankName", "Bank")}
        {text("bankAccount", "Account no.")}
        {text("ifsc", "IFSC")}
        {text("invoicePrefix", "Invoice prefix")}
        {editable && (
          <div className="flex items-end justify-end gap-2 sm:col-span-2">
            <Button variant="outline" disabled={!dirty} onClick={() => setC(company)}>
              Discard
            </Button>
            <Button disabled={!dirty || pending} onClick={() => onSave(c)}>
              Save {company.code}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

function TaxDefaults({ settings, editable, onSave }: { settings: Settings; editable: boolean; onSave: (p: Partial<Settings>) => void }) {
  const [v, setV] = useState({ defaultTaxRate: settings.defaultTaxRate, tdsRate: settings.tdsRate, sacCode: settings.sacCode })
  return (
    <div className="grid gap-3 sm:grid-cols-4">
      <Field label="Default GST rate (%)">
        <Input type="number" value={v.defaultTaxRate} disabled={!editable} onChange={(e) => setV({ ...v, defaultTaxRate: Number(e.target.value) })} />
      </Field>
      <Field label="Customer TDS rate (%)" hint="194C transport">
        <Input type="number" step="0.1" value={v.tdsRate} disabled={!editable} onChange={(e) => setV({ ...v, tdsRate: Number(e.target.value) })} />
      </Field>
      <Field label="SAC code">
        <Input value={v.sacCode} disabled={!editable} onChange={(e) => setV({ ...v, sacCode: e.target.value })} />
      </Field>
      {editable && (
        <div className="flex items-end">
          <Button variant="outline" onClick={() => onSave(v)}>
            Save tax defaults
          </Button>
        </div>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ Master lists */

function ActiveToggle({ active, disabled, onChange }: { active: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return <Switch checked={active} disabled={disabled} onCheckedChange={onChange} onClick={(e) => e.stopPropagation()} />
}

function CategoryManager({ items, editable, onChange }: { items: ExpenseCategory[]; editable: boolean; onChange: (x: ExpenseCategory[]) => void }) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState({ name: "", kind: "EXPENSE", vehicleLinked: "no" })
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">Heads used on outgoing payments. Settlement heads clear a liability and stay out of the P&L.</p>
        {editable && (
          <Button size="sm" onClick={() => setOpen(true)}>
            <Plus /> Add category
          </Button>
        )}
      </div>
      <DataTable
        data={items}
        getRowId={(c) => c.code}
        pageSize={50}
        columns={[
          { id: "name", header: "Name", cell: (c) => <span className="font-medium">{c.name}</span> },
          { id: "code", header: "Code", hideOnMobile: true, cell: (c) => <code className="text-xs text-muted-foreground">{c.code}</code> },
          { id: "kind", header: "Type", cell: (c) => <StatusBadge status={c.kind} label={c.kind === "EXPENSE" ? "P&L expense" : "Settlement"} tone={c.kind === "EXPENSE" ? "blue" : "gray"} /> },
          { id: "veh", header: "Vehicle-linked", hideOnMobile: true, cell: (c) => (c.vehicleLinked ? <Check className="size-4 text-success" /> : <X className="size-4 text-muted-foreground" />) },
          { id: "active", header: "Active", align: "right", cell: (c) => <ActiveToggle active={c.active} disabled={!editable} onChange={(a) => onChange(items.map((x) => (x.code === c.code ? { ...x, active: a } : x)))} /> },
        ]}
      />
      <FormModal
        open={open}
        onOpenChange={setOpen}
        title="New expense category"
        onSubmit={() => {
          const code = draft.name.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "")
          if (!code) return toast.error("Enter a name")
          if (items.some((x) => x.code === code)) return toast.error("A category with this name exists")
          onChange([...items, { code, name: draft.name.trim(), kind: draft.kind as ExpenseCategory["kind"], vehicleLinked: draft.vehicleLinked === "yes", active: true }])
          setDraft({ name: "", kind: "EXPENSE", vehicleLinked: "no" })
          setOpen(false)
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" required className="sm:col-span-2">
            <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="AdBlue" />
          </Field>
          <Field label="Type">
            <SimpleSelect value={draft.kind} onChange={(v) => setDraft({ ...draft, kind: v })} options={[{ value: "EXPENSE", label: "P&L expense" }, { value: "SETTLEMENT", label: "Settlement" }]} />
          </Field>
          <Field label="Linked to a vehicle?">
            <SimpleSelect value={draft.vehicleLinked} onChange={(v) => setDraft({ ...draft, vehicleLinked: v })} options={[{ value: "yes", label: "Yes" }, { value: "no", label: "No" }]} />
          </Field>
        </div>
      </FormModal>
    </div>
  )
}

function VehicleTypeManager({ items, editable, onChange }: { items: VehicleType[]; editable: boolean; onChange: (x: VehicleType[]) => void }) {
  const [open, setOpen] = useState(false)
  const [d, setD] = useState({ name: "", category: "BUS", seats: "", mileage: "" })
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">Vehicle classes with default seating and expected mileage.</p>
        {editable && (
          <Button size="sm" onClick={() => setOpen(true)}>
            <Plus /> Add type
          </Button>
        )}
      </div>
      <DataTable
        data={items}
        getRowId={(t) => t.code}
        columns={[
          { id: "name", header: "Type", cell: (t) => <span className="font-medium">{t.name}</span> },
          { id: "code", header: "Code", hideOnMobile: true, cell: (t) => <code className="text-xs text-muted-foreground">{t.code}</code> },
          { id: "cat", header: "Category", cell: (t) => t.category },
          { id: "seats", header: "Seats", align: "right", cell: (t) => t.defaultSeats ?? "—" },
          { id: "kmpl", header: "Expected kmpl", align: "right", cell: (t) => t.defaultMileage },
        ]}
      />
      <FormModal
        open={open}
        onOpenChange={setOpen}
        title="New vehicle type"
        onSubmit={() => {
          const code = d.name.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "")
          if (!code || !(Number(d.mileage) > 0)) return toast.error("Enter name and mileage")
          if (items.some((x) => x.code === code)) return toast.error("Type exists")
          onChange([...items, { code, name: d.name.trim(), category: d.category as VehicleType["category"], defaultSeats: d.seats ? Number(d.seats) : null, defaultMileage: Number(d.mileage) }])
          setD({ name: "", category: "BUS", seats: "", mileage: "" })
          setOpen(false)
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" required className="sm:col-span-2">
            <Input value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} placeholder="45-seater sleeper" />
          </Field>
          <Field label="Category">
            <SimpleSelect value={d.category} onChange={(v) => setD({ ...d, category: v })} options={["BUS", "VAN", "CAR", "TRUCK", "PICKUP"].map((c) => ({ value: c, label: c }))} />
          </Field>
          <Field label="Seats">
            <Input type="number" value={d.seats} onChange={(e) => setD({ ...d, seats: e.target.value })} />
          </Field>
          <Field label="Expected kmpl" required>
            <Input type="number" step="0.1" value={d.mileage} onChange={(e) => setD({ ...d, mileage: e.target.value })} />
          </Field>
        </div>
      </FormModal>
    </div>
  )
}

/* ------------------------------------------------------------------ Roles */

const MATRIX: { resource: Resource; label: string; actions: ("view" | "create" | "edit" | "delete")[] }[] = [
  { resource: "finance", label: "Money KPIs (receivables, payables, profit)", actions: ["view"] },
  { resource: "customers", label: "Customers", actions: ["view", "create", "edit"] },
  { resource: "vehicles", label: "Vehicles", actions: ["view", "create", "edit"] },
  { resource: "trips", label: "Trips", actions: ["view", "create", "edit", "delete"] },
  { resource: "diesel", label: "Diesel", actions: ["view", "create"] },
  { resource: "adblue", label: "AdBlue", actions: ["view", "create", "edit", "delete"] },
  { resource: "invoices", label: "Invoices", actions: ["view", "create", "edit"] },
  { resource: "payments", label: "Payments", actions: ["view", "create", "delete"] },
  { resource: "reports", label: "Reports", actions: ["view"] },
  { resource: "settings", label: "Settings", actions: ["view", "edit"] },
]

function RolesPanel() {
  const [role, setRole] = useRole()
  const session = useSession() // a signed-in account's role comes from the database and can't be switched here
  return (
    <div className="space-y-4">
      {session && <p className="text-xs text-muted-foreground">Your role comes from your account. Only Dev can change roles, in Settings → User accounts.</p>}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {ROLES.map((r) => (
          <button
            key={r.value}
            type="button"
            disabled={!!session}
            onClick={() => {
              setRole(r.value)
              toast.success(`Now viewing as ${r.label}`)
            }}
            className={cn("rounded-xl border bg-card p-4 text-left transition-colors hover:bg-muted/50", role === r.value && "ring-2 ring-primary")}
          >
            <div className="flex items-center justify-between">
              <span className="font-medium">{r.label}</span>
              {role === r.value && <StatusBadge status="ACTIVE" label="Current" />}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">{r.description}</p>
          </button>
        ))}
      </div>
      <Card className="gap-0 py-0">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-xs text-muted-foreground">
              <tr>
                <th className="px-4 py-2 text-left font-medium">Permission</th>
                {ROLES.map((r) => (
                  <th key={r.value} className="px-4 py-2 text-center font-medium">
                    {r.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y">
              {MATRIX.flatMap((m) =>
                m.actions.map((a) => (
                  <tr key={`${m.resource}:${a}`}>
                    <td className="px-4 py-1.5">
                      {m.label} <span className="text-muted-foreground">· {a}</span>
                    </td>
                    {ROLES.map((r) => (
                      <td key={r.value} className="px-4 py-1.5 text-center">
                        {canRole(r.value, m.resource, a) ? <Check className="mx-auto size-4 text-success" /> : <span className="text-muted-foreground/40">—</span>}
                      </td>
                    ))}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>
      <p className="text-xs text-muted-foreground">Mock role switching — no authentication in the prototype. The same `resource:action` strings will be enforced by the API and database policies.</p>
    </div>
  )
}

/* ------------------------------------------------------------------ Data */

/** Downloads a full backup of the current data (all collections and settings). */
async function downloadBackup(prefix = "vishal-erp-backup") {
  const data = await fetchBackup()
  const blob = new Blob([JSON.stringify(data)], { type: "application/json" })
  const a = document.createElement("a")
  a.href = URL.createObjectURL(blob)
  a.download = `${prefix}-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.json`
  a.click()
}

/**
 * Complete database backup (Dev, owner 3 Dec 2026): every application table, every column, every row, as one JSON file
 * (`vishal-erp-system-backup`, the format of supabase/scripts/02-backup-business-data.sql). Built page by page from
 * GET /api/erp/backup — Dev only on the server — and downloaded only when every table's count, the manifest re-check and
 * the JSON check pass; otherwise it says why and saves nothing. Restore: scripts/restore-system-backup.ts (a local
 * database only). Not in it: Supabase Auth (tokens) and Storage file contents (listed only).
 * Export Complete Database (CSV) (owner, 4 Dec 2026): the BUSINESS data as the ERP presents it — one CSV per module list
 * (readable labels, names not ids, the screens' derived figures) in a ZIP (src/lib/backup/business-export.ts), read
 * through the ERP's own API. For reading and analysis; it is not the database's tables and doesn't restore.
 * Who sees which (owner, 4 Dec 2026): the JSON backup — Dev only (`system`); the CSV export — Dev and the Owner
 * (canExportBusinessCsv; the API's admin.businessData refuses every other role).
 */
function CompleteBackupButtons({ json, csv }: { json: boolean; csv: boolean }) {
  const [busy, setBusy] = useState<{ kind: "json" | "csv"; text: string } | null>(null)
  const save = (blob: Blob, name: string) => {
    const a = document.createElement("a")
    a.href = URL.createObjectURL(blob)
    a.download = name
    a.click()
    URL.revokeObjectURL(a.href)
  }
  const run = async (kind: "json" | "csv") => {
    setBusy({ kind, text: "Starting…" })
    try {
      const fetchPart = async (params: Record<string, string>) => {
        const res = await fetch(`/api/erp/backup?${new URLSearchParams(params)}`, { cache: "no-store" })
        const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null
        if (!res.ok || !body) throw new Error(body?.error?.message ?? `The backup request failed (${res.status}).`)
        return body
      }
      const progress = (done: number, total: number, table: string) => setBusy({ kind, text: table ? `${done + 1} / ${total} · ${table}` : "Checking…" })
      if (kind === "json") {
        const backup = await assembleSystemBackup(fetchPart, progress)
        save(new Blob([backup.text], { type: "application/json" }), backupFileName(backup.manifest.exported_at))
        toast.success(`Complete backup downloaded: ${backup.tables} tables, ${backup.rows.toLocaleString("en-IN")} rows.`)
      } else {
        setBusy({ kind, text: "Reading every module…" })
        const data = await fetchBusinessData()
        setBusy({ kind, text: "Packaging…" })
        const at = new Date()
        const csv = businessExportZip(buildBusinessTables(data, todayISO()), at)
        save(new Blob(csv.zip, { type: "application/zip" }), businessExportFileName(at))
        toast.success(`Business data exported: ${csv.tables.length} CSV files, ${csv.rows.toLocaleString("en-IN")} rows, organised by module in one ZIP.`)
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e), { duration: 15000 })
    } finally {
      setBusy(null)
    }
  }
  return (
    <div className="space-y-3">
      {json && (
      <div className="space-y-1">
        <Button size="sm" onClick={() => run("json")} disabled={busy !== null}>
          <Database /> {busy?.kind === "json" ? `Exporting… ${busy.text}` : "Complete database backup (JSON)"}
        </Button>
        <p className="text-xs text-muted-foreground">Every table, every row (accounts, audit trail and settings included), checked complete before it downloads. Not included: sign-in tokens and Storage file contents.</p>
      </div>
      )}
      {csv && (
      <div className="space-y-1">
        <Button variant="outline" size="sm" onClick={() => run("csv")} disabled={busy !== null}>
          <Download /> {busy?.kind === "csv" ? `Exporting… ${busy.text}` : "Export Complete Database (CSV)"}
        </Button>
        <p className="text-xs text-muted-foreground">Every module&apos;s records as the ERP shows them — vehicles, customers, diesel, fuel stations, AdBlue, tyres, expenses, invoices, payments and more — one CSV per list, in one ZIP, for Excel and analysis. Restore uses the JSON backup.</p>
      </div>
      )}
    </div>
  )
}

/**
 * Shared database (Supabase): business data is the same for every approved user. Nothing here can wipe, reset or
 * replace it — recovery uses the database's backups / point-in-time recovery (D-9). Dev may export a read-only copy
 * (system administration; also the rollback path). Go-live setup adds the three company tankers if missing.
 */
function SharedDataPanel() {
  const [role] = useRole()
  const setup = useSetupTankerMasters()
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card size="sm">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-sm font-semibold">
            <Database className="size-4" /> Shared database
          </CardTitle>
          <CardDescription>Business data is stored centrally. Every approved user sees the same records on every device; changes by others appear within about 20 seconds.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p className="text-xs text-muted-foreground">Reset, Clear all data and Restore from file aren&apos;t available on the shared database. Recovery uses the database&apos;s own backups.</p>
          {canExportBusinessCsv(role) && (
            <div className="space-y-3">
              <CompleteBackupButtons json={roleCan(role, "system")} csv />
              {roleCan(role, "system") && (
              <div className="space-y-1">
                <Button variant="outline" size="sm" onClick={() => downloadBackup("vishal-erp-shared-export")}>
                  <Download /> Export (read-only copy)
                </Button>
                <p className="text-xs text-muted-foreground">The app&apos;s own format: restores into one browser. Not a complete backup — no accounts, audit trail or customer access.</p>
              </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>
      {hasOwnerAuthority(role) && (
        <Card size="sm">
          <CardHeader>
            <CardTitle className="text-sm font-semibold">Go-live setup</CardTitle>
            <CardDescription>Adds the three company tankers — JIO (TN70AX9480), Office (KA53C0538), Mini (KA51AF1429) — with their vehicle records, if they are missing. Vehicle details the books don&apos;t record stay blank.</CardDescription>
          </CardHeader>
          <CardContent>
            <Button variant="outline" size="sm" disabled={setup.isPending} onClick={() => setup.mutate(undefined, { onSuccess: (n) => toast.success(n ? `${n} tanker record${n === 1 ? "" : "s"} added` : "The three tankers are already set up") })}>
              Set up tanker masters
            </Button>
          </CardContent>
        </Card>
      )}
      {/* Phase 2B: Dev imports the Expense data of a browser backup (dry run first). */}
      {role === "DEV" && <ExpenseImportPanel />}
    </div>
  )
}

function DataPanel() {
  const admin = useAdminAction()
  const restore = useRestoreBackup()
  const [role] = useRole()
  const mayRestore = role === "OWNER" || role === "DEV"
  const [usage, setUsage] = useState<number | null>(null)
  const [confirm, setConfirm] = useState<"reset" | "clear" | null>(null)
  // Clear all data → "Also delete this browser's Expense data" (owner, 2 Dec 2026; otherwise kept — C-7).
  const [clearExpenses, setClearExpenses] = useState(false)
  const [expenseCounts, setExpenseCounts] = useState<Record<string, number> | null>(null)
  const askClear = async () => {
    setClearExpenses(false)
    setExpenseCounts(null)
    setConfirm("clear")
    setExpenseCounts(await fetchLocalExpenseCounts().catch(() => null))
  }
  const [file, setFile] = useState<{ name: string; data: unknown } | null>(null)
  // Expense restore (owner, 2 Dec 2026): opt-in, after reviewing what it replaces.
  const [plan, setPlan] = useState<ExpenseRestorePlan | null>(null)
  const [withExpenses, setWithExpenses] = useState(false)
  const [removeLocalOnly, setRemoveLocalOnly] = useState(false)
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => setUsage(storageUsage()), [admin.isSuccess, restore.isSuccess])

  const pick = async (f: File | undefined) => {
    if (!f) return
    try {
      const data = JSON.parse(await f.text())
      setPlan(null)
      setWithExpenses(false)
      setRemoveLocalOnly(false)
      setFile({ name: f.name, data })
      setPlan(await fetchRestorePlan(data))
    } catch (e) {
      toast.error(e instanceof SyntaxError ? `${f.name} is not a backup file` : e instanceof Error ? e.message : String(e))
      setFile(null)
    }
  }
  const info = file ? (file.data as { label?: string; exportedAt?: string; collections?: Record<string, unknown[]> }) : null

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card size="sm">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-sm font-semibold">
            <Database className="size-4" /> Browser storage
          </CardTitle>
          <CardDescription>All prototype data lives in this browser&apos;s localStorage (keys prefixed vt:).</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="num text-2xl font-semibold">{usage === null ? "—" : `${(usage / 1024 / 1024).toFixed(2)} MB`}</div>
          <p className="text-xs text-muted-foreground">Browsers allow roughly 5–10 MB per site.</p>
          <Button variant="outline" size="sm" onClick={() => downloadBackup()}>
            <Download /> Export JSON backup
          </Button>
          {canExportBusinessCsv(role) && <CompleteBackupButtons json={false} csv />}
        </CardContent>
      </Card>
      {mayRestore && (
        <Card size="sm">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm font-semibold">
              <Upload className="size-4" /> Restore from file
            </CardTitle>
            <CardDescription>Replaces all data with a backup or prepared import file. A backup of the current data downloads first. Expense records are kept unless you choose to replace them too (after reviewing what changes).</CardDescription>
          </CardHeader>
          <CardContent>
            <Input type="file" accept="application/json,.json" onChange={(e) => pick(e.target.files?.[0])} />
          </CardContent>
        </Card>
      )}
      {/* Reset and clear replace every record: Owner and Dev only, here and in the API (assertWorkspaceAdmin). */}
      {mayRestore && (
        <>
          <Card size="sm">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                <RotateCcw className="size-4" /> Reset demo data
              </CardTitle>
              <CardDescription>Regenerates ~6 months of realistic data ending today. Your changes will be lost; Expense records are kept.</CardDescription>
            </CardHeader>
            <CardContent>
              <Button variant="outline" onClick={() => setConfirm("reset")}>
                Reset to demo data
              </Button>
            </CardContent>
          </Card>
          <Card size="sm">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                <Trash2 className="size-4" /> Start empty
              </CardTitle>
              <CardDescription>Deletes every customer, vehicle, driver, fuel station, entry and payment in this browser, leaving the clean workspace: company settings, the three tankers (JIO, Office, Mini) with zero stock, and the internal tanker source. Expense records are kept unless you tick “Also delete this browser&apos;s Expense data”.</CardDescription>
            </CardHeader>
            <CardContent>
              <Button variant="destructive" onClick={() => void askClear()}>
                Clear all data
              </Button>
            </CardContent>
          </Card>
        </>
      )}
      <FormModal
        open={confirm !== null}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={confirm === "reset" ? "Reset to demo data?" : "Clear all data?"}
        description="This replaces everything stored in this browser for the prototype."
        submitLabel={confirm === "reset" ? "Download backup and reset" : "Download backup and clear everything"}
        destructive={confirm === "clear"}
        pending={admin.isPending}
        onSubmit={async () => {
          // A backup of the current data always downloads first, as for Restore — the audit log can't bring records back.
          await downloadBackup(confirm === "reset" ? "vishal-erp-before-reset" : "vishal-erp-before-clear")
          await admin.mutateAsync({ action: confirm!, expenses: confirm === "clear" && clearExpenses })
          toast.success(confirm === "reset" ? "Demo data regenerated" : clearExpenses ? "Workspace cleared — Expense data deleted too" : "Workspace cleared — Expense data kept")
          setConfirm(null)
        }}
      >
        <p className="text-sm text-muted-foreground">A JSON backup of the current data downloads first. Keep it: it is the only way to bring these records back.</p>
        {confirm === "clear" && (
          <div className="mt-3 space-y-1 rounded-md border p-3 text-sm">
            <label className="flex items-start gap-2 font-medium">
              <input type="checkbox" className="mt-0.5" checked={clearExpenses} onChange={(e) => setClearExpenses(e.target.checked)} />
              Also delete this browser&apos;s Expense data
            </label>
            <p className="text-xs text-muted-foreground">
              {expenseCounts
                ? `${Object.values(expenseCounts).reduce((t, n) => t + n, 0).toLocaleString("en-IN")} records — ${Object.entries(expenseCounts).map(([k, n]) => `${n} ${k.replace(/_/g, " ")}`).join(" · ")}.`
                : "Counting…"}{" "}
              Every entry (Road Tax, Insurance, Fitness, Fines, Broker Charges) with its vehicles, brokers, Expense month locks, import batches and broker allocations. Unticked, Expense data is kept.
            </p>
          </div>
        )}
      </FormModal>
      <FormModal
        open={file !== null}
        onOpenChange={(o) => !o && setFile(null)}
        title="Replace all data from this file?"
        description="Everything stored in this browser for the app is replaced. The audit log is kept and records the restore."
        submitLabel="Download backup and restore"
        destructive
        pending={restore.isPending}
        submitDisabled={!plan || (withExpenses && (!!plan.missing.length || (plan.localOnly.length > 0 && !removeLocalOnly)))}
        onSubmit={async () => {
          await downloadBackup("vishal-erp-before-restore")
          await restore.mutateAsync({ data: file!.data, fileName: file!.name, ...(withExpenses ? { expenses: { confirmLocalOnly: plan!.localOnly.length } } : {}) })
          toast.success(`Restored from ${file!.name}${withExpenses ? " — Expense included" : ""}`)
          setFile(null)
        }}
      >
        {info && (
          <div className="space-y-1 text-sm">
            <p className="font-medium">{file!.name}</p>
            {info.label && <p>{info.label}</p>}
            {info.exportedAt && <p className="text-muted-foreground">Created {formatDate(info.exportedAt.slice(0, 10))}</p>}
            {info.collections && (
              <p className="text-muted-foreground">
                {Object.entries(info.collections)
                  .filter(([, v]) => Array.isArray(v) && v.length)
                  .map(([k, v]) => `${v.length.toLocaleString("en-IN")} ${k.replace(/_/g, " ")}`)
                  .join(" · ")}
              </p>
            )}
            {plan && <ExpenseRestoreSection plan={plan} on={withExpenses} onOn={setWithExpenses} confirmed={removeLocalOnly} onConfirmed={setRemoveLocalOnly} />}
          </div>
        )}
      </FormModal>
    </div>
  )
}

/** Restore → Expense (owner, 2 Dec 2026): what the file's Expense data would replace, and the explicit confirmations. */
function ExpenseRestoreSection({ plan, on, onOn, confirmed, onConfirmed }: { plan: ExpenseRestorePlan; on: boolean; onOn: (v: boolean) => void; confirmed: boolean; onConfirmed: (v: boolean) => void }) {
  if (!plan.present)
    return <p className="mt-2 rounded-md border bg-muted/40 px-3 py-2 text-xs">This file has no Expense data — this browser&apos;s Expense records will be kept as they are.</p>
  const f = plan.figures
  return (
    <div className="mt-3 space-y-2 rounded-md border p-3">
      <label className="flex items-start gap-2 text-sm font-medium">
        <input type="checkbox" className="mt-0.5" checked={on} onChange={(e) => onOn(e.target.checked)} />
        Also replace this browser&apos;s Expense data with the file&apos;s (all categories, brokers, month locks, import batches, broker allocations)
      </label>
      <table className="w-full text-xs">
        <thead className="text-muted-foreground">
          <tr>
            <th className="text-left font-medium">Collection</th>
            <th className="text-right font-medium">In file</th>
            <th className="text-right font-medium">In browser</th>
            <th className="text-right font-medium">Replaced</th>
            <th className="text-right font-medium">Local only</th>
          </tr>
        </thead>
        <tbody>
          {plan.perCollection.map((c) => (
            <tr key={c.collection}>
              <td>{c.collection.replace(/_/g, " ")}</td>
              <td className="num text-right">{c.inFile}</td>
              <td className="num text-right">{c.local}</td>
              <td className="num text-right">{c.replaced}</td>
              <td className={cn("num text-right", c.localOnly && "font-semibold text-destructive")}>{c.localOnly}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs text-muted-foreground">
        File: expense {formatINR(f.file.totalExpense)} · payments {formatINR(f.file.totalPayments)} · outstanding {formatINR(f.file.totalOutstanding)} · advances {formatINR(f.file.vendorAdvances)}. Browser now: expense{" "}
        {formatINR(f.local.totalExpense)} · payments {formatINR(f.local.totalPayments)}.
      </p>
      {plan.missing.length > 0 && (
        <div className="rounded-md border border-destructive/40 bg-destructive/5 p-2 text-xs">
          <p className="font-medium text-destructive">Can&apos;t restore Expense: {plan.missing.length} missing link{plan.missing.length === 1 ? "" : "s"} in the file</p>
          <ul className="mt-1 max-h-28 list-disc overflow-y-auto pl-4">
            {plan.missing.slice(0, 50).map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </div>
      )}
      {plan.warnings.length > 0 && (
        <details className="text-xs text-muted-foreground">
          <summary>{plan.warnings.length} broker name{plan.warnings.length === 1 ? "" : "s"} without a broker-list record (restored as they are)</summary>
          <ul className="mt-1 max-h-28 list-disc overflow-y-auto pl-4">
            {plan.warnings.slice(0, 50).map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </details>
      )}
      {on && plan.localOnly.length > 0 && (
        <div className="rounded-md border border-amber-500/50 bg-amber-50 p-2 text-xs dark:bg-amber-950/30">
          <p className="font-medium">{plan.localOnly.length} Expense record{plan.localOnly.length === 1 ? " is" : "s are"} only in this browser and will be removed:</p>
          <ul className="mt-1 max-h-32 list-disc overflow-y-auto pl-4">
            {plan.localOnly.slice(0, 100).map((r) => (
              <li key={`${r.collection}:${r.id}`}>
                {r.collection.replace(/_/g, " ")} · {r.label} <span className="font-mono text-muted-foreground">{r.id}</span>
              </li>
            ))}
          </ul>
          <label className="mt-2 flex items-start gap-2 font-medium">
            <input type="checkbox" className="mt-0.5" checked={confirmed} onChange={(e) => onConfirmed(e.target.checked)} />
            Remove these {plan.localOnly.length} record{plan.localOnly.length === 1 ? "" : "s"} (they stay in the backup that downloads first)
          </label>
        </div>
      )}
    </div>
  )
}
