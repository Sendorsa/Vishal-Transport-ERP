import type { ExpenseSection, LegacyRole, Role } from "./types"

/**
 * `resource:action` permission map. The backend will enforce the same strings
 * (RLS + API guards); the UI only hides what a role cannot do.
 */
export const RESOURCES = [
  "dashboard",
  "finance", // money KPIs: receivables, payables, profit
  "customers",
  "vehicles",
  "trips",
  "diesel",
  "adblue", // AdBlue inventory and vehicle AdBlue entries (owner, 11 Nov 2026: its own resource, out of "diesel")
  "tyres", // Tyre Data → Tyre: tyre / repair invoices and their masters (owner, 17 Nov 2026)
  "maintenance", // Vehicle Service → Maintenance: maintenance bills, their lists and bill attachments (owner, 2 Dec 2026) — Dev, Owner, Employee, EMP 1; delete Owner / Dev (owner, 4 Dec 2026)
  "expenses", // Expense: Road Tax, Insurance, Fitness, Fines, Broker Charges (owner, 25 Nov 2026) — Dev, the Owner and EMP 1 only (UNRELEASED_ROLES)
  "invoices",
  "payments",
  "emi", // Finance → EMI and EMI Notifications (owner, 5 Dec 2026) — Dev only (UNRELEASED_ROLES, owner 5 Dec 2026); browser data only (BROWSER_ONLY)
  "reports",
  "settings",
  "audit", // central Audit Log — view only; Owner, Dev and Employee
  "accounts", // ERP user accounts (add, role, deactivate, recovery) — Dev only
  "system", // system configuration: permission definitions, data backend, read-only data export — Dev only
] as const
export type Resource = (typeof RESOURCES)[number]

/**
 * Resources only Dev may use (owner's decision, 3 Nov 2026): account and system administration. `can()` refuses them
 * to every other role whatever the map says, so no wildcard or shared list can ever grant them to the Owner.
 */
export const DEV_ONLY: readonly Resource[] = ["accounts", "system"]

/**
 * Business modules still in development, Dev only until the owner releases them (temporary — not administration, so
 * not DEV_ONLY). `can()` refuses them to every role not in UNRELEASED_ROLES; the Owner's map already lists them
 * (BUSINESS_ACCESS), so releasing one = removing it here (and, on the shared database, its role_permissions rows).
 * Expense: owner, 25 Nov 2026. Maintenance was released on 4 Dec 2026 (owner): Dev, the Owner, the Employee and EMP 1
 * view / add / edit through BUSINESS_ACCESS / EMPLOYEE_ACCESS, delete stays Owner / Dev (canDelete), the AdBlue
 * profiles have none — migration 20261202000100 adds the matching `maintenance:*` rows.
 */
export const UNRELEASED: readonly Resource[] = ["expenses", "emi"]
/**
 * The roles an unreleased module is released to (then within their map). Expense: Dev; the Owner — every section, view /
 * add / edit / delete (owner, 28 Nov 2026; BUSINESS_ACCESS already lists expenses:*); EMP 1 — view and edit of Road Tax,
 * Fitness, Fines and Broker Charges only (owner, 28 Nov 2026; HIDDEN_EXPENSE_SECTIONS). Never the Employee or the AdBlue
 * profiles. Imports and import rollbacks stay Dev's (checked by name in the API).
 */
// EMI (owner, 5 Dec 2026): Dev only — never the Owner, the Employee, EMP 1 or the AdBlue profiles.
const UNRELEASED_ROLES: Partial<Record<Resource, readonly Role[]>> = { expenses: ["DEV", "OWNER", "EMP1"], emi: ["DEV"] }

/**
 * Modules whose data lives only in the browser for now (EMI, owner 5 Dec 2026: build and test on localhost first). The
 * shared database has no table and no `role_permissions` rows for them (check:supabase-diesel compares every other
 * resource with the database); the server's method list refuses their API and the API refuses them on the server.
 */
export const BROWSER_ONLY: readonly Resource[] = ["emi"]

/** Every business module, every action — the Owner's list. Excludes the Dev-only resources. */
const BUSINESS_ACCESS: Permission[] = RESOURCES.filter((r) => !DEV_ONLY.includes(r)).map((r) => `${r}:*` as const)

export type Action = "view" | "create" | "edit" | "delete" | "finance"
export type Permission = `${Resource}:${Action}` | `${Resource}:*` | "*"

