"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import {
  ArrowDownToLineIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  SearchIcon,
  SendHorizontalIcon,
} from "lucide-react";
import type { PowerAction } from "@gsp/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { StatusDot } from "@/components/ui/status-dot";
import { browseHistory, loadCommandHistory, rememberCommand } from "@/lib/command-history";
import {
  browserSocket,
  ConsoleSocket,
  DIAGNOSE_AFTER_ATTEMPTS,
  INITIAL_SNAPSHOT,
  requestTicket,
  type SocketSnapshot,
} from "@/lib/console-socket";
import { diagnoseConsoleConnection } from "@/lib/console-diagnosis";
import type { ServerStateResponse } from "@/lib/server-state";
import { LiveStats, type ServerLimits } from "./live-stats";
import { LiveStatus } from "./live-status";
import { ServerTerminal, TerminalSink, type TerminalSearch } from "./server-terminal";

const KNOWN_ERRORS = [
  "forbidden",
  "invalid_command",
  "rate_limited",
  "command_failed",
  "server_not_running",
  "server_installing",
  "server_suspended",
  "server_importing",
  "server_transferring",
] as const;
type KnownError = (typeof KNOWN_ERRORS)[number];

function isKnownError(code: string): code is KnownError {
  return (KNOWN_ERRORS as readonly string[]).includes(code);
}

const NO_POWER: Record<PowerAction, boolean> = { start: false, stop: false, restart: false, kill: false };

function safeStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function useConsoleSocket(shortId: string, sink: TerminalSink) {
  const [snapshot, setSnapshot] = useState<SocketSnapshot>(INITIAL_SNAPSHOT);
  const [client] = useState(
    () =>
      new ConsoleSocket(
        {
          fetchTicket: () => requestTicket(shortId),
          createSocket: browserSocket,
          diagnose: (url) => diagnoseConsoleConnection(url, { page: window.location }),
        },
        {
          onHistory: (install, console) => {
            sink.reset();
            sink.write("install", install);
            sink.write("console", console);
          },
          onLines: (kind, lines) => {
            sink.write(kind, lines);
          },
          onSnapshot: setSnapshot,
        },
      ),
  );
  useEffect(() => {
    client.start();
    return () => {
      client.stop();
    };
  }, [client]);
  return { snapshot, send: (command: string) => client.send(command) };
}

function ConnectionBadge({ snapshot }: { snapshot: SocketSnapshot }) {
  const t = useTranslations("servers.console.connection");
  const tone =
    snapshot.connection === "open" ? "positive" : snapshot.connection === "closed" ? "negative" : "warning";
  return (
    <Badge tone={tone}>
      <StatusDot
        tone={tone}
        pulse={snapshot.connection === "connecting" || snapshot.connection === "reconnecting"}
      />
      {t(snapshot.connection)}
    </Badge>
  );
}

/** Eingabe mit Verlauf (Pfeil hoch/runter), gespeichert pro Server im Browser. */
function CommandInput({
  shortId,
  disabled,
  hint,
  onSend,
}: {
  shortId: string;
  disabled: boolean;
  hint: string | null;
  onSend: (command: string) => boolean;
}) {
  const t = useTranslations("servers.console");
  const [value, setValue] = useState("");
  // Nur im Browser vorhanden; auf dem Server ergibt safeStorage null und der Verlauf ist leer.
  // Der Verlauf erscheint nicht im HTML, daher entsteht beim Hydrieren kein Unterschied.
  const [history, setHistory] = useState<string[]>(() => loadCommandHistory(safeStorage(), shortId));
  const [position, setPosition] = useState(() => history.length);
  const draft = useRef("");

  const submit = (event: { preventDefault: () => void }) => {
    event.preventDefault();
    const command = value.trim();
    if (command === "") {
      return;
    }
    if (!onSend(command)) {
      toast.error(t("notConnected"));
      return;
    }
    const next = rememberCommand(safeStorage(), shortId, history, command);
    setHistory(next);
    setPosition(next.length);
    draft.current = "";
    setValue("");
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") {
      return;
    }
    event.preventDefault();
    if (position === history.length) {
      draft.current = value;
    }
    const next = browseHistory(history, position, event.key === "ArrowUp" ? "up" : "down", draft.current);
    setPosition(next.position);
    setValue(next.value);
  };

  return (
    <form onSubmit={submit} className="grid gap-1.5">
      <div className="flex gap-2">
        <label htmlFor="console-command" className="sr-only">
          {t("command")}
        </label>
        <div className="relative flex-1">
          <span
            className="data pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-accent"
            aria-hidden
          >
            &gt;
          </span>
          <Input
            id="console-command"
            value={value}
            onChange={(event) => {
              setValue(event.target.value);
              setPosition(history.length);
            }}
            onKeyDown={onKeyDown}
            disabled={disabled}
            maxLength={4000}
            autoComplete="off"
            spellCheck={false}
            placeholder={t("placeholder")}
            aria-describedby={hint ? "console-command-hint" : undefined}
            className="data pl-7"
          />
        </div>
        <Button type="submit" variant="primary" disabled={disabled || value.trim() === ""}>
          <SendHorizontalIcon />
          {t("send")}
        </Button>
      </div>
      {hint ? (
        <p id="console-command-hint" className="text-xs text-fg-faint">
          {hint}
        </p>
      ) : (
        <p className="text-xs text-fg-faint">{t("historyHint")}</p>
      )}
    </form>
  );
}

