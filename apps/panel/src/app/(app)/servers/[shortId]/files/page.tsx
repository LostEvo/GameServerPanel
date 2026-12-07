import { Suspense } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { FileManager } from "@/components/files/file-manager";
import { SftpCard } from "@/components/files/sftp-card";
import { canServer, requireServerAccess } from "@/server/auth/server-access";
import { db } from "@/server/db";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("servers.files");
  return { title: t("title") };
}

export default async function ServerFilesPage({ params }: { params: Promise<{ shortId: string }> }) {
  const { shortId } = await params;
  const access = await requireServerAccess(shortId);
  if (!canServer(access, "file.read")) {
    notFound();
  }
  const [locale, server] = await Promise.all([
    getLocale(),
    db().server.findUnique({
      where: { id: access.server.id },
      select: { node: { select: { fqdn: true, sftpPort: true, uploadSizeMb: true } } },
    }),
  ]);
  if (!server) {
    notFound();
  }
  return (
    <div className="grid gap-5">
      <Suspense>
        <FileManager
          shortId={access.server.shortId}
          locale={locale}
          uploadLimitBytes={server.node.uploadSizeMb * 1024 * 1024}
          permissions={{
            read: true,
            readContent: canServer(access, "file.read-content"),
            create: canServer(access, "file.create"),
            update: canServer(access, "file.update"),
            delete: canServer(access, "file.delete"),
            archive: canServer(access, "file.archive"),
          }}
        />
      </Suspense>
      {canServer(access, "file.sftp") ? (
        <SftpCard
          host={server.node.fqdn}
          port={server.node.sftpPort}
          username={`${access.current.user.username}.${access.server.shortId}`}
        />
      ) : null}
    </div>
  );
}
