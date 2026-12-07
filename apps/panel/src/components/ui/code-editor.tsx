"use client";

import { useEffect, useRef, useState } from "react";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { json, jsonParseLinter } from "@codemirror/lang-json";
import {
  bracketMatching,
  HighlightStyle,
  indentOnInput,
  StreamLanguage,
  syntaxHighlighting,
} from "@codemirror/language";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { lintGutter, linter } from "@codemirror/lint";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { EditorState, type Extension } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  placeholder as placeholderExtension,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { cn } from "@/lib/utils";

export type CodeLanguage = "shell" | "json";

/** Farben aus den Design-Tokens; das Panel hat nur ein dunkles Thema. */
const theme = EditorView.theme(
  {
    "&": {
      backgroundColor: "var(--sunken)",
      color: "var(--fg)",
      fontSize: "12.5px",
      borderRadius: "6px",
    },
    "&.cm-focused": { outline: "none" },
    ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "1.6" },
    ".cm-content": { caretColor: "var(--accent)", padding: "8px 0" },
    ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--accent)" },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {
      backgroundColor: "rgb(109 40 217 / 0.45) !important",
    },
    ".cm-gutters": {
      backgroundColor: "var(--sunken)",
      color: "var(--fg-faint)",
      border: "none",
      borderRight: "1px solid var(--line)",
    },
    ".cm-activeLine": { backgroundColor: "var(--surface)" },
    ".cm-activeLineGutter": { backgroundColor: "var(--surface)", color: "var(--fg-muted)" },
    ".cm-matchingBracket": {
      backgroundColor: "var(--surface-hover)",
      outline: "1px solid var(--line-strong)",
    },
    ".cm-selectionMatch": { backgroundColor: "rgb(177 151 252 / 0.15)" },
    ".cm-placeholder": { color: "var(--fg-faint)" },
    ".cm-panels": { backgroundColor: "var(--overlay)", color: "var(--fg)", borderColor: "var(--line)" },
    ".cm-panels input, .cm-panels button": { fontSize: "12px" },
    ".cm-searchMatch": { backgroundColor: "rgb(242 184 75 / 0.25)" },
    ".cm-tooltip": { backgroundColor: "var(--overlay)", border: "1px solid var(--line)", color: "var(--fg)" },
    ".cm-diagnostic-error": { borderLeftColor: "var(--negative)" },
  },
  { dark: true },
);

const highlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.controlKeyword, tags.operatorKeyword], color: "#c4b5fd" },
  { tag: [tags.string, tags.special(tags.string)], color: "#86efac" },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: "#fbbf24" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: "var(--fg-faint)", fontStyle: "italic" },
  { tag: [tags.variableName, tags.special(tags.variableName)], color: "#7dd3fc" },
  { tag: [tags.propertyName], color: "#b197fc" },
  { tag: [tags.function(tags.variableName), tags.standard(tags.variableName)], color: "#f0abfc" },
  { tag: [tags.operator, tags.punctuation, tags.bracket], color: "var(--fg-muted)" },
]);

function languageExtensions(language: CodeLanguage): Extension[] {
  if (language === "json") {
    return [json(), linter(jsonParseLinter()), lintGutter()];
  }
  return [StreamLanguage.define(shell)];
}

/**
 * Code-Editor (CodeMirror 6, ohne externe CDN) für Install-Skripte und JSON. Der Inhalt geht über ein
 * verstecktes Feld `name` mit dem umgebenden Formular.
 */
export function CodeEditor({
  name,
  defaultValue,
  language,
  label,
  invalid,
  describedBy,
  placeholder,
  minHeight = 160,
  maxHeight = 560,
  readOnly = false,
  className,
}: {
  name: string;
  defaultValue: string;
  language: CodeLanguage;
  /** Zugänglicher Name des Editors. */
  label: string;
  invalid?: boolean;
  describedBy?: string;
  placeholder?: string;
  minHeight?: number;
  maxHeight?: number;
  readOnly?: boolean;
  className?: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [value, setValue] = useState(defaultValue);
  // Einstellungen beim ersten Rendern festhalten; der Editor wird nur einmal aufgebaut.
  const initial = useRef({
    defaultValue,
    language,
    label,
    describedBy,
    placeholder,
    minHeight,
    maxHeight,
    readOnly,
  });

  useEffect(() => {
    const element = host.current;
    if (!element) {
      return;
    }
    const options = initial.current;
    const view = new EditorView({
      parent: element,
      state: EditorState.create({
        doc: options.defaultValue,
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
          keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
          syntaxHighlighting(highlight),
          theme,
          EditorView.theme({
            ".cm-content, .cm-gutter": { minHeight: `${options.minHeight}px` },
            ".cm-scroller": { maxHeight: `${options.maxHeight}px`, overflow: "auto" },
          }),
          EditorState.tabSize.of(4),
          EditorState.readOnly.of(options.readOnly),
          EditorView.contentAttributes.of({
            "aria-label": options.label,
            ...(options.describedBy ? { "aria-describedby": options.describedBy } : {}),
            spellcheck: "false",
          }),
          ...(options.placeholder ? [placeholderExtension(options.placeholder)] : []),
          ...languageExtensions(options.language),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              setValue(update.state.doc.toString());
            }
          }),
        ],
      }),
    });
    return () => {
      view.destroy();
    };
  }, []);

  return (
    <div
      className={cn(
        "overflow-hidden rounded-md border border-line bg-sunken focus-within:border-accent-fill",
        invalid && "border-negative",
        className,
      )}
      data-invalid={invalid ? true : undefined}
    >
      <input type="hidden" name={name} value={value} />
      <div ref={host} id={name} style={{ minHeight }} />
    </div>
  );
}

export { theme as editorTheme, highlight as editorHighlight };
