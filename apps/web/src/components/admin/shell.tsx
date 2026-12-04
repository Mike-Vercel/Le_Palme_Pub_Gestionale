"use client";

import { can, type Permission } from "@lepalme/domain";
import type { Role } from "@lepalme/types";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bike,
  ChartColumn,
  ChefHat,
  Clock,
  ExternalLink,
  Headset,
  LayoutDashboard,
  Layers,
  LogOut,
  MapPinned,
  Menu,
  Printer,
  ReceiptText,
  ScrollText,
  Settings,
  Sparkles,
  TicketPercent,
  Users,
  UtensilsCrossed,
  UserCog,
  X,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { Logo, Mascot } from "@/components/brand/logo";
import { Avatar } from "@/components/ui/misc";
import { GlobalOrderAlert } from "./order-alert";
import { PrinterCheck } from "./printer-check";
import { api } from "@/lib/api";
import { signOut } from "@/lib/auth-client";
import { cn } from "@/lib/cn";
import { enablePush, pushState } from "@/lib/push";
import { isActionable } from "@/lib/admin/orders";
import { useRealtime } from "@/lib/realtime";

export interface AdminViewer {
  userId: string;
  name: string;
  email: string;
  role: Role;
}

interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  permission: Permission;
  badge?: "kitchen" | "support" | "printing";
}

const NAV: { title: string; items: NavItem[] }[] = [
  {
    title: "Servizio",
    items: [
      { href: "/admin", label: "Dashboard", icon: LayoutDashboard, permission: "orders:read" },
      {
        href: "/admin/cucina",
        label: "Cucina",
        icon: ChefHat,
        permission: "orders:manage",
        badge: "kitchen",
      },
      { href: "/admin/ordini", label: "Ordini", icon: ReceiptText, permission: "orders:read" },
      { href: "/admin/rider", label: "Rider", icon: Bike, permission: "riders:assign" },
      {
        href: "/admin/assistenza",
        label: "Assistenza",
        icon: Headset,
        permission: "support:manage",
        badge: "support",
      },
    ],
  },
  {
    title: "Menu e locale",
    items: [
      { href: "/admin/menu", label: "Menu", icon: UtensilsCrossed, permission: "catalog:availability" },
      { href: "/admin/combo", label: "Combo", icon: Layers, permission: "catalog:availability" },
      { href: "/admin/orari", label: "Orari e chiusure", icon: Clock, permission: "hours:edit" },
      { href: "/admin/zone", label: "Zone di consegna", icon: MapPinned, permission: "zones:edit" },
      { href: "/admin/impostazioni", label: "Impostazioni", icon: Settings, permission: "settings:edit" },
      {
        href: "/admin/stampanti",
        label: "Stampanti",
        icon: Printer,
        permission: "printing:manage",
        badge: "printing",
      },
    ],
  },
  {
    title: "Clienti e crescita",
    items: [
      { href: "/admin/statistiche", label: "Statistiche", icon: ChartColumn, permission: "analytics:read" },
      { href: "/admin/clienti", label: "Clienti", icon: Users, permission: "customers:read" },
      { href: "/admin/coupon", label: "Coupon e offerte", icon: TicketPercent, permission: "coupons:manage" },
      { href: "/admin/club", label: "Le Palme Club", icon: Sparkles, permission: "loyalty:manage" },
    ],
  },
  {
    title: "Sistema",
    items: [
      { href: "/admin/team", label: "Team", icon: UserCog, permission: "staff:manage" },
      { href: "/admin/registro", label: "Registro attività", icon: ScrollText, permission: "audit:read" },
    ],
  },
];

function useBadges(role: Role) {
  const qc = useQueryClient();
  // Ticking clock: a scheduled order counts once its acceptance window opens.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  const kitchen = useQuery({
    queryKey: ["admin", "kitchen"],
    queryFn: ({ signal }) => api.admin.kitchen(signal),
    enabled: can(role, "orders:read"),
    refetchInterval: 30_000,
  });
  const support = useQuery({
    queryKey: ["admin", "support", "open-count"],
    queryFn: () => api.admin.support.list("open"),
    enabled: can(role, "support:manage"),
    refetchInterval: 120_000,
    select: (d) => d.openCount,
  });
  useRealtime(can(role, "orders:read") ? ["kitchen"] : [], (event) => {
    if (event.type.startsWith("order.") || event.type === "delivery.assigned")
      void qc.invalidateQueries({ queryKey: ["admin", "kitchen"] });
    if (event.type === "support.created") void qc.invalidateQueries({ queryKey: ["admin", "support"] });
  });
  return {
    kitchen: kitchen.data?.orders.filter((o) => isActionable(o, now)).length ?? 0,
    support: support.data ?? 0,
    printing: kitchen.data?.printAlerts?.filter((a) => a.tone === "danger").length ?? 0,
  };
}

