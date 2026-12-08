"use client";

import { useActionState, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import {
  TASK_COMMAND_MAX_LENGTH,
  TASK_MAX_OFFSET_SECONDS,
  type PowerAction,
  type TaskAction,
  type TaskInput,
} from "@gsp/shared";
import { ActionForm } from "@/components/form/action-form";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { ToggleRow } from "@/components/form/toggle-row";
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { idleState, type ActionState } from "@/lib/action-state";
import { saveTaskAction } from "./actions";

/** Was der aktuelle Nutzer als Aufgabe anlegen darf (eigene Rechte) */
export interface AllowedTasks {
  command: boolean;
  power: PowerAction[];
  backup: boolean;
}

export interface TaskDialogTask {
  id: string;
  task: TaskInput;
  timeOffset: number;
  continueOnFailure: boolean;
}

function allowedActions(allowed: AllowedTasks): TaskAction[] {
  return [
    ...(allowed.command ? (["command"] as const) : []),
    ...(allowed.power.length > 0 ? (["power"] as const) : []),
    ...(allowed.backup ? (["backup"] as const) : []),
  ];
}

function TaskForm({
  shortId,
  scheduleId,
  task,
  allowed,
  targets,
  onDone,
}: {
  shortId: string;
  scheduleId: string;
  task: TaskDialogTask | null;
  allowed: AllowedTasks;
  targets: { id: string; name: string; isDefault: boolean }[];
  onDone: () => void;
}) {
  const t = useTranslations("servers.schedules");
  const tp = useTranslations("servers.power");
  const tb = useTranslations("servers.backups");
  const actions = allowedActions(allowed);
  const [action, setAction] = useState<TaskAction>(task?.task.action ?? actions[0] ?? "command");
  const [state, formAction] = useActionState(async (previous: ActionState, formData: FormData) => {
    const result = await saveTaskAction(previous, formData);
    if (result.status === "success") {
      toast.success(result.message);
      onDone();
    }
    return result;
  }, idleState);
  const err = (name: string) => fieldError(state, name);
  const current = task?.task;
  const backup = current?.action === "backup" ? current.backup : null;

  return (
    <ActionForm action={formAction} className="grid gap-4">
      <input type="hidden" name="shortId" value={shortId} />
      <input type="hidden" name="scheduleId" value={scheduleId} />
      {task ? <input type="hidden" name="taskId" value={task.id} /> : null}
      <FormStatus state={state} />
      <Field name="action" label={t("task.action")} error={err("action")}>
        <Select
          name="action"
          value={action}
          onValueChange={(value) => {
            setAction(value as TaskAction);
          }}
        >
          <SelectTrigger id="action">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {actions.map((entry) => (
              <SelectItem key={entry} value={entry}>
                {t(`task.actions.${entry}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>

      {action === "command" ? (
        <Field name="command" label={t("task.command")} hint={t("task.commandHint")} error={err("command")}>
          <Input
            {...fieldAria("command", err("command"), true)}
            className="font-mono"
            defaultValue={current?.action === "command" ? current.command : ""}
            maxLength={TASK_COMMAND_MAX_LENGTH}
            spellCheck={false}
            autoComplete="off"
            required
          />
        </Field>
      ) : null}

      {action === "power" ? (
        <Field name="power" label={t("task.power")} error={err("power")}>
          <Select
            name="power"
            defaultValue={
              current?.action === "power" && allowed.power.includes(current.power)
                ? current.power
                : allowed.power[0]
            }
          >
            <SelectTrigger id="power">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {allowed.power.map((power) => (
                <SelectItem key={power} value={power}>
                  {tp(power)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      ) : null}

      {action === "backup" ? (
        <>
          <Field name="targetId" label={tb("target")} error={err("targetId")}>
            <Select name="targetId" defaultValue={backup?.targetId ?? "default"}>
              <SelectTrigger id="targetId">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="default">{t("task.defaultTarget")}</SelectItem>
                {targets.map((target) => (
                  <SelectItem key={target.id} value={target.id}>
                    {target.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field name="ignore" label={tb("ignore")} hint={tb("ignoreHint")} error={err("ignore")}>
            <Textarea
              {...fieldAria("ignore", err("ignore"), true)}
              rows={4}
              spellCheck={false}
              className="font-mono text-xs"
              defaultValue={backup?.ignore.join("\n") ?? ""}
              placeholder={"*.log\ncache/"}
            />
          </Field>
          <p className="text-xs text-fg-faint">{t("task.backupHint")}</p>
        </>
      ) : null}

      <Field name="timeOffset" label={t("task.offset")} hint={t("task.offsetHint")} error={err("timeOffset")}>
        <Input
          {...fieldAria("timeOffset", err("timeOffset"), true)}
          type="number"
          min={0}
          max={TASK_MAX_OFFSET_SECONDS}
          step={1}
          defaultValue={task?.timeOffset ?? 0}
          className="w-32"
        />
      </Field>
      <ToggleRow
        name="continueOnFailure"
        label={t("task.continueOnFailure")}
        description={t("task.continueOnFailureHint")}
        defaultChecked={task?.continueOnFailure ?? false}
      />
      <DialogFooter>
        <SubmitButton>{task ? t("save") : t("task.add")}</SubmitButton>
      </DialogFooter>
    </ActionForm>
  );
}

export function TaskDialog({
  trigger,
  ...props
}: {
  trigger: ReactNode;
  shortId: string;
  scheduleId: string;
  task: TaskDialogTask | null;
  allowed: AllowedTasks;
  targets: { id: string; name: string; isDefault: boolean }[];
}) {
  const t = useTranslations("servers.schedules");
  const tc = useTranslations("common");
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent closeLabel={tc("close")}>
        <DialogHeader>
          <DialogTitle>{props.task ? t("task.editTitle") : t("task.add")}</DialogTitle>
          <DialogDescription>{t("task.dialogDescription")}</DialogDescription>
        </DialogHeader>
        {open ? (
          <TaskForm
            {...props}
            onDone={() => {
              setOpen(false);
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