export const ROLES: { value: Role; label: string; description: string }[] = [
  { value: "OWNER", label: "Owner", description: "Every business module and Owner-level control (month locks, restore, deletion review); no account or system administration" },
  { value: "DEV", label: "Dev", description: "Everything the Owner can do, plus exclusive account and system administration" },
  { value: "EMPLOYEE", label: "Employee", description: "Everything the Owner can do except Settings, locking months and deleting records" },
  { value: "EMP1", label: "EMP 1", description: "Everything the Employee can do, plus Expense → Road Tax, Fitness, Fines and Broker Charges: view, add and edit (no Insurance, no deleting, no new brokers, no month locks)" },
  { value: "TATA_ADBLUE", label: "Tata Adblue", description: "AdBlue entries (add / edit) for the customers Dev assigns, bulk purchases into the shared stock; Diesel read-only for those customers" },
  { value: "ADBLUE", label: "Adblue", description: "AdBlue entries (add / edit) for every customer, bulk purchases into the shared stock; Diesel read-only for every customer" },
]

/**
 * Dev holds "*" and is the only role that may (owner, 3 Nov 2026: Dev inherits every Owner business permission and
 * alone administers accounts and the system). A new business module reaches the Owner through BUSINESS_ACCESS.
 */
// Owner's instruction, 5 Nov 2026: the Owner's access and Owner-level controls, except Settings.
const EMPLOYEE_ACCESS: Permission[] = BUSINESS_ACCESS.filter((p) => p !== "settings:*")
const MAP: Record<Role, Permission[]> = {
  DEV: ["*"],
  OWNER: BUSINESS_ACCESS,
  EMPLOYEE: EMPLOYEE_ACCESS,
  // EMP 1 (owner, 28 Nov 2026): exactly the Employee, plus Expense view, add and edit (add: owner, 28 Nov 2026) — never
  // delete (and, by HIDDEN_EXPENSE_SECTIONS, never Insurance; canAddBrokers: no new broker). The Employee's list is unchanged.
  EMP1: [...EMPLOYEE_ACCESS.filter((p) => p !== "expenses:*"), "expenses:view", "expenses:create", "expenses:edit"],
  // Owner's instruction, 11 Nov 2026: AdBlue (entries create / edit / delete, bulk purchases) and Diesel read-only.
  // Tata Adblue is further limited to the customers Dev assigns (customerScope in src/lib/identity.ts, RLS).
  // Maintenance (owner, 6 Dec 2026): view, add and edit bills (and add bill files) — never delete (canDelete); adds
  // suppliers / items (owner, 8 Dec 2026: canAddMaintenanceListEntries) but never renames, archives or restores one
  // (canManageMaintenanceLists). Tata Adblue: no Maintenance (owner, 7 Dec 2026).
  TATA_ADBLUE: ["diesel:view", "adblue:*"], // never Maintenance (owner, 7 Dec 2026)
  ADBLUE: ["diesel:view", "adblue:*", "maintenance:view", "maintenance:create", "maintenance:edit"],
}

/**
 * Deleting any record: the Owner and Dev only (owner, 16 Nov 2026) — every role's `delete` goes through here (API
 * assertCan, the UI's useCan) and the database's private.can refuses it the same way. Archive / restore, edits and
 * Restore / Push Back of a deletion are not deletes.
 */
export const canDelete = (role: Role) => role === "OWNER" || role === "DEV"

export function can(role: Role, resource: Resource, action: Action = "view") {
  if (DEV_ONLY.includes(resource) && role !== "DEV") return false
  if (UNRELEASED.includes(resource) && !(UNRELEASED_ROLES[resource] ?? ["DEV"]).includes(role)) return false
  if (action === "delete" && !canDelete(role)) return false
  const perms = MAP[role]
  return perms.includes("*") || perms.includes(`${resource}:*`) || perms.includes(`${resource}:${action}`)
}

/**
 * Owner-level business controls — deletion review and its badge, Restore / Push Back, opening balances and opening
 * stock: the Owner, Dev and (owner, 5 Nov 2026) the Employee, tested by name (never through can()). Settings → Data
 * (backup, restore, reset, clear) also needs `settings`. Month lock / unlock is not one of them: see canSetMonthLock.
 */
export const hasOwnerAuthority = (role: Role) => role === "OWNER" || role === "DEV" || role === "EMPLOYEE" || role === "EMP1" // EMP 1 = the Employee

/** Locking or unlocking a month: the Owner and Dev only — never the Employee (owner, 11 Nov 2026). */
export const canSetMonthLock = (role: Role) => role === "OWNER" || role === "DEV"

/** Changing data in a locked month (Monthly Sheet Lock): the Owner and Dev only — never the Employee (owner, 5 Nov 2026). */
export const canBypassMonthLock = (role: Role) => role === "OWNER" || role === "DEV"

/**
 * Expense sections a role never sees or changes, even with `expenses` (owner, 28 Nov 2026: EMP 1 — Insurance). Checked in
 * every Expense API method, the sidebar and the page gate; the database: private.expense_section_ok / expense_event_ok.
 */
const HIDDEN_EXPENSE_SECTIONS: Partial<Record<Role, readonly ExpenseSection[]>> = { EMP1: ["INSURANCE"] }
/** May this role work with this Expense section at all (then within its `expenses` actions)? */
export const expenseSectionAllowed = (role: Role, section: ExpenseSection) => can(role, "expenses") && !(HIDDEN_EXPENSE_SECTIONS[role] ?? []).includes(section)

