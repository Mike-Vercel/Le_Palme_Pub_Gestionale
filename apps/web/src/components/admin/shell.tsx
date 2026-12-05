"use client";

import { can, type Permission } from "@lepalme/domain";
import type { Role } from "@lepalme/types";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Armchair,
  ChartColumn,
  ChefHat,
  KeyRound,
  LayoutDashboard,
  Layers,
  LogOut,
  Moon,
  MoreHorizontal,
  NotebookPen,
  Printer,
  Receipt,
  ReceiptText,
  ScrollText,
  Settings,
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
  badge?: "kitchen" | "printing" | "tabs";
}

const NAV: { title: string; items: NavItem[] }[] = [
  {
    title: "Servizio",
    items: [
      { href: "/admin/comanda", label: "Nuova comanda", icon: NotebookPen, permission: "orders:manage" },
      {
        href: "/admin/conti",
        label: "Conti aperti",
        icon: Receipt,
        permission: "orders:manage",
        badge: "tabs",
      },
      { href: "/admin", label: "Dashboard", icon: LayoutDashboard, permission: "orders:read" },
      {
        href: "/admin/cucina",
        label: "Cucina",
        icon: ChefHat,
        permission: "orders:manage",
        badge: "kitchen",
      },
      { href: "/admin/ordini", label: "Ordini", icon: ReceiptText, permission: "orders:read" },
      { href: "/admin/chiusura", label: "Chiusura", icon: Moon, permission: "day:close" },
    ],
  },
  {
    title: "Menu e locale",
    items: [
      { href: "/admin/menu", label: "Menu", icon: UtensilsCrossed, permission: "catalog:availability" },
      { href: "/admin/combo", label: "Combo", icon: Layers, permission: "catalog:availability" },
      { href: "/admin/sale", label: "Sale e tavoli", icon: Armchair, permission: "tables:manage" },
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
    title: "Sistema",
    items: [
      { href: "/admin/statistiche", label: "Statistiche", icon: ChartColumn, permission: "analytics:read" },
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
  // Open bills: the same list the comanda screen and "Conti aperti" use.
  const tabs = useQuery({
    queryKey: ["admin", "tabs"],
    queryFn: ({ signal }) => api.admin.tabs.list(signal).then((r) => r.tabs),
    enabled: can(role, "orders:manage"),
    refetchInterval: 60_000,
  });
  useRealtime(can(role, "orders:read") ? ["kitchen"] : [], (event) => {
    if (event.type.startsWith("order.") || event.type === "delivery.assigned")
      void qc.invalidateQueries({ queryKey: ["admin", "kitchen"] });
    if (event.type === "tabs.updated")
      void qc.invalidateQueries({ queryKey: ["admin", "tabs"], exact: true });
  });
  return {
    kitchen: kitchen.data?.orders.filter((o) => isActionable(o, now)).length ?? 0,
    printing: kitchen.data?.printAlerts?.filter((a) => a.tone === "danger").length ?? 0,
    tabs: tabs.data?.length ?? 0,
  };
}

/** On phones these two are in the bottom bar; "Altro" lists the rest. */
const BOTTOM_TABS = ["/admin/comanda", "/admin/conti"];

function NavList({
  role,
  onNavigate,
  rail = false,
  exclude = [],
}: {
  role: Role;
  onNavigate?: () => void;
  rail?: boolean;
  /** Pages already reachable otherwise (the phone's bottom bar). */
  exclude?: string[];
}) {
  const pathname = usePathname();
  const badges = useBadges(role);
  return (
    <nav aria-label="Gestionale" className={rail ? "space-y-3" : "space-y-6"}>
      {NAV.map((group) => {
        const items = group.items.filter((i) => can(role, i.permission) && !exclude.includes(i.href));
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
      <Link
        href="/cambia-password?next=%2Fadmin"
        className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-body-sm text-white/70 hover:bg-white/8 hover:text-white"
      >
        <KeyRound className="size-4" /> Cambia password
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

/**
 * Phones and tablets: the bottom bar with the two pages used during service and "Altro" for the
 * rest, at the thumb.
 */
function BottomBar({ role, onMore, moreOpen }: { role: Role; onMore: () => void; moreOpen: boolean }) {
  const pathname = usePathname();
  const tabs = useQuery({
    queryKey: ["admin", "tabs"],
    queryFn: ({ signal }) => api.admin.tabs.list(signal).then((r) => r.tabs),
    enabled: can(role, "orders:manage"),
    refetchInterval: 60_000,
  });
  const items = NAV.flatMap((g) => g.items).filter(
    (i) => BOTTOM_TABS.includes(i.href) && can(role, i.permission),
  );
  const onTab = items.some((i) => pathname.startsWith(i.href));
  const cell =
    "relative flex h-16 w-full tap flex-col items-center justify-center gap-1 text-caption font-semibold transition-colors";
  return (
    <nav
      aria-label="Navigazione"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-white/10 bg-ink-900 pb-safe text-white lg:hidden [html[data-keyboard]_&]:hidden"
    >
      <ul className="grid" style={{ gridTemplateColumns: `repeat(${items.length + 1}, minmax(0, 1fr))` }}>
        {items.map(({ href, label, icon: Icon, badge }) => {
          const active = pathname.startsWith(href);
          const count = badge === "tabs" ? (tabs.data?.length ?? 0) : 0;
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(cell, active ? "text-white" : "text-white/70")}
              >
                {active ? (
                  <span className="absolute inset-x-6 top-0 h-0.5 rounded-full bg-white" aria-hidden />
                ) : null}
                <span className="relative">
                  <Icon className="size-5.5" strokeWidth={active ? 2.4 : 2} />
                  {count > 0 ? (
                    <span className="absolute -top-1.5 -right-3 grid h-4.5 min-w-4.5 place-items-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white tabular-nums">
                      {count}
                    </span>
                  ) : null}
                </span>
                {label}
              </Link>
            </li>
          );
        })}
        <li>
          <button
            type="button"
            onClick={onMore}
            aria-expanded={moreOpen}
            className={cn(cell, !onTab || moreOpen ? "text-white" : "text-white/70")}
          >
            {!onTab && !moreOpen ? (
              <span className="absolute inset-x-6 top-0 h-0.5 rounded-full bg-white" aria-hidden />
            ) : null}
            <MoreHorizontal className="size-5.5" />
            Altro
          </button>
        </li>
      </ul>
    </nav>
  );
}

/** Inputs that open no keyboard. */
const NO_KEYBOARD = new Set([
  "checkbox",
  "radio",
  "button",
  "submit",
  "reset",
  "range",
  "color",
  "file",
  "image",
]);

const opensKeyboard = (el: EventTarget | null) =>
  el instanceof HTMLElement &&
  (el.isContentEditable ||
    el instanceof HTMLTextAreaElement ||
    (el instanceof HTMLInputElement && !NO_KEYBOARD.has(el.type)));

/**
 * The phone's bottom bar stays at the very bottom. While the keyboard is up it steps aside (as in an
 * app: `html[data-keyboard]`); once it closes, or the app comes back to the screen, the page is
 * nudged by one pixel and back, so the browser lays the fixed bars out again (iOS can otherwise
 * leave them higher up until the next scroll).
 */
function useSteadyBottomBar() {
  useEffect(() => {
    const root = document.documentElement;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (opensKeyboard(document.activeElement)) return;
        delete root.dataset.keyboard;
        const x = window.scrollX;
        const y = window.scrollY;
        window.scrollTo(x, y > 0 ? y - 1 : y + 1);
        window.scrollTo(x, y);
      }, 250);
    };
    const onFocusIn = (e: FocusEvent) => {
      if (!opensKeyboard(e.target)) return;
      clearTimeout(timer);
      root.dataset.keyboard = "";
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") settle();
    };
    const viewport = window.visualViewport;
    let height = viewport?.height ?? 0;
    // The visible part grew back: the keyboard (or the browser's toolbar) went away.
    const onResize = () => {
      if (viewport && viewport.height > height + 1) settle();
      height = viewport?.height ?? 0;
    };
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", settle);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", settle);
    window.addEventListener("orientationchange", settle);
    viewport?.addEventListener("resize", onResize);
    return () => {
      clearTimeout(timer);
      delete root.dataset.keyboard;
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", settle);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", settle);
      window.removeEventListener("orientationchange", settle);
      viewport?.removeEventListener("resize", onResize);
    };
  }, []);
}

/**
 * What is being typed stays in sight once the keyboard is up (phones and touch screens).
 * - The field is scrolled into the part of the screen left visible, if the keyboard covers it.
 * - A field inside `[data-keyboard-top]` (the menu search) takes that block to the top of the
 *   screen instead, so what it finds shows right below it.
 * - iOS covers the page with the keyboard instead of shrinking it: `--keyboard-inset` (how much
 *   it covers) and `--visible-height` keep the sheets above it. Elsewhere the inset stays 0.
 */
function useKeyboardInSight() {
  useEffect(() => {
    const root = document.documentElement;
    const viewport = window.visualViewport;
    const touch = window.matchMedia("(pointer: coarse)");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const measure = () => {
      if (!viewport || !("keyboard" in root.dataset)) {
        root.style.removeProperty("--keyboard-inset");
        root.style.removeProperty("--visible-height");
        return;
      }
      const inset = Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop));
      root.style.setProperty("--keyboard-inset", `${inset}px`);
      root.style.setProperty("--visible-height", `${Math.round(viewport.height)}px`);
    };
    const reveal = () => {
      const field = document.activeElement;
      if (!touch.matches || !opensKeyboard(field)) return;
      const el = field as HTMLElement;
      const anchor = el.closest<HTMLElement>("[data-keyboard-top]");
      if (anchor) {
        // Its own scroll-margin only (the page keeps a scroll-padding for the site's header).
        const margin = parseFloat(getComputedStyle(anchor).scrollMarginTop) || 0;
        const top = anchor.getBoundingClientRect().top + window.scrollY - margin;
        window.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
        return;
      }
      const box = el.getBoundingClientRect();
      const top = (viewport?.offsetTop ?? 0) + (el.closest("[role=dialog]") ? 8 : 64);
      const bottom = (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight) - 8;
      if (box.top < top || box.bottom > bottom) el.scrollIntoView({ block: "center", behavior: "smooth" });
    };
    // Once the keyboard is up (it takes a moment to slide in).
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(reveal, 150);
    };
    const onFocusIn = (e: FocusEvent) => {
      if (!opensKeyboard(e.target)) return;
      measure();
      soon();
    };
    const onFocusOut = () => setTimeout(measure, 300);
    const onResize = () => {
      measure();
      if (opensKeyboard(document.activeElement)) soon();
    };
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    viewport?.addEventListener("resize", onResize);
    viewport?.addEventListener("scroll", measure);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
      viewport?.removeEventListener("resize", onResize);
      viewport?.removeEventListener("scroll", measure);
      root.style.removeProperty("--keyboard-inset");
      root.style.removeProperty("--visible-height");
    };
  }, []);
}

