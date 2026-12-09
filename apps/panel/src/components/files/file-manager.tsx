"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type ReactNode,
} from "react";
import Link from "next/link";
import type { Route } from "next";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { toast } from "sonner";
import {
  ArchiveIcon,
  ChevronRightIcon,
  CloudDownloadIcon,
  CopyIcon,
  DownloadIcon,
  FileIcon,
  FilePlusIcon,
  FileTextIcon,
  FolderIcon,
  FolderInputIcon,
  FolderPlusIcon,
  FolderUpIcon,
  HomeIcon,
  LockIcon,
  MoreHorizontalIcon,
  PackageOpenIcon,
  PencilIcon,
  RefreshCwIcon,
  ServerIcon,
  ShieldIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import {
  EXTRACTABLE_EXTENSIONS,
  FILE_BATCH_MAX_ITEMS,
  formatBytes,
  type DaemonFileBatch,
  type DaemonFileEntry,
  type DaemonFileJob,
  type DaemonFileList,
  type FileSftpImportRequest,
} from "@gsp/shared";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { startDownload } from "./download-button";
import { collectDropped, collectInput, type DroppedFile } from "./drop";
import { FileClient, joinPath, parentPath, type FileResponse } from "./file-client";
import { FileActionDialog, type FileDialog, type FileDialogResult } from "./file-dialogs";
import { SftpImportDialog } from "./sftp-import-dialog";
import { useFileError } from "./file-errors";
import { JobsPanel, UploadPanel } from "./transfer-panels";
import { Uploader, type UploadItem } from "./uploader";

export interface FilePermissions {
  read: boolean;
  readContent: boolean;
  create: boolean;
  update: boolean;
  delete: boolean;
  archive: boolean;
}

/** Wird nie verändert; Änderungen erzeugen immer ein neues Set. */
const EMPTY_SELECTION = new Set<string>();

/** Abfrageintervall für laufende Aufträge (Packen, Entpacken, Herunterladen) */
const JOB_POLL_MS = 1500;

function isArchive(name: string): boolean {
  const lower = name.toLowerCase();
  return EXTRACTABLE_EXTENSIONS.some((extension) => lower.endsWith(extension));
}

function sortEntries(entries: DaemonFileEntry[]): DaemonFileEntry[] {
  return [...entries].sort((a, b) => {
    const dirA = a.type === "directory" ? 0 : 1;
    const dirB = b.type === "directory" ? 0 : 1;
    return dirA - dirB || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  });
}

type MenuAction = {
  key: string;
  label: string;
  icon: ReactNode;
  run: () => void;
  destructive?: boolean;
  separatorBefore?: boolean;
};

export function FileManager({
  shortId,
  locale,
  permissions,
  uploadLimitBytes,
}: {
  shortId: string;
  locale: string;
  permissions: FilePermissions;
  uploadLimitBytes: number;
}) {
  const t = useTranslations("servers.files");
  const format = useFormatter();
  const now = useNow({ updateInterval: 30_000 });
  const errorMessage = useFileError();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const directory = searchParams.get("path") || "/";
  const client = useMemo(() => new FileClient(shortId), [shortId]);

  // Ergebnis der letzten Abfrage; gehört es nicht zum aktuellen Ordner, wird noch geladen
  const [loaded, setLoaded] = useState<{
    path: string;
    listing: DaemonFileList | null;
    error: string | null;
  } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  // Auswahl gilt nur für den Ordner, in dem sie getroffen wurde
  const [selection, setSelection] = useState<{ directory: string; names: Set<string> }>(() => ({
    directory,
    names: new Set(),
  }));
  const selected = selection.directory === directory ? selection.names : EMPTY_SELECTION;
  const setSelected = useCallback(
    (update: Set<string> | ((previous: Set<string>) => Set<string>)) => {
      setSelection((previous) => {
        const base = previous.directory === directory ? previous.names : EMPTY_SELECTION;
        return { directory, names: typeof update === "function" ? update(base) : update };
      });
    },
    [directory],
  );
  const [dialog, setDialog] = useState<FileDialog | null>(null);
  const [sftpImportOpen, setSftpImportOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [jobs, setJobs] = useState<DaemonFileJob[]>([]);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const directoryRef = useRef(directory);
  useLayoutEffect(() => {
    directoryRef.current = directory;
  }, [directory]);

  const apply = useCallback((path: string, result: FileResponse<DaemonFileList>) => {
    if (path !== directoryRef.current) {
      return;
    }
    if (result.ok) {
      setLoaded({ path, listing: result.data, error: null });
      setSelection((previous) => {
        if (previous.directory !== path) {
          return previous;
        }
        const names = new Set(result.data.entries.map((entry) => entry.name));
        return { directory: path, names: new Set([...previous.names].filter((name) => names.has(name))) };
      });
    } else {
      setLoaded({ path, listing: null, error: result.code });
    }
  }, []);

  const load = useCallback(
    (path: string) => client.list(path).then((result) => apply(path, result)),
    [apply, client],
  );

  useEffect(() => {
    let active = true;
    void client.list(directory).then((result) => {
      if (active) {
        apply(directory, result);
      }
    });
    return () => {
      active = false;
    };
  }, [apply, client, directory]);

  const uploader = useMemo(() => new Uploader(client, setUploads), [client]);

  // Nach fertigen Uploads in den aktuellen Ordner die Liste neu laden
  const finishedUploads = useRef(new Set<string>());
  useEffect(() => {
    let reload = false;
    for (const item of uploads) {
      if (item.status === "done" && !finishedUploads.current.has(item.id)) {
        finishedUploads.current.add(item.id);
        reload ||= item.directory === directory;
      }
    }
    if (reload) {
      void load(directory);
    }
  }, [uploads, directory, load]);

  // Aufträge abfragen: einmal beim Laden, danach nur solange einer läuft
  const pollJobs = useCallback(async () => {
    const result = await client.jobs();
    if (result.ok) {
      setJobs((previous) => {
        const finished = result.data.some(
          (job) =>
            job.status !== "running" && previous.find((old) => old.id === job.id)?.status === "running",
        );
        if (finished) {
          void load(directoryRef.current);
        }
        return result.data;
      });
    }
  }, [client, load]);

  useEffect(() => {
    void pollJobs();
  }, [pollJobs]);

  const running = jobs.some((job) => job.status === "running");
  useEffect(() => {
    if (!running) {
      return;
    }
    const timer = window.setInterval(() => void pollJobs(), JOB_POLL_MS);
    return () => window.clearInterval(timer);
  }, [running, pollJobs]);

  const navigate = useCallback(
    (path: string) => {
      router.push(`${pathname}?path=${encodeURIComponent(path)}` as Route);
    },
    [pathname, router],
  );

  const current = loaded?.path === directory ? loaded : null;
  const listing = current?.listing ?? null;
  const loadError = current?.error ?? null;
  const loading = current === null || refreshing;

  const entries = useMemo(() => sortEntries(listing?.entries ?? []), [listing]);
  const selectedEntries = entries.filter((entry) => selected.has(entry.name));

  const editHref = (name: string) =>
    `/servers/${shortId}/files/edit?path=${encodeURIComponent(joinPath(directory, name))}` as Route;

  const reportBatch = (
    result: FileResponse<DaemonFileBatch>,
    success: (count: number) => string,
  ): boolean => {
    if (!result.ok) {
      toast.error(errorMessage(result.code));
      return false;
    }
    const failed = result.data.results.filter((entry) => entry.error !== null);
    const done = result.data.results.length - failed.length;
    if (done > 0) {
      toast.success(success(done));
    }
    if (failed[0]?.error) {
      toast.error(t("batchFailed", { count: failed.length, message: errorMessage(failed[0].error.error) }));
    }
    return done > 0;
  };

  const download = async (name: string) => {
    const result = await client.downloadToken(joinPath(directory, name));
    if (!result.ok) {
      toast.error(errorMessage(result.code));
      return;
    }
    startDownload(result.data, name);
  };

  const startUpload = (files: DroppedFile[]) => {
    if (!permissions.create || files.length === 0) {
      return;
    }
    const tooLarge = files.filter((entry) => entry.file.size > uploadLimitBytes);
    if (tooLarge.length > 0) {
      toast.error(
        t("uploads.tooLarge", { count: tooLarge.length, limit: formatBytes(uploadLimitBytes, locale) }),
      );
    }
    uploader.add(
      files.filter((entry) => entry.file.size <= uploadLimitBytes),
      directory,
    );
  };

  const onDrop = async (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    if (!permissions.create) {
      return;
    }
    const { files, truncated } = await collectDropped(event.dataTransfer);
    if (truncated) {
      toast.warning(t("uploads.truncated", { count: files.length }));
    }
    startUpload(files);
  };

  const startSftpImport = async (request: FileSftpImportRequest) => {
    setBusy(true);
    try {
      const response = await client.sftpImport(request);
      if (!response.ok) {
        toast.error(errorMessage(response.code));
        return;
      }
      setJobs((previous) => [response.data, ...previous.filter((job) => job.id !== response.data.id)]);
      toast.success(t("messages.jobStarted"));
      setSftpImportOpen(false);
    } finally {
      setBusy(false);
    }
  };

  const submitDialog = async (result: FileDialogResult) => {
    setBusy(true);
    try {
      switch (result.kind) {
        case "folder": {
          const response = await client.createFolder(joinPath(directory, result.name));
          if (!response.ok) {
            toast.error(errorMessage(response.code));
            return;
          }
          toast.success(t("messages.folderCreated"));
          break;
        }
        case "rename": {
          const ok = reportBatch(
            await client.rename([
              { from: joinPath(directory, result.from), to: joinPath(directory, result.to) },
            ]),
            (count) => t("messages.renamed", { count }),
          );
          if (!ok) return;
          break;
        }
        case "move": {
          if (result.directory === directory) {
            setDialog(null);
            return;
          }
          const ok = reportBatch(
            await client.rename(
              result.names.map((name) => ({
                from: joinPath(directory, name),
                to: joinPath(result.directory, name),
              })),
            ),
            (count) => t("messages.moved", { count }),
          );
          if (!ok) return;
          break;
        }
        case "copy": {
          const response = await client.copy(
            joinPath(directory, result.name),
            joinPath(directory, result.target),
          );
          if (!response.ok) {
            toast.error(errorMessage(response.code));
            return;
          }
          toast.success(t("messages.copied"));
          break;
        }
        case "chmod": {
          const ok = reportBatch(
            await client.chmod(
              result.names.map((name) => ({ path: joinPath(directory, name), mode: result.mode })),
            ),
            (count) => t("messages.chmod", { count }),
          );
          if (!ok) return;
          break;
        }
        case "delete": {
          const ok = reportBatch(
            await client.delete(result.names.map((name) => joinPath(directory, name))),
            (count) => t("messages.deleted", { count }),
          );
          if (!ok) return;
          break;
        }
        case "compress":
        case "decompress":
        case "pull": {
          const response =
            result.kind === "compress"
              ? await client.compress(directory, result.names, result.format)
              : result.kind === "decompress"
                ? await client.decompress(joinPath(directory, result.name), result.directory)
                : await client.pull(result.url, directory, result.name);
          if (!response.ok) {
            toast.error(errorMessage(response.code));
            return;
          }
          setJobs((previous) => [response.data, ...previous.filter((job) => job.id !== response.data.id)]);
          toast.success(t("messages.jobStarted"));
          break;
        }
      }
      setDialog(null);
      setSelected(new Set());
      await load(directory);
    } finally {
      setBusy(false);
    }
  };

  const actionsFor = (entry: DaemonFileEntry): MenuAction[] => {
    const actions: MenuAction[] = [];
    if (entry.denied) {
      return actions;
    }
    const isFile = entry.type === "file";
    if (entry.type === "directory") {
      actions.push({
        key: "open",
        label: t("actions.open"),
        icon: <FolderIcon />,
        run: () => navigate(joinPath(directory, entry.name)),
      });
    } else if (isFile && permissions.readContent) {
      actions.push({
        key: "edit",
        label: permissions.update ? t("actions.edit") : t("actions.view"),
        icon: <FileTextIcon />,
        run: () => router.push(editHref(entry.name)),
      });
    }
    if (permissions.update) {
      actions.push(
        {
          key: "rename",
          label: t("actions.rename"),
          icon: <PencilIcon />,
          run: () => setDialog({ kind: "rename", entry }),
        },
        {
          key: "move",
          label: t("actions.move"),
          icon: <FolderInputIcon />,
          run: () => setDialog({ kind: "move", names: [entry.name] }),
        },
      );
    }
    if (permissions.create && isFile) {
      actions.push({
        key: "copy",
        label: t("actions.copy"),
        icon: <CopyIcon />,
        run: () => setDialog({ kind: "copy", entry }),
      });
    }
    if (permissions.update) {
      actions.push({
        key: "chmod",
        label: t("actions.chmod"),
        icon: <ShieldIcon />,
        run: () => setDialog({ kind: "chmod", entries: [entry] }),
      });
    }
    if (permissions.archive) {
      actions.push({
        key: "compress",
        label: t("actions.compress"),
        icon: <ArchiveIcon />,
        separatorBefore: true,
        run: () => setDialog({ kind: "compress", names: [entry.name] }),
      });
      if (isFile && isArchive(entry.name)) {
        actions.push({
          key: "decompress",
          label: t("actions.decompress"),
          icon: <PackageOpenIcon />,
          run: () => setDialog({ kind: "decompress", entry }),
        });
      }
    }
    if (isFile && permissions.readContent) {
      actions.push({
        key: "download",
        label: t("actions.download"),
        icon: <DownloadIcon />,
        run: () => void download(entry.name),
      });
    }
    if (permissions.delete) {
      actions.push({
        key: "delete",
        label: t("actions.delete"),
        icon: <Trash2Icon />,
        destructive: true,
        separatorBefore: true,
        run: () => setDialog({ kind: "delete", names: [entry.name] }),
      });
    }
    return actions;
  };

  const toggle = (name: string, checked: boolean) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (checked) {
        next.add(name);
      } else {
        next.delete(name);
      }
      return next;
    });
  };
  const selectable = entries.filter((entry) => !entry.denied);
  const allSelected = selectable.length > 0 && selectable.every((entry) => selected.has(entry.name));

  const segments = directory.split("/").filter(Boolean);
  const selectedNames = selectedEntries.map((entry) => entry.name).slice(0, FILE_BATCH_MAX_ITEMS);

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <nav
          aria-label={t("breadcrumbs")}
          className="flex min-w-0 flex-1 flex-wrap items-center gap-1 text-sm"
        >
          <button
            type="button"
            onClick={() => navigate("/")}
            className="flex items-center gap-1.5 rounded px-1.5 py-1 text-fg-muted hover:bg-surface-hover hover:text-fg"
          >
            <HomeIcon className="size-3.5" aria-hidden />
            <span className="data">/home/container</span>
          </button>
          {segments.map((segment, index) => {
            const path = `/${segments.slice(0, index + 1).join("/")}`;
            const last = index === segments.length - 1;
            return (
              <span key={path} className="flex min-w-0 items-center gap-1">
                <ChevronRightIcon className="size-3.5 shrink-0 text-fg-faint" aria-hidden />
                {last ? (
                  <span className="data truncate px-1.5 py-1 text-fg" aria-current="page">
                    {segment}
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => navigate(path)}
                    className="data truncate rounded px-1.5 py-1 text-fg-muted hover:bg-surface-hover hover:text-fg"
                  >
                    {segment}
                  </button>
                )}
              </span>
            );
          })}
        </nav>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => {
            setRefreshing(true);
            void load(directory).finally(() => setRefreshing(false));
          }}
          aria-label={t("refresh")}
        >
          <RefreshCwIcon className={cn(loading && "animate-spin")} />
        </Button>
        {permissions.create ? (
          <>
            <Button variant="secondary" size="sm" onClick={() => setDialog({ kind: "folder" })}>
              <FolderPlusIcon />
              {t("newFolder")}
            </Button>
            <Button variant="secondary" size="sm" asChild>
              <Link href={`/servers/${shortId}/files/edit?dir=${encodeURIComponent(directory)}` as Route}>
                <FilePlusIcon />
                {t("newFile")}
              </Link>
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setDialog({ kind: "pull" })}>
              <CloudDownloadIcon />
              {t("pull")}
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setSftpImportOpen(true)}>
              <ServerIcon />
              {t("sftpImport")}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="primary" size="sm">
                  <UploadIcon />
                  {t("upload")}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => fileInput.current?.click()}>
                  <FileIcon />
                  {t("uploadFiles")}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => folderInput.current?.click()}>
                  <FolderUpIcon />
                  {t("uploadFolder")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              onChange={(event) => {
                if (event.target.files) startUpload(collectInput(event.target.files));
                event.target.value = "";
              }}
            />
            <input
              ref={folderInput}
              type="file"
              multiple
              hidden
              {...{ webkitdirectory: "" }}
              onChange={(event) => {
                if (event.target.files) startUpload(collectInput(event.target.files));
                event.target.value = "";
              }}
            />
          </>
        ) : null}
      </div>

      {selectedEntries.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-accent/30 bg-accent/10 px-3 py-2 text-sm">
          <span className="mr-auto text-accent">{t("selected", { count: selectedEntries.length })}</span>
          {permissions.update ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setDialog({ kind: "move", names: selectedNames })}
            >
              <FolderInputIcon />
              {t("actions.move")}
            </Button>
          ) : null}
          {permissions.update ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                setDialog({ kind: "chmod", entries: selectedEntries.slice(0, FILE_BATCH_MAX_ITEMS) })
              }
            >
              <ShieldIcon />
              {t("actions.chmod")}
            </Button>
          ) : null}
          {permissions.archive ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setDialog({ kind: "compress", names: selectedNames })}
            >
              <ArchiveIcon />
              {t("actions.compress")}
            </Button>
          ) : null}
          {permissions.delete ? (
            <Button
              variant="danger"
              size="sm"
              onClick={() => setDialog({ kind: "delete", names: selectedNames })}
            >
              <Trash2Icon />
              {t("actions.delete")}
            </Button>
          ) : null}
          <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>
            {t("clearSelection")}
          </Button>
        </div>
      ) : null}

      <Card
        className={cn("relative overflow-hidden", dragging && "ring-2 ring-accent-fill")}
        onDragOver={(event) => {
          if (permissions.create && event.dataTransfer.types.includes("Files")) {
            event.preventDefault();
            setDragging(true);
          }
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setDragging(false);
          }
        }}
        onDrop={(event) => void onDrop(event)}
      >
        {dragging ? (
          <div className="bg-base/80 pointer-events-none absolute inset-0 z-10 flex items-center justify-center text-sm text-accent">
            <UploadIcon className="mr-2 size-4" aria-hidden />
            {t("dropHere", { directory })}
          </div>
        ) : null}
        {loadError ? (
          <div className="p-4">
            <Notice tone="warning">
              {errorMessage(loadError)}{" "}
              {directory !== "/" ? (
                <Button variant="link" size="sm" onClick={() => navigate(parentPath(directory))}>
                  {t("up")}
                </Button>
              ) : null}
            </Notice>
          </div>
        ) : !listing ? (
          <div className="grid gap-2 p-4">
            {Array.from({ length: 6 }, (_, index) => (
              <Skeleton key={index} className="h-8" />
            ))}
          </div>
        ) : entries.length === 0 ? (
          <EmptyState
            icon={FolderIcon}
            title={t("empty")}
            description={permissions.create ? t("emptyUpload") : undefined}
          />
        ) : (
          <div role="table" aria-label={t("tableLabel")} className="text-sm">
            <div role="rowgroup">
              <div
                role="row"
                className="grid grid-cols-[2rem_minmax(0,1fr)_2.5rem] items-center gap-3 border-b border-line px-4 py-2 text-xs text-fg-faint sm:grid-cols-[2rem_minmax(0,1fr)_6rem_10rem_4rem_2.5rem]"
              >
                <span role="columnheader">
                  <Checkbox
                    checked={allSelected ? true : selected.size > 0 ? "indeterminate" : false}
                    onCheckedChange={(checked) =>
                      setSelected(
                        checked === true ? new Set(selectable.map((entry) => entry.name)) : new Set(),
                      )
                    }
                    aria-label={t("selectAll")}
                  />
                </span>
                <span role="columnheader">{t("columns.name")}</span>
                <span role="columnheader" className="hidden text-right sm:block">
                  {t("columns.size")}
                </span>
                <span role="columnheader" className="hidden sm:block">
                  {t("columns.modified")}
                </span>
                <span role="columnheader" className="hidden sm:block">
                  {t("columns.permissions")}
                </span>
                <span role="columnheader">
                  <span className="sr-only">{t("columns.actions")}</span>
                </span>
              </div>
            </div>
            <div role="rowgroup" className="divide-y divide-line">
              {directory !== "/" ? (
                <div
                  role="row"
                  className="grid grid-cols-[2rem_minmax(0,1fr)] items-center gap-3 px-4 py-1.5"
                >
                  <span role="cell" />
                  <span role="cell">
                    <button
                      type="button"
                      onClick={() => navigate(parentPath(directory))}
                      className="data flex items-center gap-2 text-fg-muted hover:text-fg"
                    >
                      <FolderIcon className="size-4 text-fg-faint" aria-hidden />
                      ..
                    </button>
                  </span>
                </div>
              ) : null}
              {entries.map((entry) => {
                const actions = actionsFor(entry);
                const openable =
                  entry.type === "directory" || (entry.type === "file" && permissions.readContent);
                const Icon = entry.denied
                  ? LockIcon
                  : entry.type === "directory"
                    ? FolderIcon
                    : isArchive(entry.name)
                      ? ArchiveIcon
                      : FileIcon;
                const row = (
                  <div
                    role="row"
                    aria-selected={selected.has(entry.name)}
                    className={cn(
                      "grid grid-cols-[2rem_minmax(0,1fr)_2.5rem] items-center gap-3 px-4 py-1.5 hover:bg-surface-hover/60 sm:grid-cols-[2rem_minmax(0,1fr)_6rem_10rem_4rem_2.5rem]",
                      selected.has(entry.name) && "bg-accent/8",
                      entry.denied && "opacity-60",
                    )}
                  >
                    <span role="cell">
                      <Checkbox
                        checked={selected.has(entry.name)}
                        disabled={entry.denied}
                        onCheckedChange={(checked) => toggle(entry.name, checked === true)}
                        aria-label={t("select", { name: entry.name })}
                      />
                    </span>
                    <span role="cell" className="min-w-0">
                      {openable && !entry.denied ? (
                        entry.type === "directory" ? (
                          <button
                            type="button"
                            onClick={() => navigate(joinPath(directory, entry.name))}
                            className="flex max-w-full items-center gap-2 text-left text-fg hover:text-accent"
                          >
                            <Icon className="size-4 shrink-0 text-accent" aria-hidden />
                            <span className="data truncate">{entry.name}</span>
                          </button>
                        ) : (
                          <Link
                            href={editHref(entry.name)}
                            className="flex max-w-full items-center gap-2 text-fg hover:text-accent"
                          >
                            <Icon className="size-4 shrink-0 text-fg-faint" aria-hidden />
                            <span className="data truncate">{entry.name}</span>
                          </Link>
                        )
                      ) : (
                        <span
                          className="flex items-center gap-2 text-fg-muted"
                          title={entry.denied ? t("denied") : undefined}
                        >
                          <Icon className="size-4 shrink-0 text-fg-faint" aria-hidden />
                          <span className="data truncate">{entry.name}</span>
                          {entry.symlink ? (
                            <span className="text-xs text-fg-faint">{t("symlink")}</span>
                          ) : null}
                        </span>
                      )}
                    </span>
                    <span role="cell" className="data hidden text-right text-xs text-fg-muted sm:block">
                      {entry.type === "directory" ? "–" : formatBytes(entry.size, locale)}
                    </span>
                    <span role="cell" className="hidden text-xs text-fg-muted sm:block">
                      <time
                        dateTime={entry.modifiedAt}
                        title={format.dateTime(new Date(entry.modifiedAt), {
                          dateStyle: "medium",
                          timeStyle: "medium",
                        })}
                      >
                        {format.relativeTime(
                          new Date(Math.min(Date.parse(entry.modifiedAt), now.getTime())),
                          now,
                        )}
                      </time>
                    </span>
                    <span
                      role="cell"
                      className="data hidden text-xs text-fg-faint sm:block"
                      title={entry.mode}
                    >
                      {entry.permissions}
                    </span>
                    <span role="cell" className="text-right">
                      {actions.length > 0 ? (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label={t("actionsFor", { name: entry.name })}
                            >
                              <MoreHorizontalIcon />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            {actions.map((action, index) => (
                              <MenuEntry
                                key={action.key}
                                action={action}
                                first={index === 0}
                                kind="dropdown"
                              />
                            ))}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      ) : null}
                    </span>
                  </div>
                );
                return actions.length > 0 ? (
                  <ContextMenu key={entry.name}>
                    <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
                    <ContextMenuContent>
                      {actions.map((action, index) => (
                        <MenuEntry key={action.key} action={action} first={index === 0} kind="context" />
                      ))}
                    </ContextMenuContent>
                  </ContextMenu>
                ) : (
                  <div key={entry.name}>{row}</div>
                );
              })}
            </div>
            {listing.truncated ? (
              <p className="border-t border-line px-4 py-2 text-xs text-warning">{t("truncated")}</p>
            ) : null}
          </div>
        )}
      </Card>

      <UploadPanel
        items={uploads}
        locale={locale}
        onCancel={(id) => uploader.cancel(id)}
        onRetry={(id) => uploader.retry(id)}
        onClear={() => uploader.clearFinished()}
      />
      <JobsPanel
        jobs={jobs}
        locale={locale}
        canCancel={permissions.archive || permissions.create}
        onCancel={(id) => {
          void client.cancelJob(id).then((result) => {
            if (!result.ok) {
              toast.error(errorMessage(result.code));
            }
            void pollJobs();
          });
        }}
      />

      <SftpImportDialog
        key={sftpImportOpen ? "open" : "closed"}
        open={sftpImportOpen}
        directory={directory}
        busy={busy}
        onClose={() => setSftpImportOpen(false)}
        onSubmit={(request) => void startSftpImport(request)}
      />

      <FileActionDialog
        dialog={dialog}
        directory={directory}
        busy={busy}
        onClose={() => setDialog(null)}
        onSubmit={(result) => void submitDialog(result)}
      />
    </div>
  );
}

function MenuEntry({
  action,
  first,
  kind,
}: {
  action: MenuAction;
  first: boolean;
  kind: "dropdown" | "context";
}) {
  const separator = action.separatorBefore === true && !first;
  if (kind === "dropdown") {
    return (
      <>
        {separator ? <DropdownMenuSeparator /> : null}
        <DropdownMenuItem destructive={action.destructive} onSelect={action.run}>
          {action.icon}
          {action.label}
        </DropdownMenuItem>
      </>
    );
  }
  return (
    <>
      {separator ? <ContextMenuSeparator /> : null}
      <ContextMenuItem destructive={action.destructive} onSelect={action.run}>
        {action.icon}
        {action.label}
      </ContextMenuItem>
    </>
  );
}
