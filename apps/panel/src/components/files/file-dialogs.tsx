"use client";

import { useState, type ReactNode, type SyntheticEvent } from "react";
import { useTranslations } from "next-intl";
import {
  ARCHIVE_FORMATS,
  fileNameSchema,
  filePermissionsSchema,
  type ArchiveFormat,
  type DaemonFileEntry,
} from "@gsp/shared";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { resolvePath } from "./file-client";

export type FileDialog =
  | { kind: "folder" }
  | { kind: "rename"; entry: DaemonFileEntry }
  | { kind: "move"; names: string[] }
  | { kind: "copy"; entry: DaemonFileEntry }
  | { kind: "chmod"; entries: DaemonFileEntry[] }
  | { kind: "compress"; names: string[] }
  | { kind: "decompress"; entry: DaemonFileEntry }
  | { kind: "pull" }
  | { kind: "delete"; names: string[] };

/** Was der Dialog bestätigt; die Ausführung übernimmt der Dateimanager. */
export type FileDialogResult =
  | { kind: "folder"; name: string }
  | { kind: "rename"; from: string; to: string }
  | { kind: "move"; names: string[]; directory: string }
  | { kind: "copy"; name: string; target: string }
  | { kind: "chmod"; names: string[]; mode: string }
  | { kind: "compress"; names: string[]; format: ArchiveFormat }
  | { kind: "decompress"; name: string; directory: string }
  | { kind: "pull"; url: string; name: string }
  | { kind: "delete"; names: string[] };

const BITS = [
  ["owner", 6],
  ["group", 3],
  ["other", 0],
] as const;
const RIGHTS = [
  ["read", 4],
  ["write", 2],
  ["execute", 1],
] as const;