/**
 * Operations → Customers pages (owner, 1 Dec 2026): Dev, the Owner and EMP 1 — the sidebar, the route gate and the pages.
 * Not the Employee: it keeps its `customers` permission (owner, 5 Nov 2026), which other modules use — the Diesel
 * customer cards and Add Customer, trips, invoices — but the Customers pages themselves are closed to it. A page rule
 * only: no permission and no API method changes (create / edit as before; customers are never deleted).
 */
export const CUSTOMERS_PAGE_ROLES: readonly Role[] = ["DEV", "OWNER", "EMP1"]
export const customersPageAllowed = (role: Role | null | undefined) => !!role && CUSTOMERS_PAGE_ROLES.includes(role) && can(role, "customers")
/**
 * Adding a broker to the Broker Charges list (configuration shared by every entry): Dev and the Owner — never EMP 1,
 * although it adds entries (owner, 28 Nov 2026). The database: "Add brokers" also needs is_owner() / is_dev().
 */
export const canAddBrokers = (role: Role) => can(role, "expenses", "create") && (role === "DEV" || role === "OWNER")
/** True when the role sees only some Expense sections (its Expense audit events are filtered by section too). */
export const hasHiddenExpenseSections = (role: Role) => (HIDDEN_EXPENSE_SECTIONS[role] ?? []).length > 0
/**
 * Locking an Expense section-month (no unlock exists): the month-lock authority (Owner / Dev) with `expenses` edit — Dev
 * and the Owner (owner, 28 Nov 2026); never EMP 1, although it adds and edits. The database: "Lock Expense months" + can_set_month_lock.
 */
export const canLockExpenseMonths = (role: Role) => canSetMonthLock(role) && can(role, "expenses", "edit")

/**
 * Settings → Data → Export Complete Database (CSV), the business data export (owner, 4 Dec 2026): Dev and the Owner — by
 * name, never through a shared check. Not the JSON backup / restore or any other system administration (DEV_ONLY).
 * Checked in the UI and in the API (api.admin.businessData), which every export goes through.
 */
export const canExportBusinessCsv = (role: Role) => role === "DEV" || role === "OWNER"

/** The AdBlue profiles (owner, 11 Nov 2026): only AdBlue and Diesel, never another module (src/lib/server/erp/profiles.ts). */
export const isAdBlueProfile = (role: Role) => role === "TATA_ADBLUE" || role === "ADBLUE"

/**
 * Editing or deleting a bulk AdBlue purchase re-costs every customer's draws: the Owner, Dev and Employee only (by name,
 * with the `adblue` permission). The AdBlue profiles add purchases but never change them (owner, 11 Nov 2026).
 */
export const canChangeAdBluePurchases = (role: Role, action: "edit" | "delete") => can(role, "adblue", action) && hasOwnerAuthority(role)
/**
 * AdBlue supplier payments (owner, 18 Nov 2026): money owed to and paid to AdBlue vendors — the Owner, Dev and Employee
 * (view / record / edit), never the AdBlue profiles (they hold adblue:* for stock only); delete: the Owner / Dev (can()).
 * The database: private.can('adblue', …) and private.is_owner_or_dev().
 */
export const canManageAdBluePayments = (role: Role, action: "view" | "create" | "edit" | "delete") => can(role, "adblue", action) && hasOwnerAuthority(role)

/** Removed roles (31 Oct 2026), named only where history shows them: audit events and the audit log's role filter. */
export const LEGACY_ROLES: { value: LegacyRole; label: string }[] = [
  { value: "ACCOUNTANT", label: "Accountant (former role)" },
  { value: "OPS_MANAGER", label: "Operations Manager (former role)" },
]

export function roleLabel(role: Role | LegacyRole) {
  return [...ROLES, ...LEGACY_ROLES].find((r) => r.value === role)?.label ?? role
}

/**
 * Adding a Maintenance supplier / item (the Lists, or "Add new" in the bill form): every role that adds bills — Adblue
 * included (owner, 8 Dec 2026); Tata Adblue has no Maintenance. The database: "Add maintenance list entries"
 * (private.can maintenance:create); migration 20261208000000 narrows the AdBlue restriction to Tata Adblue.
 */
export const canAddMaintenanceListEntries = (role: Role) => can(role, "maintenance", "create")

/**
 * Renaming, archiving or restoring a Maintenance supplier / item: every role that edits bills — but not the AdBlue
 * profiles (owner, 6 Dec 2026; they may add entries since 8 Dec 2026, never change one). The database: the restrictive
 * "Maintenance lists: not the AdBlue profiles (change)" rule (migration 20261206000000).
 */
export const canManageMaintenanceLists = (role: Role) => (can(role, "maintenance", "create") || can(role, "maintenance", "edit")) && !isAdBlueProfile(role)
