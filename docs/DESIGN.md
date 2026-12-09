# Design-System

Übernommen aus dem DRM-Panel bzw. `Gmod-Gamemode/WebPanelV2` (dort `DESIGN.md`). Abweichung:
**Orange aus dem Caracal-Logo statt Indigo** als Akzent, dazu ein gelberes `warning`. Quelle der Werte: `apps/panel/src/app/globals.css`.

## Grundsätze

- Ruhige, dunkle Arbeitsoberfläche: flache Flächen, Haarlinien, keine Verläufe, kein Glas, kein Blur.
- **Ein Akzent.** Orange ist die einzige dekorative Farbe. Gefüllt (`accent-fill`) nur für die _eine_
  Hauptaktion eines Bereichs; Links, aktive Symbole und Markierungen in `accent`.
- Statusfarben (`positive`, `negative`, `warning`, `info`) nur für Status.
- Satzanfang groß überall, außer den kleinen Abschnittslabels der Seitenleiste (11 px, Versalien, 0,06 em).
- Keine Kicker-Zeile über Überschriften; Brotkrumen nur auf Unterseiten.

## Tokens

| Token                                | Wert                                           | Tailwind                            | Verwendung                           |
| ------------------------------------ | ---------------------------------------------- | ----------------------------------- | ------------------------------------ |
| bg                                   | `#0c0d10`                                      | `bg-bg`                             | Seite                                |
| panel                                | `#14161b`                                      | `bg-panel`                          | Karten                               |
| sunken                               | `#101216`                                      | `bg-sunken`                         | Eingabefelder, Seitenleiste, Konsole |
| overlay                              | `#1a1d23`                                      | `bg-overlay`                        | Menüs, Dialoge, Tooltips             |
| line / line-strong                   | `#23272f` / `#30353f`                          | `border-line`, `border-line-strong` | Haarlinien                           |
| surface / surface-hover              | weiß 3,5 % / 6 %                               | `bg-surface`, `bg-surface-hover`    | Kacheln, Hover                       |
| fg / fg-muted / fg-faint             | `#ececf0` / `#a3a8b3` / `#868c96`              | `text-fg` …                         | Text (alle ≥ 4,5:1)                  |
| accent                               | `#f2a36b`                                      | `text-accent`                       | Links, aktive Symbole, Graphen       |
| accent-fill                          | `#e8843f` (Hover `#f0914c`), Schrift `#16110d` | `bg-accent-fill`                    | Primärknöpfe, Fortschritt            |
| positive / negative / warning / info | `#3fcf8e` / `#f0616d` / `#f5d04a` / `#5aa9ff`  | `text-positive` …                   | Status                               |

Deckkraft-Stufen funktionieren mit allen Farben (`bg-negative/10`, `border-accent/30`).

## Typografie

Inter (400/500/600) für alles; JetBrains Mono (Klasse `.data` oder `font-mono tabular-nums`) für IDs,
Adressen, Zahlen, Versionen und die Konsole. 600 ist das schwerste Gewicht für Überschriften.

| Stufe            | Größe / Zeilenhöhe             | Klasse                   |
| ---------------- | ------------------------------ | ------------------------ |
| Seitentitel      | 22 px / 30 (mobil), 24 px / 32 | `text-xl md:text-[24px]` |
| Kartentitel      | 16 / 24, 600                   | `text-md`                |
| Fließtext        | 14 / 22                        | `text-base`              |
| Listen, Felder   | 13 / 20                        | `text-sm`                |
| Labels, Meta     | 12 / 16, 500                   | `text-xs`                |
| Abschnittslabels | 11 / 16, 600, Versalien        | `text-2xs`               |
| Kennzahlen       | 28 / 34, 600, −0,02 em         | `text-2xl`               |

## Formen

Radien: 5 px Zähler/Badges (`rounded-sm`), 7 px Knöpfe/Felder (`rounded-md`), 10 px Karten/Dialoge
(`rounded-lg`), Kreise für Statuspunkte. Ruhende Karten: `shadow-panel`; Menüs und Dialoge: `shadow-menu`.

## Komponenten (`apps/panel/src/components/ui`)

shadcn/ui-Muster (Radix-Primitive, `cva`, `cn`), aber auf die Tokens oben umgestellt. Neue Komponenten
aus der shadcn-CLI müssen angepasst werden: `bg-primary` → `bg-accent-fill`, `bg-background` → `bg-bg`,
`bg-card` → `bg-panel`, `bg-popover` → `bg-overlay`, `border-border`/`border-input` → `border-line`,
`text-muted-foreground` → `text-fg-muted`, `bg-accent` (Hover) → `bg-surface-hover`, `destructive` → `negative`.

- **Button:** `primary` (eine pro Bereich), `secondary` (Standard), `ghost`, `danger`, `link`; Höhen 32/36/40 px.
- **Card:** `Card`, `CardHeader` (Titel links, Aktion rechts, Haarlinie darunter), `CardContent`, `CardFooter`.
- **Notice:** Symbol in Statusfarbe, Rand und 6 % Füllung in derselben Farbe, kein Seitenstreifen.
- **StatTile, PageHeader, EmptyState, DescriptionList, StatusDot, Progress** (gelb ab 80 %, rot ab 95 %).
- **Dialog, AlertDialog, Sheet, DropdownMenu, Tooltip, Tabs** (segmentiert), **Select, Switch, Checkbox,
  Table, Avatar, Toaster** (sonner).

## Layout

Feste Seitenleiste 248 px (eingeklappt 64 px, Zustand im Cookie `gsp_sidebar`), Inhalt max. 1280 px.
Unter 1024 px Kopfzeile mit ausfahrbarer Navigation. Neue Seiten werden in
`components/layout/nav-config.ts` eingetragen.
