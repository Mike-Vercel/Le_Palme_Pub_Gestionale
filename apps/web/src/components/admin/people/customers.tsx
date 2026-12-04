"use client";

import { formatEuro } from "@lepalme/domain";
import type { AdminCustomerDetailDTO, AdminCustomerListItemDTO, Paginated } from "@lepalme/types";
import { useInfiniteQuery } from "@tanstack/react-query";
import { ArrowLeft, Mail, Phone, Search, UserPlus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useDeferredValue, useState } from "react";
import { Dialog } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toaster";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiError, api } from "@/lib/api";
import { formatLongDate, formatOrderDate } from "@/lib/dates";
import { AdminPage, CollectionBadge, KeyValue, OrderStatusBadge, Panel, StatTile } from "../ui";

const CONSENT_LABEL: Record<string, string> = {
  TERMS: "Termini",
  PRIVACY: "Informativa privacy",
  MARKETING_EMAIL: "Offerte via e-mail",
  MARKETING_PUSH: "Offerte via notifica",
  PERSONALIZATION: "Personalizzazione",
  ANALYTICS: "Statistiche",
};

export function CustomersList({
  initial,
  timeZone,
}: {
  initial: Paginated<AdminCustomerListItemDTO>;
  timeZone: string;
}) {
  const [q, setQ] = useState("");
  const query = useDeferredValue(q.trim());
  const list = useInfiniteQuery({
    queryKey: ["admin", "customers", query],
    queryFn: ({ pageParam }) => api.admin.customers.list(query || undefined, pageParam ?? undefined),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    ...(query ? {} : { initialData: { pages: [initial], pageParams: [null] }, initialDataUpdatedAt: 0 }),
  });
  const rows = list.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <AdminPage
      title="Clienti"
      description="Clienti con account. Gli ordini come ospite restano consultabili da “Ordini”."
    >
      <div className="relative mb-4 w-full sm:w-96">
        <Search
          className="pointer-events-none absolute top-1/2 left-3.5 size-4.5 -translate-y-1/2 text-fg-subtle"
          aria-hidden
        />
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Nome, e-mail o telefono"
          className="pl-10"
          aria-label="Cerca clienti"
        />
      </div>
      <div className="overflow-hidden rounded-2xl bg-surface ring-1 ring-line">
        <ul className="divide-y divide-line">
          {rows.length === 0 && !list.isFetching ? (
            <li className="px-5 py-12 text-center text-body-sm text-fg-muted">Nessun cliente trovato.</li>
          ) : null}
          {rows.map((c) => (
            <li key={c.id}>
              <Link
                href={`/admin/clienti/${c.id}`}
                className="flex flex-wrap items-center gap-x-6 gap-y-1 px-5 py-3.5 transition-colors hover:bg-surface-2"
              >
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold">{c.name}</span>
                  <span className="block truncate text-body-sm text-fg-muted">{c.email}</span>
                </span>
                <span className="text-body-sm text-fg-muted">
                  Cliente dal {formatLongDate(c.createdAt, timeZone)}
                </span>
                <span className="w-24 text-right text-body-sm tabular-nums">{c.ordersCount} ordini</span>
                <span className="w-24 text-right font-semibold tabular-nums">
                  {formatEuro(c.totalSpentCents)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
      {list.hasNextPage ? (
        <Button
          variant="secondary"
          block
          className="mt-4"
          loading={list.isFetchingNextPage}
          onClick={() => void list.fetchNextPage()}
        >
          Carica altri
        </Button>
      ) : null}
    </AdminPage>
  );
}

export function CustomerDetail({
  customer,
  timeZone,
  canManageTeam = false,
}: {
  customer: AdminCustomerDetailDTO;
  timeZone: string;
  canManageTeam?: boolean;
}) {
  return (
    <div className="mx-auto w-full max-w-[1400px] px-4 pt-5 pb-16 lg:px-8 lg:pt-8">
      <Link
        href="/admin/clienti"
        className="mb-4 inline-flex items-center gap-1.5 text-body-sm font-semibold text-fg-muted hover:text-fg"
      >
        <ArrowLeft className="size-4" /> Clienti
      </Link>
      <header className="mb-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <h1 className="text-display font-extrabold">{customer.name}</h1>
          {canManageTeam ? <PromoteToTeam customerId={customer.id} name={customer.name} /> : null}
        </div>
        <p className="mt-1 flex flex-wrap gap-x-5 gap-y-1 text-body-sm text-fg-muted">
          <a href={`mailto:${customer.email}`} className="inline-flex items-center gap-1.5 hover:text-fg">
            <Mail className="size-4" /> {customer.email}
          </a>
          {customer.phone ? (
            <a href={`tel:${customer.phone}`} className="inline-flex items-center gap-1.5 hover:text-fg">
              <Phone className="size-4" /> {customer.phone}
            </a>
          ) : null}
          {customer.emailVerified ? (
            <Badge tone="success">E-mail verificata</Badge>
          ) : (
            <Badge tone="warning">E-mail da verificare</Badge>
          )}
        </p>
      </header>
      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatTile label="Ordini consegnati" value={customer.ordersCount} />
        <StatTile label="Speso in totale" value={formatEuro(customer.totalSpentCents)} />
        <StatTile
          label="Ultimo ordine"
          value={customer.lastOrderAt ? formatLongDate(customer.lastOrderAt, timeZone) : "—"}
        />
        <StatTile label="Punti Club" value={customer.loyaltyPoints} />
      </div>
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_400px]">
        <Panel title="Ordini" padded={false}>
          <ul className="divide-y divide-line">
            {customer.orders.length === 0 ? (
              <li className="px-5 py-8 text-center text-body-sm text-fg-muted">Nessun ordine.</li>
            ) : null}
            {customer.orders.map((o) => (
              <li key={o.id}>
                <Link
                  href={`/admin/ordini/${o.id}`}
                  className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 hover:bg-surface-2"
                >
                  <span className="w-20 font-bold tabular-nums">#{o.number}</span>
                  <span className="flex-1 text-body-sm text-fg-muted">
                    {formatOrderDate(o.placedAt, timeZone)}
                  </span>
                  <OrderStatusBadge status={o.status} fulfillmentType={o.fulfillmentType} />
                  <CollectionBadge collection={o.collection} totalCents={o.totalCents} />
                  <span className="w-20 text-right font-semibold tabular-nums">
                    {formatEuro(o.totalCents)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </Panel>
        <div className="space-y-6">
          <Panel title="Indirizzi salvati">
            {customer.addresses.length ? (
              <ul className="space-y-1.5 text-body-sm">
                {customer.addresses.map((a, i) => (
                  <li key={i}>{a}</li>
                ))}
              </ul>
            ) : (
              <p className="text-body-sm text-fg-muted">Nessuno.</p>
            )}
          </Panel>
          <Panel title="Consensi" description="Storico completo, il più recente in alto.">
            <KeyValue
              rows={customer.consents
                .slice(0, 12)
                .map((c) => [
                  `${CONSENT_LABEL[c.type] ?? c.type} · ${formatOrderDate(c.createdAt, timeZone)}`,
                  c.granted ? "Sì" : "No",
                ])}
            />
            {customer.consents.length === 0 ? (
              <p className="text-body-sm text-fg-muted">Nessun consenso registrato.</p>
            ) : null}
          </Panel>
        </div>
      </div>
    </div>
  );
}

const PROMOTE_ROLES = [
  {
    value: "SUPER_ADMIN",
    label: "Titolare",
    hint: "Tutto, compresa la gestione del team: come il proprietario.",
  },
  {
    value: "ADMIN",
    label: "Amministratore",
    hint: "Tutto tranne il team: menu, prezzi, zone, orari, coupon, statistiche.",
  },
  { value: "STAFF", label: "Staff", hint: "Cucina, ordini, disponibilità del menu, rider e assistenza." },
] as const;

/**
 * A customer who already signed up (e.g. the owner) joins the team with a role. Same account and
 * password; they are signed out once so the new role applies, then sign in again.
 */
function PromoteToTeam({ customerId, name }: { customerId: string; name: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [role, setRole] = useState<(typeof PROMOTE_ROLES)[number]["value"]>("SUPER_ADMIN");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await api.admin.customers.promote(customerId, role);
      toast.success(`${name} ora è nel team`, {
        description: "Al prossimo accesso entra con il nuovo ruolo.",
      });
      router.push("/admin/team");
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Operazione non riuscita.");
      setBusy(false);
    }
  };
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        <UserPlus className="size-4" /> Aggiungi al team
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={`Aggiungi ${name} al team`}
        description="Stesso account e stessa password: cambia solo il ruolo."
        size="sm"
        footer={
          <Button block loading={busy} onClick={() => void submit()}>
            Conferma
          </Button>
        }
      >
        <div className="space-y-2 px-5 pb-4 sm:px-6" role="radiogroup" aria-label="Ruolo">
          {PROMOTE_ROLES.map((r) => (
            <button
              key={r.value}
              type="button"
              role="radio"
              aria-checked={role === r.value}
              onClick={() => setRole(r.value)}
              className={
                "flex w-full flex-col items-start rounded-2xl px-4 py-3 text-left ring-1 transition-colors " +
                (role === r.value ? "bg-brand-soft ring-brand" : "bg-surface ring-line hover:bg-surface-2")
              }
            >
              <span className="font-bold">{r.label}</span>
              <span className="text-caption text-fg-muted">{r.hint}</span>
            </button>
          ))}
        </div>
      </Dialog>
    </>
  );
}
