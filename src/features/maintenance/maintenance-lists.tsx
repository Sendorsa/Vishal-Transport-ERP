"use client"

import { useState } from "react"
import { Archive, Pencil, Plus, RotateCcw } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { SearchBar } from "@/components/shared/filter-bar"
import { StatusBadge } from "@/components/shared/status-badge"
import { masterKey } from "@/domain/tyre"
import type { MaintenanceMaster, MaintenanceMasterKind } from "@/domain/maintenance"
import { useArchiveMaintenanceMaster, useSaveMaintenanceMaster } from "@/lib/api/hooks"
import { useCan, useRole } from "@/lib/app-state"
import { canAddMaintenanceListEntries, canManageMaintenanceLists } from "@/lib/permissions"
import { useMaintenanceData } from "./maintenance-data"

const LABEL: Record<MaintenanceMasterKind, { one: string; many: string }> = {
  SUPPLIER: { one: "Supplier / workshop", many: "Suppliers / Workshops" },
  ITEM: { one: "Maintenance item", many: "Maintenance Items" },
}

/**
 * Maintenance → Lists (the Tyre Lists dialog's pattern): Suppliers / Workshops and Maintenance Items — add, search,
 * rename, archive / restore, show archived. Names are unique (spaces and capitals ignored). A rename or archive never
 * changes a bill: each bill keeps the name it was saved with. Add: `create` (Adblue too, owner 8 Dec 2026); rename,
 * archive, restore: `edit` (Dev, Owner, Employee, EMP 1). Entries are never deleted (bills point at them).
 */
