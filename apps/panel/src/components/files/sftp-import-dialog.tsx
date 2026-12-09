"use client";

import { useState, type SyntheticEvent } from "react";
import { useTranslations } from "next-intl";
import { PUFFERPANEL_SFTP_PORT, type FileSftpImportRequest } from "@gsp/shared";
import { Button } from "@/components/ui/button";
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
import { Notice } from "@/components/ui/notice";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

/** Woher die Dateien kommen; bestimmt Port und Aufbau des Benutzernamens. */
const PRESETS = ["generic", "pufferpanel", "wings"] as const;
type Preset = (typeof PRESETS)[number];

const DEFAULT_PORT: Record<Preset, number> = { generic: 22, pufferpanel: PUFFERPANEL_SFTP_PORT, wings: 2022 };

const HOST_KEY = /^SHA256:[A-Za-z0-9+/]{43}=?$/;

/**
 * Holt einen Ordner von einem anderen Server per SFTP in den aktuellen Ordner: aus PufferPanel
 * (Benutzer "E-Mail#Server-ID"), aus Pterodactyl/Pelican über Wings (Benutzer "Name.Server-ID") oder von
 * einem beliebigen Server. Die Zugangsdaten gehen nur an den Daemon.
 */
export function SftpImportDialog({
  open,
  directory,
  busy,
  onClose,
  onSubmit,
}: {
  open: boolean;
  directory: string;
  busy: boolean;
  onClose: () => void;
  onSubmit: (request: FileSftpImportRequest) => void;
}) {
  const t = useTranslations("servers.files.dialogs.sftpImport");
  const tc = useTranslations("common");
  const [preset, setPreset] = useState<Preset>("pufferpanel");
  const [host, setHost] = useState("");
  const [port, setPort] = useState(String(DEFAULT_PORT.pufferpanel));
  const [user, setUser] = useState("");
  const [serverId, setServerId] = useState("");
  const [auth, setAuth] = useState<"password" | "key">("password");
  const [password, setPassword] = useState("");
  const [privateKey, setPrivateKey] = useState("");
  const [path, setPath] = useState("/");
  const [hostKey, setHostKey] = useState("");
  const [error, setError] = useState<string | null>(null);

  function choosePreset(next: Preset) {
    setPreset(next);
    setPort(String(DEFAULT_PORT[next]));
    setPath(next === "generic" ? "" : "/");
    setError(null);
  }

  function username(): string {
    if (preset === "pufferpanel") {
      return `${user.trim()}#${serverId.trim()}`;
    }
    if (preset === "wings") {
      return `${user.trim()}.${serverId.trim()}`;
    }
    return user.trim();
  }

  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    setError(null);
    const portNumber = Number(port);
    if (!/^[A-Za-z0-9._:-]{1,253}$/.test(host.trim())) {
      setError(t("errors.host"));
      return;
    }
    if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65_535) {
      setError(t("errors.port"));
      return;
    }
    if (user.trim() === "" || (preset !== "generic" && serverId.trim() === "")) {
      setError(t("errors.user"));
      return;
    }
    if (auth === "password" ? password === "" : privateKey.trim() === "") {
      setError(t("errors.secret"));
      return;
    }
    if (hostKey.trim() !== "" && !HOST_KEY.test(hostKey.trim())) {
      setError(t("errors.hostKey"));
      return;
    }
    onSubmit({
      host: host.trim(),
      port: portNumber,
      username: username(),
      password: auth === "password" ? password : "",
      privateKey: auth === "key" ? privateKey.trim() + "\n" : "",
      path: path.trim(),
      hostKey: hostKey.trim(),
      directory,
    });
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (next || busy ? undefined : onClose())}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto" closeLabel={tc("close")}>
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{t("title")}</DialogTitle>
            <DialogDescription>{t("description", { directory })}</DialogDescription>
          </DialogHeader>

          <div className="space-y-1.5">
            <Label htmlFor="sftp-preset">{t("preset")}</Label>
            <Select value={preset} onValueChange={(value) => choosePreset(value as Preset)}>
              <SelectTrigger id="sftp-preset">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PRESETS.map((entry) => (
                  <SelectItem key={entry} value={entry}>
                    {t(`presets.${entry}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-fg-faint">{t(`presetHints.${preset}`)}</p>
          </div>

          <div className="grid grid-cols-[1fr_7rem] gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="sftp-host">{t("host")}</Label>
              <Input
                id="sftp-host"
                value={host}
                onChange={(event) => setHost(event.target.value)}
                placeholder="panel.example.com"
                maxLength={253}
                autoFocus
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sftp-port">{t("port")}</Label>
              <Input
                id="sftp-port"
                inputMode="numeric"
                value={port}
                onChange={(event) => setPort(event.target.value)}
                maxLength={5}
              />
            </div>
          </div>

          <div className={preset === "generic" ? "grid gap-3" : "grid gap-3 sm:grid-cols-2"}>
            <div className="space-y-1.5">
              <Label htmlFor="sftp-user">{t(`userLabel.${preset}`)}</Label>
              <Input
                id="sftp-user"
                value={user}
                onChange={(event) => setUser(event.target.value)}
                autoComplete="off"
                maxLength={200}
              />
            </div>
            {preset === "generic" ? null : (
              <div className="space-y-1.5">
                <Label htmlFor="sftp-server-id">{t("serverId")}</Label>
                <Input
                  id="sftp-server-id"
                  value={serverId}
                  onChange={(event) => setServerId(event.target.value)}
                  placeholder={preset === "pufferpanel" ? "a1b2c3d4" : "1a7c3e9b"}
                  autoComplete="off"
                  maxLength={64}
                />
              </div>
            )}
          </div>
          {preset !== "generic" && user.trim() !== "" && serverId.trim() !== "" ? (
            <p className="-mt-2 text-xs text-fg-faint">
              {t("usernamePreview")} <span className="data text-fg-muted">{username()}</span>
            </p>
          ) : null}

          <div className="space-y-1.5">
            <Label htmlFor="sftp-auth">{t("auth")}</Label>
            <Select value={auth} onValueChange={(value) => setAuth(value as "password" | "key")}>
              <SelectTrigger id="sftp-auth">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="password">{t("authPassword")}</SelectItem>
                <SelectItem value="key">{t("authKey")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {auth === "password" ? (
            <div className="space-y-1.5">
              <Label htmlFor="sftp-password">{t("password")}</Label>
              <Input
                id="sftp-password"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="off"
                maxLength={1024}
              />
            </div>
          ) : (
            <div className="space-y-1.5">
              <Label htmlFor="sftp-key">{t("privateKey")}</Label>
              <Textarea
                id="sftp-key"
                value={privateKey}
                onChange={(event) => setPrivateKey(event.target.value)}
                placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                className="data min-h-28 text-xs"
                spellCheck={false}
                maxLength={16_000}
              />
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="sftp-path">{t("path")}</Label>
            <Input
              id="sftp-path"
              value={path}
              onChange={(event) => setPath(event.target.value)}
              placeholder={t("pathPlaceholder")}
              maxLength={4096}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="sftp-host-key">{t("hostKey")}</Label>
            <Input
              id="sftp-host-key"
              value={hostKey}
              onChange={(event) => setHostKey(event.target.value)}
              placeholder="SHA256:…"
              className="data"
              maxLength={60}
            />
            <p className="text-xs text-fg-faint">{t("hostKeyHint")}</p>
          </div>

          <Notice tone="info" title={t("overwrite")} />
          {error ? (
            <p role="alert" className="text-sm text-negative">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
              {t("cancel")}
            </Button>
            <Button type="submit" variant="primary" disabled={busy}>
              {t("confirm")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
