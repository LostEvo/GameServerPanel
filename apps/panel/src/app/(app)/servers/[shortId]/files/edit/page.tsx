import type { Metadata } from "next";
import Link from "next/link";
import type { Route } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ArrowLeftIcon } from "lucide-react";
import { filePathSchema } from "@gsp/shared";
import { DownloadButton } from "@/components/files/download-button";
import { FileEditor } from "@/components/files/file-editor";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { canServer, requireServerAccess } from "@/server/auth/server-access";
import { readFile } from "@/server/services/files";

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<{ path?: string }>;
}): Promise<Metadata> {
  const [{ path }, t] = await Promise.all([searchParams, getTranslations("servers.files.editor")]);
  const name = path?.split("/").filter(Boolean).at(-1);
  return { title: name ?? t("newTitle") };
}

function parent(path: string): string {
  const index = path.lastIndexOf("/");
  return index <= 0 ? "/" : path.slice(0, index);
}

/** /files/edit?path=… bearbeitet eine Datei, /files/edit?dir=… legt eine neue an. */
export default async function ServerFileEditPage({
  params,
  searchParams,
}: {
  params: Promise<{ shortId: string }>;
  searchParams: Promise<{ path?: string; dir?: string }>;
}) {
  const [{ shortId }, query] = await Promise.all([params, searchParams]);
  const access = await requireServerAccess(shortId);
  const t = await getTranslations("servers.files");

  if (query.path === undefined) {
    const directory = filePathSchema.safeParse(query.dir ?? "/");
    if (!directory.success || !canServer(access, "file.create")) {
      notFound();
    }
    return (
      <FileEditor
        shortId={access.server.shortId}
        directory={directory.data}
        path={null}
        initialContent=""
        canSave
      />
    );
  }

  const path = filePathSchema.safeParse(query.path);
  if (!path.success || path.data === "/" || !canServer(access, "file.read-content")) {
    notFound();
  }
  const directory = parent(path.data);
  const backHref = `/servers/${access.server.shortId}/files?path=${encodeURIComponent(directory)}` as Route;
  const result = await readFile(access, path.data);
  if (!result.ok) {
    if (result.error === "not_found") {
      notFound();
    }
    const code =
      result.error === "daemon"
        ? (result.failure.code ?? "daemon_unreachable")
        : result.error === "suspended"
          ? "server_suspended"
          : "server_importing";
    const binary = code === "file_binary" || code === "file_too_large";
    return (
      <div className="grid max-w-2xl gap-4">
        <Button variant="ghost" size="sm" asChild className="justify-self-start">
          <Link href={backHref}>
            <ArrowLeftIcon />
            {t("editor.back")}
          </Link>
        </Button>
        <Notice tone={binary ? "info" : "warning"}>
          <span className="data block break-all text-fg">{path.data}</span>
          {t.has(`errors.${code}` as "errors.unknown")
            ? t(`errors.${code}` as "errors.network")
            : t("errors.unknown", { code })}
        </Notice>
        {binary ? <DownloadButton shortId={access.server.shortId} path={path.data} /> : null}
      </div>
    );
  }
  return (
    <FileEditor
      shortId={access.server.shortId}
      directory={directory}
      path={path.data}
      initialContent={result.data.content}
      canSave={canServer(access, "file.update")}
    />
  );
}
