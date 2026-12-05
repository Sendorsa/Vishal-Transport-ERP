"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { BrandLogo } from "@/components/shared/brand-logo"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar"
import { useRole } from "@/lib/app-state"
import { useUnreviewedDeletions } from "@/lib/api/hooks"
import { NAV_GROUPS, isActive, navFor } from "./nav"
import { landingFor } from "@/lib/auth/gate"
import { hasOwnerAuthority } from "@/lib/permissions"
import { isSharedBackend } from "@/lib/api/client"
import { useDocumentAlertCount } from "@/features/vehicles/document-alerts"
import { alertBadgeLabel, useMileageAlertBadge } from "@/features/diesel/mileage-alerts"
import { useEmiUnread } from "@/features/emi/emi-notifications"

const GROUPS = NAV_GROUPS

export function AppSidebar() {
  const pathname = usePathname()
  const [role] = useRole()
  const { setOpenMobile } = useSidebar()
  const items = navFor(role) // permission + sidebar visibility (AdBlue profiles: AdBlue, then Diesel)
  // Owner only: deletion events not yet reviewed, shown on the Audit Log item (hidden at 0).
  const unreviewed = useUnreviewedDeletions(hasOwnerAuthority(role)).data ?? 0
  const badgeFor = (href: string) => (href === "/audit" && unreviewed > 0 ? unreviewed : null)

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild tooltip="Vishal Transport">
              <Link href={landingFor(role)} onClick={() => setOpenMobile(false)}>
                <BrandLogo className="size-8" />
                <div className="grid flex-1 text-left leading-tight">
                  <span className="truncate text-sm font-semibold">Vishal Transport</span>
                </div>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        {GROUPS.map((group) => {
          const groupItems = items.filter((i) => i.group === group)
          if (!groupItems.length) return null
          return (
            <SidebarGroup key={group}>
              <SidebarGroupLabel>{group}</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {groupItems.map((item) => (
                    <SidebarMenuItem key={item.href}>
                      <SidebarMenuButton asChild isActive={isActive(pathname, item.href)} tooltip={badgeFor(item.href) ? `${item.title} · ${badgeFor(item.href)} deletion${badgeFor(item.href) === 1 ? "" : "s"} to review` : item.title}>
                        <Link href={item.href} onClick={() => setOpenMobile(false)}>
                          <item.icon />
                          <span>{item.title}</span>
                        </Link>
                      </SidebarMenuButton>
                      {badgeFor(item.href) && (
                        <SidebarMenuBadge className="bg-red-600 text-white peer-hover/menu-button:text-white peer-data-active/menu-button:text-white" aria-label={`${badgeFor(item.href)} deletions to review`}>
                          {badgeFor(item.href)}
                        </SidebarMenuBadge>
                      )}
                      {item.href === "/vehicles" && <VehicleDuesBadge />}
                      {item.href === "/diesel" && <DieselMileageBadge />}
                      {item.href === "/emi-notifications" && <EmiUnreadBadge />}
                    </SidebarMenuItem>
                  ))}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          )
        })}
      </SidebarContent>
      <SidebarFooter>
        <p className="px-2 pb-1 text-[11px] leading-snug text-muted-foreground group-data-[collapsible=icon]:hidden">
          {isSharedBackend ? "Shared database · synced across devices" : "Prototype · data stored in this browser"}
        </p>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  )
}

/**
 * Diesel item (owner, 4 / 5 Dec 2026): the unread mileage alerts of every customer and vehicle as a red count; none unread
 * but a read one still unresolved, a red dot; otherwise nothing. Loaded only for the roles that add or edit Diesel; the
 * list, "Mark as read" and "Marked as Read" are on the Diesel page's indicator.
 */
function DieselMileageBadge() {
  const b = useMileageAlertBadge()
  if (!b.show) return null
  if (b.show === "DOT")
    return (
      <SidebarMenuBadge aria-label={alertBadgeLabel(b)} title={alertBadgeLabel(b)}>
        <span className="size-2.5 rounded-full bg-red-600" />
      </SidebarMenuBadge>
    )
  return (
    <SidebarMenuBadge className="bg-red-600 text-white peer-hover/menu-button:text-white peer-data-active/menu-button:text-white" aria-label={alertBadgeLabel(b)}>
      {b.unread}
    </SidebarMenuBadge>
  )
}

/** EMI Notifications item (owner, 5 Dec 2026): the unread EMI notifications (hidden at 0; loaded only for Dev). */
function EmiUnreadBadge() {
  const unread = useEmiUnread()
  if (!unread) return null
  return (
    <SidebarMenuBadge className="bg-red-600 text-white peer-hover/menu-button:text-white peer-data-active/menu-button:text-white" aria-label={`${unread} unread EMI notification${unread === 1 ? "" : "s"}`}>
      {unread}
    </SidebarMenuBadge>
  )
}

/**
 * Vehicles item: the Dues tab's count of active document alerts (hidden at 0). Rendered only where the role sees
 * Vehicles (`navFor`), so no other role loads vehicles for it. On phones the item sits in the "More" drawer — this sidebar.
 */
function VehicleDuesBadge() {
  const count = useDocumentAlertCount()
  if (!count) return null
  return (
    <SidebarMenuBadge className="bg-red-600 text-white peer-hover/menu-button:text-white peer-data-active/menu-button:text-white" aria-label={`${count} document due${count === 1 ? "" : "s"}`}>
      {count}
    </SidebarMenuBadge>
  )
}