function NavList({
  role,
  onNavigate,
  rail = false,
}: {
  role: Role;
  onNavigate?: () => void;
  rail?: boolean;
}) {
  const pathname = usePathname();
  const badges = useBadges(role);
  return (
    <nav aria-label="Gestionale" className={rail ? "space-y-3" : "space-y-6"}>
      {NAV.map((group) => {
        const items = group.items.filter((i) => can(role, i.permission));
        if (!items.length) return null;
        return (
          <div key={group.title}>
            <p
              aria-hidden={rail || undefined}
              className={cn(
                "max-h-8 overflow-hidden px-3 pb-2 text-micro font-semibold tracking-[0.14em] whitespace-nowrap text-white/40 uppercase transition-[opacity,max-height,padding] duration-300 motion-reduce:transition-none",
                // Collapsed in the rail: fewer icons below the fold.
                rail && "max-h-0 pb-0 opacity-0",
              )}
            >
              {group.title}
            </p>
            <ul className="space-y-0.5">
              {items.map(({ href, label, icon: Icon, badge }) => {
                const active = href === "/admin" ? pathname === href : pathname.startsWith(href);
                const count = badge ? badges[badge] : 0;
                return (
                  <li key={href}>
                    <Link
                      href={href}
                      onClick={onNavigate}
                      aria-current={active ? "page" : undefined}
                      aria-label={rail ? label : undefined}
                      title={rail ? label : undefined}
                      className={cn(
                        "relative flex items-center gap-3 overflow-hidden rounded-xl py-2.5 text-body-sm font-semibold transition-[background-color,color,padding] duration-300 motion-reduce:transition-none",
                        // Rail: the icon centred in the 48 px wide column.
                        rail ? "pr-0 pl-[15px]" : "px-3",
                        active ? "bg-white text-ink-950" : "text-white/70 hover:bg-white/8 hover:text-white",
                      )}
                    >
                      <Icon className={cn("size-4.5 shrink-0", active && "text-red-500")} />
                      <span
                        className={cn(
                          "min-w-0 flex-1 whitespace-nowrap transition-opacity duration-200 motion-reduce:transition-none",
                          rail && "opacity-0",
                        )}
                      >
                        {label}
                      </span>
                      {count > 0 ? (
                        <span
                          className={cn(
                            "grid h-5 min-w-5 place-items-center rounded-full px-1.5 text-micro font-bold",
                            badge === "kitchen"
                              ? "animate-pulse bg-red-500 text-white"
                              : badge === "printing"
                                ? "bg-amber-400 text-ink-950"
                                : "bg-white/15 text-white",
                            rail && "absolute top-0.5 left-[30px]",
                          )}
                        >
                          {count}
                        </span>
                      ) : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}

function AccountFooter({ viewer }: { viewer: AdminViewer }) {
  const router = useRouter();
  return (
    <div className="space-y-1 border-t border-white/10 pt-4">
      <div className="flex items-center gap-3 px-3 pb-2">
        <Avatar name={viewer.name} className="size-9 bg-white/10 text-caption text-white" />
        <div className="min-w-0">
          <p className="truncate text-body-sm font-semibold text-white">{viewer.name}</p>
          <p className="truncate text-caption text-white/50">{viewer.email}</p>
        </div>
      </div>
      {/* The shop as customers see it (the menu); "Apri il gestionale" in the profile brings you back. */}
      <Link
        href="/menu"
        className="flex items-center gap-3 rounded-xl px-3 py-2 text-body-sm text-white/70 hover:bg-white/8 hover:text-white"
      >
        <ExternalLink className="size-4" /> Vai al sito
      </Link>
      <button
        type="button"
        onClick={async () => {
          await signOut();
          router.replace("/login");
          router.refresh();
        }}
        className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-body-sm text-white/70 hover:bg-white/8 hover:text-white"
      >
        <LogOut className="size-4" /> Esci
      </button>
    </div>
  );
}

/** Staff area frame: dark sidebar on desktop, drawer on tablets and phones. */
export function AdminShell({ viewer, children }: { viewer: AdminViewer; children: ReactNode }) {
  // New-order alerts reach every staff device already allowed to notify (e.g. the owner's phone,
  // allowed earlier as a customer), without asking again.
  useEffect(() => {
    if (pushState() === "granted") void enablePush({ topic: "staff" }).catch(() => undefined);
  }, []);
  const pathname = usePathname();
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;
  const setOpen = (value: boolean) => setOpenOn(value ? pathname : null);
  // The kitchen display needs the whole width: the sidebar shrinks to an icon rail there.
  const rail = pathname.startsWith("/admin/cucina");

  return (
    <div
      className={cn(
        "min-h-dvh bg-canvas motion-reduce:transition-none lg:grid lg:transition-[grid-template-columns] lg:duration-300 lg:ease-out",
        rail ? "lg:grid-cols-[72px_minmax(0,1fr)]" : "lg:grid-cols-[256px_minmax(0,1fr)]",
      )}
    >
      <aside
        data-theme="dark"
        className={cn(
          "sticky top-0 hidden h-dvh flex-col gap-8 overflow-x-hidden overflow-y-auto bg-ink-950 px-3 py-6 lg:flex",
          // A scrollbar would take 15 of the rail's 72 px and push the icons off centre: the rail
          // still scrolls (wheel, touch) without showing one.
          rail && "[scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        )}
      >
        <Link href="/admin" className="relative block h-10 shrink-0" aria-label="Gestionale Le Palme">
          <span
            className={cn(
              "absolute inset-y-0 left-3 flex flex-col justify-center whitespace-nowrap transition-opacity duration-200 motion-reduce:transition-none",
              rail && "opacity-0",
            )}
          >
            <Logo className="h-5 text-white" />
            <span className="mt-1.5 block text-micro font-semibold tracking-[0.2em] text-white/40 uppercase">
              Gestionale
            </span>
          </span>
          <Mascot
            className={cn(
              "absolute top-0 left-1.5 h-10 transition-opacity duration-300 motion-reduce:transition-none",
              rail ? "opacity-100" : "opacity-0",
            )}
          />
        </Link>
        <div className="flex-1">
          <NavList role={viewer.role} rail={rail} />
        </div>
        {/* Faded, not removed, while the sidebar narrows; unreachable in the rail. */}
        <div
          inert={rail}
          className={cn(
            "max-h-60 overflow-hidden whitespace-nowrap transition-[opacity,max-height] duration-300 motion-reduce:transition-none",
            rail && "max-h-0 opacity-0",
          )}
        >
          <AccountFooter viewer={viewer} />
        </div>
      </aside>

      <header className="sticky top-0 z-30 flex items-center gap-3 border-b border-line bg-canvas/90 px-4 pt-safe backdrop-blur-md lg:hidden">
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label="Apri il menu"
          className="-ml-1 grid size-11 tap place-items-center rounded-full"
        >
          <Menu className="size-5.5" />
        </button>
        <Link href="/admin" className="py-3.5" aria-label="Gestionale Le Palme">
          <Logo className="h-4 text-fg" />
        </Link>
      </header>

      {open ? (
        <div
          className="fixed inset-0 z-50 lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Menu del gestionale"
        >
          <button
            type="button"
            aria-label="Chiudi il menu"
            className="absolute inset-0 bg-overlay"
            onClick={() => setOpen(false)}
          />
          <div
            data-theme="dark"
            className="absolute inset-y-0 left-0 flex w-[min(300px,86vw)] flex-col gap-6 overflow-y-auto bg-ink-950 px-3 pt-[calc(var(--safe-top)+16px)] pb-[calc(var(--safe-bottom)+16px)] shadow-sheet"
          >
            <div className="flex items-center justify-between px-3">
              <Logo className="h-4.5 text-white" />
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Chiudi"
                className="grid size-10 place-items-center rounded-full text-white hover:bg-white/10"
              >
                <X className="size-5" />
              </button>
            </div>
            <div className="flex-1">
              <NavList role={viewer.role} onNavigate={() => setOpen(false)} />
            </div>
            <AccountFooter viewer={viewer} />
          </div>
        </div>
      ) : null}

      <main id="contenuto" className="min-w-0">
        {children}
      </main>
      {/* The kitchen rings on its own; every other page gets the same alarm and a banner. */}
      <GlobalOrderAlert active={can(viewer.role, "orders:manage") && !pathname.startsWith("/admin/cucina")} />
      {/* "Controllo stampanti…" once per app launch, during service hours. */}
      <PrinterCheck
        enabled={can(viewer.role, "orders:read")}
        canManage={can(viewer.role, "printing:manage")}
      />
    </div>
  );
}
