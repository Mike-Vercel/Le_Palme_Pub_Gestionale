"use client";

import type { DiningRoomDTO, DiningTableDTO } from "@lepalme/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Armchair, ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/choice";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toaster";
import { ApiError, api } from "@/lib/api";
import { firstErrors } from "@/lib/admin/forms";
import { cn } from "@/lib/cn";
import { AdminPage, ConfirmDialog, Panel } from "../ui";

const key = ["admin", "rooms"] as const;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function errorToast(fallback: string) {
  return (e: unknown) => toast.error(e instanceof ApiError ? e.message : fallback);
}

/**
 * Back office "Sale e tavoli": the pub's rooms and their tables. Waiters pick room and table when
 * they take an order at a table; the table's name is what the comanda prints.
 */
export function TablesManager({ initial }: { initial: DiningRoomDTO[] }) {
  const qc = useQueryClient();
  const { data } = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) => (await api.admin.rooms.list(signal)).rooms,
    initialData: initial,
  });
  const rooms = data ?? initial;
  const show = (next: DiningRoomDTO[]) => qc.setQueryData(key, next);

  const [roomDialog, setRoomDialog] = useState<{ room: DiningRoomDTO | null; version: number } | null>(null);
  const [editing, setEditing] = useState<{ roomId: string; tableId: string } | null>(null);
  const [deleting, setDeleting] = useState<DiningRoomDTO | null>(null);

  const addTable = useMutation({
    mutationFn: (room: DiningRoomDTO) => api.admin.rooms.addTable(room.id),
    onSuccess: ({ rooms: next }, room) => {
      show(next);
      const added = next.find((r) => r.id === room.id)?.tables.at(-1);
      toast.success(added ? `Tavolo ${added.label} aggiunto in ${room.name}` : "Tavolo aggiunto");
    },
    onError: errorToast("Non sono riuscito ad aggiungere il tavolo."),
  });
  const reorder = useMutation({
    mutationFn: (ids: string[]) => api.admin.rooms.reorder(ids),
    onSuccess: ({ rooms: next }) => show(next),
    onError: errorToast("Non sono riuscito a spostare la sala."),
  });
  const removeRoom = useMutation({
    mutationFn: (room: DiningRoomDTO) => api.admin.rooms.remove(room.id),
    onSuccess: ({ rooms: next }, room) => {
      show(next);
      setDeleting(null);
      toast.success(`${room.name} eliminata`);
    },
    onError: errorToast("Eliminazione non riuscita."),
  });

  const moveRoom = (index: number, delta: -1 | 1) => {
    const ids = rooms.map((r) => r.id);
    const other = index + delta;
    [ids[index], ids[other]] = [ids[other]!, ids[index]!];
    reorder.mutate(ids);
  };

  const editingRoom = editing ? rooms.find((r) => r.id === editing.roomId) : undefined;
  const editingTable = editingRoom?.tables.find((t) => t.id === editing?.tableId);
  const tableCount = rooms.reduce((n, r) => n + r.tables.length, 0);
  const newRoom = () => setRoomDialog({ room: null, version: Date.now() });

  return (
    <AdminPage
      title="Sale e tavoli"
      description={
        rooms.length
          ? `${plural(rooms.length, "sala", "sale")} · ${plural(tableCount, "tavolo", "tavoli")}. Tocca un tavolo per rinominarlo, segnare i posti o metterlo fuori uso.`
          : "Le sale del locale e i loro tavoli, da scegliere quando prendi una comanda."
      }
      actions={
        <Button onClick={newRoom}>
          <Plus className="size-4" /> Nuova sala
        </Button>
      }
    >
      {rooms.length === 0 ? (
        <div className="grid place-items-center gap-3 rounded-3xl border border-dashed border-line px-6 py-16 text-center">
          <span className="grid size-14 place-items-center rounded-2xl bg-surface-3 text-fg">
            <Armchair className="size-6" />
          </span>
          <p className="text-title font-bold">Nessuna sala</p>
          <p className="max-w-sm text-body-sm text-fg-muted">
            Crea una sala con i suoi tavoli: i camerieri li scelgono quando prendono una comanda.
          </p>
          <Button onClick={newRoom}>
            <Plus className="size-4" /> Crea la prima sala
          </Button>
        </div>
      ) : (
        <div className="space-y-5">
          {rooms.map((room, index) => {
            const off = room.tables.filter((t) => !t.isActive).length;
            return (
              <Panel
                key={room.id}
                title={room.name}
                description={`${plural(room.tables.length, "tavolo", "tavoli")}${off ? ` · ${off} fuori uso` : ""}`}
                actions={
                  <div className="-mt-1 -mr-2 flex shrink-0 items-center">
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Sposta ${room.name} più in alto`}
                      disabled={index === 0 || reorder.isPending}
                      onClick={() => moveRoom(index, -1)}
                    >
                      <ArrowUp className="size-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Sposta ${room.name} più in basso`}
                      disabled={index === rooms.length - 1 || reorder.isPending}
                      onClick={() => moveRoom(index, 1)}
                    >
                      <ArrowDown className="size-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Rinomina ${room.name}`}
                      onClick={() => setRoomDialog({ room, version: Date.now() })}
                    >
                      <Pencil className="size-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="text-danger"
                      aria-label={`Elimina ${room.name}`}
                      onClick={() => setDeleting(room)}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                }
              >
                <ul className="grid grid-cols-6 gap-2 sm:grid-cols-8 lg:grid-cols-11">
                  {room.tables.map((t) => (
                    <li key={t.id}>
                      <button
                        type="button"
                        onClick={() => setEditing({ roomId: room.id, tableId: t.id })}
                        aria-label={`Tavolo ${t.label}${t.seats ? `, ${t.seats} posti` : ""}${t.isActive ? "" : ", fuori uso"}`}
                        className={cn(
                          "flex aspect-square w-full tap flex-col items-center justify-center rounded-md px-1 transition-colors",
                          t.isActive
                            ? "bg-surface-2 ring-1 ring-line ring-inset hover:bg-surface-3"
                            : "border border-dashed border-line-strong text-fg-subtle hover:bg-surface-2",
                        )}
                      >
                        <span
                          className={cn(
                            "max-w-full truncate text-title leading-none font-extrabold tabular-nums",
                            !t.isActive && "line-through",
                          )}
                        >
                          {t.label}
                        </span>
                        <span className="mt-1 max-w-full truncate text-micro text-fg-muted">
                          {t.isActive ? (t.seats ? `${t.seats} posti` : " ") : "fuori uso"}
                        </span>
                      </button>
                    </li>
                  ))}
                  <li>
                    <button
                      type="button"
                      onClick={() => addTable.mutate(room)}
                      disabled={addTable.isPending}
                      aria-label={`Aggiungi un tavolo in ${room.name}`}
                      className="flex aspect-square w-full tap flex-col items-center justify-center gap-0.5 rounded-md border border-dashed border-line-strong text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-50"
                    >
                      <Plus className="size-5" />
                      <span className="text-micro font-semibold">Tavolo</span>
                    </button>
                  </li>
                </ul>
              </Panel>
            );
          })}
        </div>
      )}

      {roomDialog ? (
        <RoomDialog
          key={roomDialog.version}
          room={roomDialog.room}
          onClose={() => setRoomDialog(null)}
          onSaved={(next) => {
            show(next);
            setRoomDialog(null);
          }}
        />
      ) : null}

      {editingRoom && editingTable ? (
        <TableDialog
          key={editingTable.id}
          room={editingRoom}
          table={editingTable}
          onClose={() => setEditing(null)}
          onSaved={(next) => {
            show(next);
            setEditing(null);
          }}
        />
      ) : null}

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={deleting ? `Eliminare ${deleting.name}?` : "Eliminare la sala?"}
        description={
          deleting
            ? `Spariscono anche i suoi ${plural(deleting.tables.length, "tavolo", "tavoli")}. Non si può annullare.`
            : undefined
        }
        confirmLabel="Elimina sala"
        busy={removeRoom.isPending}
        onConfirm={() => deleting && removeRoom.mutate(deleting)}
      />
    </AdminPage>
  );
}

