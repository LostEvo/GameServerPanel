"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ArrowLeftIcon, SaveIcon } from "lucide-react";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, indentOnInput, syntaxHighlighting } from "@codemirror/language";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { EDITOR_MAX_BYTES, fileNameSchema } from "@gsp/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { editorHighlight, editorTheme } from "@/components/ui/code-editor";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { FileClient, joinPath } from "./file-client";
import { useFileError } from "./file-errors";
import { EDITOR_LANGUAGES, languageForFile, loadLanguage, type EditorLanguage } from "./languages";

/**
 * Editor für Textdateien (bis 5 MiB). Strg+S speichert; ungespeicherte Änderungen werden beim Verlassen
 * der Seite gemeldet. Für neue Dateien (path = null) wird zuerst der Name abgefragt.
 */
export function FileEditor({
  shortId,
  directory,
  path,
  initialContent,
  canSave,
}: {
  shortId: string;
  directory: string;
  path: string | null;
  initialContent: string;
  canSave: boolean;
}) {
  const t = useTranslations("servers.files.editor");
  const errorMessage = useFileError();
  const router = useRouter();
  const client = useMemo(() => new FileClient(shortId), [shortId]);
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const languageSlot = useRef(new Compartment());
  const savedDoc = useRef(initialContent);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");
  const [language, setLanguage] = useState<EditorLanguage>(() => (path ? languageForFile(path) : "text"));
  const saveRef = useRef<() => void>(() => undefined);
  const editorLabel = useRef(t("label"));

  const backHref = `/servers/${shortId}/files?path=${encodeURIComponent(directory)}` as Route;

  const save = useCallback(async () => {
    const current = view.current;
    if (!current || saving || !canSave) {
      return;
    }
    const content = current.state.doc.toString();
    if (new TextEncoder().encode(content).byteLength > EDITOR_MAX_BYTES) {
      toast.error(t("tooLarge"));
      return;
    }
    let target = path;
    if (!target) {
      const parsed = fileNameSchema.safeParse(name);
      if (!parsed.success) {
        toast.error(t("invalidName"));
        return;
      }
      target = joinPath(directory, parsed.data);
    }
    setSaving(true);
    const result = await client.write(target, content, path === null);
    setSaving(false);
    if (!result.ok) {
      toast.error(errorMessage(result.code));
      return;
    }
    savedDoc.current = content;
    setDirty(false);
    toast.success(t("saved"));
    if (path === null) {
      router.replace(`/servers/${shortId}/files/edit?path=${encodeURIComponent(target)}` as Route);
    }
  }, [canSave, client, directory, errorMessage, name, path, router, saving, shortId, t]);

  useEffect(() => {
    saveRef.current = () => void save();
  }, [save]);

  useEffect(() => {
    const element = host.current;
    if (!element) {
      return;
    }
    const editor = new EditorView({
      parent: element,
      state: EditorState.create({
        doc: savedDoc.current,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          history(),
          drawSelection(),
          indentOnInput(),
          bracketMatching(),
          highlightActiveLine(),
          highlightSelectionMatches(),
          search({ top: true }),
          keymap.of([
            {
              key: "Mod-s",
              preventDefault: true,
              run: () => {
                saveRef.current();
                return true;
              },
            },
            ...defaultKeymap,
            ...historyKeymap,
            ...searchKeymap,
            indentWithTab,
          ]),
          syntaxHighlighting(editorHighlight),
          editorTheme,
          EditorView.theme({
            "&": { height: "100%" },
            ".cm-scroller": { overflow: "auto" },
          }),
          EditorState.tabSize.of(4),
          EditorState.readOnly.of(!canSave),
          EditorView.contentAttributes.of({ "aria-label": editorLabel.current, spellcheck: "false" }),
          languageSlot.current.of([]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              setDirty(update.state.doc.toString() !== savedDoc.current);
            }
          }),
        ],
      }),
    });
    view.current = editor;
    return () => {
      editor.destroy();
      view.current = null;
    };
  }, [canSave]);

  useEffect(() => {
    let active = true;
    void loadLanguage(language).then((extension) => {
      if (active) {
        view.current?.dispatch({ effects: languageSlot.current.reconfigure(extension) });
      }
    });
    return () => {
      active = false;
    };
  }, [language]);

  // Strg+S auch außerhalb des Editors abfangen, damit der Browser nicht "Seite speichern" öffnet
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        saveRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!dirty) {
      return;
    }
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" asChild>
          <Link
            href={backHref}
            onClick={(event) => {
              if (dirty && !window.confirm(t("discard"))) {
                event.preventDefault();
              }
            }}
          >
            <ArrowLeftIcon />
            {t("back")}
          </Link>
        </Button>
        {path ? (
          <span className="data min-w-0 flex-1 truncate text-sm text-fg" title={path}>
            {path}
          </span>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span className="data shrink-0 text-sm text-fg-faint">{joinPath(directory, "")}</span>
            <Input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={t("namePlaceholder")}
              aria-label={t("name")}
              maxLength={255}
              className="data h-8 max-w-72 text-sm"
              autoFocus
            />
          </div>
        )}
        {dirty ? <Badge tone="warning">{t("unsaved")}</Badge> : null}
        {!canSave ? <Badge>{t("readOnly")}</Badge> : null}
        <Select value={language} onValueChange={(value) => setLanguage(value as EditorLanguage)}>
          <SelectTrigger className="h-8 w-36 text-xs" aria-label={t("language")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {EDITOR_LANGUAGES.map((entry) => (
              <SelectItem key={entry} value={entry}>
                {t(`languages.${entry}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {canSave ? (
          <Button
            variant="primary"
            size="sm"
            onClick={() => void save()}
            disabled={saving || (!dirty && path !== null)}
            title={t("saveHint")}
          >
            <SaveIcon />
            {saving ? t("saving") : t("save")}
          </Button>
        ) : null}
      </div>
      <div
        ref={host}
        className="h-[calc(100dvh-17rem)] min-h-80 overflow-hidden rounded-md border border-line bg-sunken focus-within:border-accent-fill"
      />
    </div>
  );
}