function PermissionGrid({ mode, onChange }: { mode: string; onChange: (mode: string) => void }) {
  const t = useTranslations("servers.files.dialogs.chmod");
  const value = /^[0-7]{3}$/.test(mode) ? Number.parseInt(mode, 8) : 0;
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="text-xs text-fg-faint">
          <th className="py-1 text-left font-normal">
            <span className="sr-only">{t("who")}</span>
          </th>
          {RIGHTS.map(([right]) => (
            <th key={right} className="py-1 font-normal">
              {t(right)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {BITS.map(([who, shift]) => (
          <tr key={who}>
            <td className="py-1 text-fg-muted">{t(who)}</td>
            {RIGHTS.map(([right, bit]) => {
              const mask = bit << shift;
              return (
                <td key={right} className="py-1 text-center">
                  <Checkbox
                    checked={(value & mask) !== 0}
                    aria-label={`${t(who)}: ${t(right)}`}
                    onCheckedChange={(checked) => {
                      const next = checked === true ? value | mask : value & ~mask;
                      onChange(next.toString(8).padStart(3, "0"));
                    }}
                  />
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Ein Dialog für alle Datei-Aktionen mit Eingabe; `busy` sperrt die Knöpfe, solange die Aktion läuft. */
export function FileActionDialog({
  dialog,
  directory,
  busy,
  onClose,
  onSubmit,
}: {
  dialog: FileDialog | null;
  directory: string;
  busy: boolean;
  onClose: () => void;
  onSubmit: (result: FileDialogResult) => void;
}) {
  return (
    <Dialog open={dialog !== null} onOpenChange={(open) => (open || busy ? undefined : onClose())}>
      {dialog ? (
        <DialogBody
          key={JSON.stringify(dialog)}
          dialog={dialog}
          directory={directory}
          busy={busy}
          onClose={onClose}
          onSubmit={onSubmit}
        />
      ) : null}
    </Dialog>
  );
}

function initialText(dialog: FileDialog, directory: string): string {
  switch (dialog.kind) {
    case "rename":
      return dialog.entry.name;
    case "move":
      return directory;
    case "copy": {
      const dot = dialog.entry.type === "file" ? dialog.entry.name.lastIndexOf(".") : -1;
      return dot > 0
        ? `${dialog.entry.name.slice(0, dot)} copy${dialog.entry.name.slice(dot)}`
        : `${dialog.entry.name} copy`;
    }
    case "chmod":
      return dialog.entries[0]?.permissions ?? "644";
    case "decompress":
      return directory;
    default:
      return "";
  }
}

function DialogBody({
  dialog,
  directory,
  busy,
  onClose,
  onSubmit,
}: {
  dialog: FileDialog;
  directory: string;
  busy: boolean;
  onClose: () => void;
  onSubmit: (result: FileDialogResult) => void;
}) {
  const t = useTranslations("servers.files.dialogs");
  const tc = useTranslations("common");
  const [text, setText] = useState(() => initialText(dialog, directory));
  const [extra, setExtra] = useState("");
  const [format, setFormat] = useState<ArchiveFormat>("tar.gz");
  const [error, setError] = useState<string | null>(null);

  const requireName = (value: string): string | null => {
    const parsed = fileNameSchema.safeParse(value);
    if (!parsed.success) {
      setError(t("invalidName"));
      return null;
    }
    return parsed.data;
  };
  const requireDirectory = (value: string): string | null => {
    const resolved = resolvePath(directory, value.trim() === "" ? "/" : value.trim());
    if (!resolved) {
      setError(t("invalidPath"));
      return null;
    }
    return resolved;
  };

  const submit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    switch (dialog.kind) {
      case "folder": {
        const name = requireName(text);
        if (name) onSubmit({ kind: "folder", name });
        return;
      }
      case "rename": {
        const name = requireName(text);
        if (name) onSubmit({ kind: "rename", from: dialog.entry.name, to: name });
        return;
      }
      case "move": {
        const target = requireDirectory(text);
        if (target) onSubmit({ kind: "move", names: dialog.names, directory: target });
        return;
      }
      case "copy": {
        const name = requireName(text);
        if (name) onSubmit({ kind: "copy", name: dialog.entry.name, target: name });
        return;
      }
      case "chmod":
        if (!filePermissionsSchema.safeParse(text).success) {
          setError(t("chmod.invalid"));
          return;
        }
        onSubmit({ kind: "chmod", names: dialog.entries.map((entry) => entry.name), mode: text });
        return;
      case "compress":
        onSubmit({ kind: "compress", names: dialog.names, format });
        return;
      case "decompress": {
        const target = requireDirectory(text);
        if (target) onSubmit({ kind: "decompress", name: dialog.entry.name, directory: target });
        return;
      }
      case "pull": {
        let url: URL;
        try {
          url = new URL(text.trim());
        } catch {
          setError(t("pull.invalidUrl"));
          return;
        }
        if (url.protocol !== "http:" && url.protocol !== "https:") {
          setError(t("pull.invalidUrl"));
          return;
        }
        const name = extra.trim() === "" ? "" : requireName(extra);
        if (name !== null) onSubmit({ kind: "pull", url: url.toString(), name });
        return;
      }
      case "delete":
        onSubmit({ kind: "delete", names: dialog.names });
        return;
    }
  };

  const count = "names" in dialog ? dialog.names.length : "entries" in dialog ? dialog.entries.length : 1;
  const target = "entry" in dialog ? dialog.entry.name : undefined;
  let fields: ReactNode = null;
  switch (dialog.kind) {
    case "folder":
    case "rename":
    case "copy":
      fields = (
        <Field id="file-dialog-name" label={t("name")}>
          <Input
            id="file-dialog-name"
            value={text}
            onChange={(event) => setText(event.target.value)}
            maxLength={255}
            className="data"
            autoFocus
            onFocus={(event) => {
              const dot = event.currentTarget.value.lastIndexOf(".");
              if (dialog.kind === "rename" && dialog.entry.type === "file" && dot > 0) {
                event.currentTarget.setSelectionRange(0, dot);
              }
            }}
          />
        </Field>
      );
      break;
    case "move":
    case "decompress":
      fields = (
        <Field id="file-dialog-path" label={t("directory")} hint={t("directoryHint")}>
          <Input
            id="file-dialog-path"
            value={text}
            onChange={(event) => setText(event.target.value)}
            className="data"
            autoFocus
          />
        </Field>
      );
      break;
    case "chmod":
      fields = (
        <div className="grid gap-3">
          <PermissionGrid mode={text} onChange={setText} />
          <Field id="file-dialog-mode" label={t("chmod.octal")}>
            <Input
              id="file-dialog-mode"
              value={text}
              onChange={(event) => setText(event.target.value.replace(/[^0-7]/g, "").slice(0, 3))}
              inputMode="numeric"
              className="data w-24"
            />
          </Field>
        </div>
      );
      break;
    case "compress":
      fields = (
        <Field id="file-dialog-format" label={t("compress.format")}>
          <Select value={format} onValueChange={(value) => setFormat(value as ArchiveFormat)}>
            <SelectTrigger id="file-dialog-format">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ARCHIVE_FORMATS.map((entry) => (
                <SelectItem key={entry} value={entry}>
                  .{entry}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      );
      break;
    case "pull":
      fields = (
        <div className="grid gap-3">
          <Field id="file-dialog-url" label={t("pull.url")}>
            <Input
              id="file-dialog-url"
              type="url"
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder="https://"
              maxLength={2048}
              autoFocus
            />
          </Field>
          <Field id="file-dialog-pull-name" label={t("pull.name")} hint={t("pull.nameHint")}>
            <Input
              id="file-dialog-pull-name"
              value={extra}
              onChange={(event) => setExtra(event.target.value)}
              maxLength={255}
              className="data"
            />
          </Field>
        </div>
      );
      break;
    case "delete":
      fields = (
        <ul className="data max-h-48 overflow-auto rounded-md border border-line bg-sunken px-3 py-2 text-xs text-fg-muted">
          {dialog.names.slice(0, 50).map((name) => (
            <li key={name} className="truncate">
              {name}
            </li>
          ))}
          {dialog.names.length > 50 ? <li>{t("delete.more", { count: dialog.names.length - 50 })}</li> : null}
        </ul>
      );
      break;
  }

  return (
    <DialogContent closeLabel={tc("close")}>
      <form onSubmit={submit} className="grid gap-4">
        <DialogHeader>
          <DialogTitle>{t(`${dialog.kind}.title`)}</DialogTitle>
          <DialogDescription>
            {t(`${dialog.kind}.description`, { count, name: target ?? "" })}
          </DialogDescription>
        </DialogHeader>
        {fields}
        {error ? (
          <p role="alert" className="text-xs text-negative">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            {tc("cancel")}
          </Button>
          <Button type="submit" variant={dialog.kind === "delete" ? "danger" : "primary"} disabled={busy}>
            {t(`${dialog.kind}.confirm`)}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}

function Field({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint ? <p className="text-xs text-fg-faint">{hint}</p> : null}
    </div>
  );
}
