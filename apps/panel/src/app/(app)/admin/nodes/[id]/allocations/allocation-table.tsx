"use client";

import { useActionState, useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { PencilIcon, Trash2Icon } from "lucide-react";
import { formatAddress } from "@gsp/shared";
import { ActionForm } from "@/components/form/action-form";
import { ConfirmAction } from "@/components/form/confirm-action";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { idleState, type ActionState } from "@/lib/action-state";
import { deleteAllocationsAction, updateAllocationAction } from "../../actions";

export interface AllocationRow {
  id: string;
  ip: string;
  port: number;
  ipAlias: string | null;
  notes: string | null;
  server: { id: string; name: string } | null;
}

function EditAllocationDialog({ nodeId, allocation }: { nodeId: string; allocation: AllocationRow }) {
  const t = useTranslations("admin.allocations");
  const tc = useTranslations("common");
  const [open, setOpen] = useState(false);
  const [state, action] = useActionState(async (previous: ActionState, formData: FormData) => {
    const result = await updateAllocationAction(previous, formData);
    if (result.status === "success") {
      toast.success(result.message);
      setOpen(false);
    }
    return result;
  }, idleState);
  const aliasError = fieldError(state, "ipAlias");
  const notesError = fieldError(state, "notes");
  const address = formatAddress(allocation.ip, allocation.port);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={t("editNamed", { address })}>
          <PencilIcon />
        </Button>
      </DialogTrigger>
      <DialogContent closeLabel={tc("close")}>
        <DialogHeader>
          <DialogTitle>{t("edit")}</DialogTitle>
          <DialogDescription className="data">{address}</DialogDescription>
        </DialogHeader>
        <ActionForm action={action} className="grid gap-4">
          <input type="hidden" name="nodeId" value={nodeId} />
          <input type="hidden" name="allocationId" value={allocation.id} />
          <FormStatus state={state} />
          <Field name="ipAlias" label={t("alias")} hint={t("aliasHint")} error={aliasError}>
            <Input
              {...fieldAria("ipAlias", aliasError, true)}
              defaultValue={allocation.ipAlias ?? ""}
              maxLength={191}
            />
          </Field>
          <Field name="notes" label={t("notes")} error={notesError}>
            <Input
              {...fieldAria("notes", notesError)}
              defaultValue={allocation.notes ?? ""}
              maxLength={255}
            />
          </Field>
          <DialogFooter>
            <SubmitButton>{tc("save")}</SubmitButton>
          </DialogFooter>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

/** Tabelle mit Mehrfachauswahl; löschen lassen sich nur Allocations ohne Server. */
export function AllocationTable({
  nodeId,
  items,
  canManage,
}: {
  nodeId: string;
  items: AllocationRow[];
  canManage: boolean;
}) {
  const t = useTranslations("admin.allocations");
  const tc = useTranslations("common");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const selectable = items.filter((item) => item.server === null);
  const visibleSelected = selectable.filter((item) => selected.has(item.id));
  const allSelected = selectable.length > 0 && visibleSelected.length === selectable.length;

  const toggle = (id: string, checked: boolean) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (checked) {
        next.add(id);
      } else {
        next.delete(id);
      }
      return next;
    });
  };

  return (
    <>
      {canManage ? (
        <div className="flex min-h-12 flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-2">
          <p className="text-sm text-fg-muted" aria-live="polite">
            {t("selected", { count: visibleSelected.length })}
          </p>
          <ConfirmAction
            action={async (previous, formData) => {
              const result = await deleteAllocationsAction(previous, formData);
              if (result.status === "success") {
                setSelected(new Set());
              }
              return result;
            }}
            hidden={{ nodeId }}
            title={t("deleteTitle", { count: visibleSelected.length })}
            description={t("deleteDescription")}
            confirmLabel={t("delete")}
            cancelLabel={tc("cancel")}
            destructive
            trigger={
              <Button variant="danger" size="sm" disabled={visibleSelected.length === 0}>
                <Trash2Icon />
                {t("deleteSelected")}
              </Button>
            }
          >
            {visibleSelected.map((item) => (
              <input key={item.id} type="hidden" name="allocationIds" value={item.id} />
            ))}
          </ConfirmAction>
        </div>
      ) : null}
      <Table>
        <TableHeader>
          <TableRow>
            {canManage ? (
              <TableHead className="w-10">
                <Checkbox
                  checked={allSelected ? true : visibleSelected.length > 0 ? "indeterminate" : false}
                  disabled={selectable.length === 0}
                  aria-label={t("selectAll")}
                  onCheckedChange={(checked) => {
                    setSelected(checked === true ? new Set(selectable.map((item) => item.id)) : new Set());
                  }}
                />
              </TableHead>
            ) : null}
            <TableHead>{t("columns.address")}</TableHead>
            <TableHead>{t("columns.alias")}</TableHead>
            <TableHead>{t("columns.server")}</TableHead>
            <TableHead>{t("columns.notes")}</TableHead>
            {canManage ? <TableHead className="w-12" /> : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((item) => {
            const address = formatAddress(item.ip, item.port);
            return (
              <TableRow key={item.id} data-state={selected.has(item.id) ? "selected" : undefined}>
                {canManage ? (
                  <TableCell>
                    <Checkbox
                      checked={selected.has(item.id)}
                      disabled={item.server !== null}
                      aria-label={t("select", { address })}
                      onCheckedChange={(checked) => {
                        toggle(item.id, checked === true);
                      }}
                    />
                  </TableCell>
                ) : null}
                <TableCell className="data text-fg">{address}</TableCell>
                <TableCell className="text-fg-muted">{item.ipAlias ?? "–"}</TableCell>
                <TableCell>
                  {item.server ? (
                    <span className="text-fg">{item.server.name}</span>
                  ) : (
                    <Badge>{t("free")}</Badge>
                  )}
                </TableCell>
                <TableCell className="max-w-64 truncate text-fg-muted">{item.notes ?? ""}</TableCell>
                {canManage ? (
                  <TableCell className="text-right">
                    <EditAllocationDialog nodeId={nodeId} allocation={item} />
                  </TableCell>
                ) : null}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </>
  );
}
