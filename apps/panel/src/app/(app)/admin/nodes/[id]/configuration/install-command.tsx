"use client";

import { useActionState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { TerminalIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CopyField } from "@/components/ui/copy-field";
import { Notice } from "@/components/ui/notice";
import { idleState, type ActionState } from "@/lib/action-state";
import { createNodeInstallCommandAction } from "../../actions";

type State = ActionState<{ command: string; expiresAt: string }>;

/** Erzeugt den Installationsbefehl mit Einmal-Token und zeigt ihn zum Kopieren an. */
export function InstallCommand({ nodeId }: { nodeId: string }) {
  const t = useTranslations("admin.nodes.install");
  const format = useFormatter();
  const [state, action, pending] = useActionState(createNodeInstallCommandAction, idleState as State);
  const data = state.status === "success" ? state.data : undefined;
  return (
    <div className="grid gap-3">
      {data ? (
        <>
          <CopyField value={data.command} label={t("command")} />
          <p className="text-xs text-fg-muted">
            {t("expires", { time: format.dateTime(new Date(data.expiresAt), { timeStyle: "short" }) })}
          </p>
        </>
      ) : null}
      {state.status === "error" ? <Notice tone="negative">{state.message}</Notice> : null}
      <form action={action}>
        <input type="hidden" name="id" value={nodeId} />
        <Button type="submit" size="sm" variant={data ? "secondary" : "primary"} disabled={pending}>
          <TerminalIcon />
          {data ? t("regenerate") : t("generate")}
        </Button>
      </form>
    </div>
  );
}