export function MaintenanceListsDialog({ onClose }: { onClose: () => void }) {
  const d = useMaintenanceData()
  const save = useSaveMaintenanceMaster()
  const archive = useArchiveMaintenanceMaster()
  const can = useCan()
  const [role] = useRole()
  // Adblue adds entries (owner, 8 Dec 2026) but never renames, archives or restores one (the API and RLS refuse it).
  const mayAdd = canAddMaintenanceListEntries(role)
  const mayEdit = canManageMaintenanceLists(role) && can("maintenance", "edit") // rename, archive, restore
  const [kind, setKind] = useState<MaintenanceMasterKind>("SUPPLIER")
  const [adding, setAdding] = useState("")
  const [search, setSearch] = useState("")
  const [showArchived, setShowArchived] = useState(false)
  const [renaming, setRenaming] = useState<{ m: MaintenanceMaster; name: string } | null>(null)
  const label = LABEL[kind]
  const q = masterKey(search)
  const list = d.masters
    .filter((m) => m.kind === kind && (showArchived || m.status === "ACTIVE") && (!q || masterKey(m.name).includes(q)))
    .sort((a, b) => a.name.localeCompare(b.name))
  const archivedCount = d.masters.filter((m) => m.kind === kind && m.status === "ARCHIVED").length
  const duplicate = adding.trim() ? d.masters.find((m) => m.kind === kind && masterKey(m.name) === masterKey(adding)) : undefined
  const renameDuplicate = renaming && renaming.name.trim() ? d.masters.find((m) => m.id !== renaming.m.id && m.kind === kind && masterKey(m.name) === masterKey(renaming.name)) : undefined
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn()
      toast.success(ok)
      return true
    } catch {
      return false // the hook shows the error
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Maintenance lists</DialogTitle>
          <DialogDescription>
            Suppliers / workshops and maintenance items used on invoices. Names are unique (spaces and capitals ignored); entries are archived, never deleted. Renaming never changes an existing invoice — it keeps the name it was saved with.
          </DialogDescription>
        </DialogHeader>
        <Tabs
          value={kind}
          onValueChange={(v) => {
            setKind(v as MaintenanceMasterKind)
            setAdding("")
            setSearch("")
            setRenaming(null)
          }}
        >
          <TabsList className="w-full">
            {(["SUPPLIER", "ITEM"] as const).map((k) => (
              <TabsTrigger key={k} value={k}>
                {LABEL[k].many}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        {mayAdd && (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (!adding.trim() || duplicate) return
            void run(() => save.mutateAsync({ kind, name: adding }), `${label.one} added`).then((ok) => ok && setAdding(""))
          }}
        >
          <Input value={adding} onChange={(e) => setAdding(e.target.value)} placeholder={`New ${label.one.toLowerCase()}…`} aria-label={`New ${label.one.toLowerCase()}`} />
          <Button type="submit" disabled={!adding.trim() || !!duplicate}>
            <Plus /> Add
          </Button>
        </form>
        )}
        {mayAdd && duplicate && (
          <p className="-mt-2 text-xs text-destructive">
            {duplicate.name} already exists{duplicate.status === "ARCHIVED" ? " (archived) — restore it instead" : ""}.
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <SearchBar value={search} onChange={setSearch} placeholder={`Search ${label.many.toLowerCase()}…`} className="min-w-0 flex-1" />
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <Switch checked={showArchived} onCheckedChange={setShowArchived} /> Show archived{archivedCount ? ` (${archivedCount})` : ""}
          </label>
        </div>
        <ul className="divide-y rounded-lg border">
          {list.length === 0 && <li className="p-4 text-center text-sm text-muted-foreground">{q ? "Nothing matches the search." : `No ${label.many.toLowerCase()} yet — add one above, or from the invoice form.`}</li>}
          {list.map((m) => {
            const uses = d.usage(m)
            return (
              <li key={m.id} className="flex items-center gap-2 px-3 py-2 text-sm">
                {renaming?.m.id === m.id ? (
                  <form
                    className="flex flex-1 flex-wrap gap-2"
                    onSubmit={(e) => {
                      e.preventDefault()
                      if (!renaming.name.trim() || renameDuplicate) return
                      void run(() => save.mutateAsync({ id: m.id, kind, name: renaming.name, version: m.updatedAt }), "Renamed — existing bills keep their name").then((ok) => ok && setRenaming(null))
                    }}
                  >
                    <Input autoFocus value={renaming.name} onChange={(e) => setRenaming({ m, name: e.target.value })} className="h-8 min-w-40 flex-1" aria-label="New name" />
                    <Button type="submit" size="sm" disabled={!renaming.name.trim() || !!renameDuplicate}>
                      Save
                    </Button>
                    <Button type="button" size="sm" variant="ghost" onClick={() => setRenaming(null)}>
                      Cancel
                    </Button>
                    {renameDuplicate && <p className="w-full text-xs text-destructive">{renameDuplicate.name} is already in the list.</p>}
                  </form>
                ) : (
                  <>
                    <span className="min-w-0 flex-1 truncate font-medium">{m.name}</span>
                    {m.status === "ARCHIVED" && <StatusBadge status="ARCHIVED" />}
                    <span className="text-xs whitespace-nowrap text-muted-foreground">{uses ? `${uses} invoice${uses === 1 ? "" : "s"}` : "unused"}</span>
                    {mayEdit && (
                      <>
                    <Button variant="ghost" size="icon-sm" aria-label={`Rename ${m.name}`} onClick={() => setRenaming({ m, name: m.name })}>
                      <Pencil />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={m.status === "ARCHIVED" ? `Restore ${m.name}` : `Archive ${m.name}`}
                      title={m.status === "ARCHIVED" ? "Restore" : "Archive — not offered for new invoices; existing invoices keep it"}
                      onClick={() => void run(() => archive.mutateAsync({ id: m.id, restore: m.status === "ARCHIVED", version: m.updatedAt }), `${m.name} ${m.status === "ARCHIVED" ? "restored" : "archived"}`)}
                    >
                      {m.status === "ARCHIVED" ? <RotateCcw /> : <Archive />}
                    </Button>
                      </>
                    )}
                  </>
                )}
              </li>
            )
          })}
        </ul>
      </DialogContent>
    </Dialog>
  )
}