/** Staff area frame: dark sidebar on desktop; on tablets and phones a bottom bar and "Altro". */
export function AdminShell({ viewer, children }: { viewer: AdminViewer; children: ReactNode }) {
  useSteadyBottomBar();
  useKeyboardInSight();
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
      data-admin-shell
      className={cn(
        // --admin-nav: height of the phone's bottom bar, for what sits above it (the comanda's button).
        // While typing the bar steps aside: what sat above it goes down to the bottom.
        "min-h-dvh bg-canvas [--admin-nav:calc(64px+var(--safe-bottom))] [--admin-top:calc(53px+var(--safe-top))] motion-reduce:transition-none lg:grid lg:transition-[grid-template-columns] lg:duration-300 lg:ease-out lg:[--admin-nav:0px] lg:[--admin-top:0px] [html[data-keyboard]_&]:[--admin-nav:0px]",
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
        <Link href="/admin" className="relative block h-14 shrink-0" aria-label="Gestionale Le Palme">
          <span
            className={cn(
              "absolute inset-y-0 left-3 flex items-center transition-opacity duration-200 motion-reduce:transition-none",
              rail && "opacity-0",
            )}
          >
            <Logo withTagline className="h-14 text-white" />
          </span>
          <Mascot
            className={cn(
              "absolute top-2 left-1.5 h-10 text-white transition-opacity duration-300 motion-reduce:transition-none",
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

      <header className="sticky top-0 z-30 flex items-center justify-center gap-3 border-b border-line bg-canvas/90 px-4 pt-safe backdrop-blur-md lg:hidden">
        <Link href="/admin" className="py-2" aria-label="Gestionale Le Palme">
          <Logo className="block h-9 text-fg" />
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
            className="absolute inset-x-0 bottom-0 flex max-h-[88dvh] animate-sheet-up flex-col gap-6 overflow-y-auto rounded-t-3xl bg-ink-950 px-3 pt-5 pb-[calc(var(--safe-bottom)+16px)] shadow-sheet"
          >
            <div className="flex items-center justify-between px-3">
              <Logo withTagline className="h-12 text-white" />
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
              <NavList role={viewer.role} onNavigate={() => setOpen(false)} exclude={BOTTOM_TABS} />
            </div>
            <AccountFooter viewer={viewer} />
          </div>
        </div>
      ) : null}

      <main id="contenuto" className="min-w-0 pb-[var(--admin-nav)]">
        {children}
      </main>
      <BottomBar role={viewer.role} onMore={() => setOpen(!open)} moreOpen={open} />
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