function RoomDialog({
  room,
  onClose,
  onSaved,
}: {
  room: DiningRoomDTO | null;
  onClose: () => void;
  onSaved: (rooms: DiningRoomDTO[]) => void;
}) {
  const [name, setName] = useState(room?.name ?? "");
  const [count, setCount] = useState("10");
  const [errors, setErrors] = useState<Record<string, string>>({});

  const save = useMutation({
    mutationFn: () =>
      room
        ? api.admin.rooms.rename(room.id, name.trim())
        : api.admin.rooms.create({ name: name.trim(), tables: Number(count) }),
    onSuccess: ({ rooms }) => {
      toast.success(room ? "Sala rinominata" : `${name.trim()} creata`);
      onSaved(rooms);
    },
    onError: (e) => {
      if (e instanceof ApiError) {
        setErrors(firstErrors(e.fieldErrors));
        toast.error(e.message);
      } else toast.error("Salvataggio non riuscito.");
    },
  });

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    const next: Record<string, string> = {};
    if (!name.trim()) next.name = "Dai un nome alla sala.";
    else if (name.trim().length > 40) next.name = "Al massimo 40 caratteri.";
    if (!room && (!/^\d{1,2}$/.test(count.trim()) || Number(count) > 60)) next.tables = "Da 0 a 60 tavoli.";
    setErrors(next);
    if (Object.keys(next).length === 0) save.mutate();
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={room ? `Rinomina ${room.name}` : "Nuova sala"}
      size="sm"
      footer={
        <div className="flex justify-end gap-2.5">
          <Button variant="ghost" onClick={onClose}>
            Annulla
          </Button>
          <Button loading={save.isPending} onClick={() => submit()}>
            {room ? "Salva" : "Crea sala"}
          </Button>
        </div>
      }
    >
      <form onSubmit={submit} className="space-y-5 px-5 pb-4 sm:px-6">
        <Field label="Nome della sala" error={errors.name}>
          {(p) => (
            <Input
              {...p}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Es. Dehors"
              maxLength={40}
              autoComplete="off"
              autoFocus
            />
          )}
        </Field>
        {room ? null : (
          <Field
            label="Quanti tavoli"
            error={errors.tables}
            hint="Li numero da 1 in poi: dopo puoi rinominarli, toglierli o aggiungerne."
          >
            {(p) => (
              <Input
                {...p}
                inputMode="numeric"
                value={count}
                onChange={(e) => setCount(e.target.value.replace(/\D/g, ""))}
                maxLength={2}
              />
            )}
          </Field>
        )}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

function TableDialog({
  room,
  table,
  onClose,
  onSaved,
}: {
  room: DiningRoomDTO;
  table: DiningTableDTO;
  onClose: () => void;
  onSaved: (rooms: DiningRoomDTO[]) => void;
}) {
  const [label, setLabel] = useState(table.label);
  const [seats, setSeats] = useState(table.seats ? String(table.seats) : "");
  const [active, setActive] = useState(table.isActive);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const save = useMutation({
    mutationFn: () =>
      api.admin.rooms.updateTable(table.id, {
        label: label.trim(),
        seats: seats ? Number(seats) : null,
        isActive: active,
      }),
    onSuccess: ({ rooms }) => {
      toast.success(`Tavolo ${label.trim()} salvato`);
      onSaved(rooms);
    },
    onError: (e) => {
      if (e instanceof ApiError) {
        setErrors(firstErrors(e.fieldErrors));
        toast.error(e.message);
      } else toast.error("Salvataggio non riuscito.");
    },
  });
  const remove = useMutation({
    mutationFn: () => api.admin.rooms.removeTable(table.id),
    onSuccess: ({ rooms }) => {
      toast.success(`Tavolo ${table.label} eliminato da ${room.name}`);
      onSaved(rooms);
    },
    onError: errorToast("Eliminazione non riuscita."),
  });

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    const next: Record<string, string> = {};
    if (!label.trim()) next.label = "Scrivi il numero o il nome del tavolo.";
    else if (label.trim().length > 12) next.label = "Al massimo 12 caratteri.";
    if (seats && (Number(seats) < 1 || Number(seats) > 40))
      next.seats = "Da 1 a 40 posti, oppure lascia vuoto.";
    setErrors(next);
    if (Object.keys(next).length === 0) save.mutate();
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`${room.name} · Tavolo ${table.label}`}
      size="sm"
      footer={
        <div className="flex items-center justify-between gap-2.5">
          <Button
            variant="ghost"
            className="text-danger"
            loading={remove.isPending}
            onClick={() => {
              if (window.confirm(`Eliminare il tavolo ${table.label} da ${room.name}?`)) remove.mutate();
            }}
          >
            <Trash2 className="size-4" /> Elimina
          </Button>
          <Button loading={save.isPending} disabled={remove.isPending} onClick={() => submit()}>
            Salva
          </Button>
        </div>
      }
    >
      <form onSubmit={submit} className="space-y-5 px-5 pb-4 sm:px-6">
        <Field
          label="Numero o nome"
          error={errors.label}
          hint="Quello che dite in sala e che esce sulla comanda."
        >
          {(p) => (
            <Input
              {...p}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              maxLength={12}
              autoComplete="off"
            />
          )}
        </Field>
        <Field label="Posti" optional error={errors.seats}>
          {(p) => (
            <Input
              {...p}
              inputMode="numeric"
              value={seats}
              onChange={(e) => setSeats(e.target.value.replace(/\D/g, ""))}
              maxLength={2}
              placeholder="Es. 4"
            />
          )}
        </Field>
        <label className="flex cursor-pointer items-center justify-between gap-4 rounded-xl bg-surface p-4 ring-1 ring-line">
          <span className="min-w-0">
            <span className="block text-body-sm font-semibold">In uso</span>
            <span className="block text-caption text-fg-muted">
              Spegnilo se il tavolo è tolto o rotto: resta qui, ma non compare quando prendi una comanda.
            </span>
          </span>
          <Switch checked={active} onCheckedChange={setActive} />
        </label>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