function TerminalSearchBar({ search }: { search: TerminalSearch | null }) {
  const t = useTranslations("servers.console");
  const [term, setTerm] = useState("");
  const [missing, setMissing] = useState(false);
  const run = (direction: "next" | "previous") => {
    if (search && term !== "") {
      setMissing(!search.find(term, direction));
    }
  };
  return (
    <div className="flex items-center gap-1" role="search">
      <div className="relative">
        <SearchIcon
          className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-fg-faint"
          aria-hidden
        />
        <Input
          value={term}
          onChange={(event) => {
            setTerm(event.target.value);
            setMissing(false);
            if (event.target.value === "") {
              search?.clear();
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              run(event.shiftKey ? "previous" : "next");
            }
          }}
          placeholder={t("search")}
          aria-label={t("search")}
          aria-invalid={missing || undefined}
          className="h-8 w-44 pl-8 text-xs"
          disabled={!search}
        />
      </div>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={t("previous")}
        onClick={() => run("previous")}
        disabled={!search}
      >
        <ChevronUpIcon />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={t("next")}
        onClick={() => run("next")}
        disabled={!search}
      >
        <ChevronDownIcon />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={t("scrollToBottom")}
        onClick={() => search?.scrollToBottom()}
        disabled={!search}
      >
        <ArrowDownToLineIcon />
      </Button>
      {missing ? (
        <span className="text-xs text-fg-faint" role="status">
          {t("noMatch")}
        </span>
      ) : null}
    </div>
  );
}

/**
 * Server-Ansicht live: Status mit Power-Knöpfen, Live-Werte und Konsole. Alle drei hängen an einer
 * WebSocket-Verbindung direkt zum Daemon.
 */
export function ServerLive({
  shortId,
  initial,
  permitted,
  limits,
  canReadConsole,
  canWriteConsole,
}: {
  shortId: string;
  initial: ServerStateResponse;
  permitted: Record<PowerAction, boolean>;
  limits: ServerLimits;
  canReadConsole: boolean;
  canWriteConsole: boolean;
}) {
  const t = useTranslations("servers.console");
  const sink = useMemo(() => new TerminalSink(), []);
  const { snapshot, send } = useConsoleSocket(shortId, sink);
  const [search, setSearch] = useState<TerminalSearch | null>(null);

  const status = snapshot.status;
  const statusKey = status
    ? `${status.state}:${String(status.installing)}:${String(status.suspended)}:${status.crashes}`
    : "none";

  const lastError = snapshot.error;
  const tErrors = useTranslations("servers.console.errors");
  useEffect(() => {
    if (lastError) {
      toast.error(isKnownError(lastError.code) ? tErrors(lastError.code) : lastError.message);
    }
  }, [lastError, tErrors]);

  // Ohne Zugriff (oder bei gelöschtem Server) würden Power-Aktionen ohnehin abgelehnt
  const lostAccess =
    snapshot.closedReason === "not_found" ||
    snapshot.closedReason === "deleted" ||
    snapshot.closedReason === "signed_out";
  const writable = canWriteConsole && snapshot.permissions.includes("control.console.write");
  const running = status !== null && status.state !== "offline" && !status.installing;
  let hint: string | null = null;
  if (snapshot.connection !== "open") {
    hint = t("notConnected");
  } else if (!running) {
    hint = t("notRunning");
  }

  return (
    <div className="grid gap-5">
      <LiveStatus
        shortId={shortId}
        initial={initial}
        permitted={lostAccess ? NO_POWER : permitted}
        live={{ connected: snapshot.connection === "open", statusKey }}
      />
      <LiveStats snapshot={snapshot} limits={limits} />
      <Card>
        <CardHeader className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <CardTitle>{t("title")}</CardTitle>
            <span aria-live="polite">
              <ConnectionBadge snapshot={snapshot} />
            </span>
          </div>
          {canReadConsole ? <TerminalSearchBar search={search} /> : null}
        </CardHeader>
        <CardContent className="grid gap-3">
          {snapshot.connection === "closed" && snapshot.closedReason ? (
            <Notice
              tone={
                snapshot.closedReason === "suspended" || snapshot.closedReason === "importing"
                  ? "warning"
                  : "negative"
              }
            >
              {t(`closed.${snapshot.closedReason}`)}
            </Notice>
          ) : null}
          {snapshot.connection === "reconnecting" && snapshot.attempts >= DIAGNOSE_AFTER_ATTEMPTS ? (
            <Notice tone="warning" title={t("unreachable")}>
              {snapshot.diagnosis ? (
                <>
                  {t(`diagnosis.${snapshot.diagnosis.kind}`, {
                    base: snapshot.diagnosis.base,
                    origin: snapshot.diagnosis.origin,
                    status: snapshot.diagnosis.status ?? 0,
                  })}
                  <span className="mt-1 block text-xs text-fg-faint">{t("diagnosis.adminHint")}</span>
                </>
              ) : null}
            </Notice>
          ) : null}
          {canReadConsole ? (
            <ServerTerminal sink={sink} label={t("output")} onSearchReady={setSearch} />
          ) : (
            <Notice tone="info">{t("noReadPermission")}</Notice>
          )}
          {writable && snapshot.connection !== "closed" ? (
            <CommandInput
              shortId={shortId}
              disabled={snapshot.connection !== "open" || !running}
              hint={hint}
              onSend={send}
            />
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
