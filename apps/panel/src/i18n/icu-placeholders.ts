/**
 * Namen der Argumente einer ICU-Nachricht, auch innerhalb von plural/select-Zweigen. Ein einfacher
 * Regex würde Zweige wie `other {Einträge}` für Argumente halten. Für Tests der Übersetzungen.
 */
export function icuPlaceholders(message: string): string[] {
  const names = new Set<string>();
  let index = 0;

  // Liest Nachrichtentext bis zum schließenden "}" eines Zweigs (oder bis zum Ende).
  function parseMessage(): void {
    while (index < message.length) {
      const char = message[index];
      if (char === "'" && "{}#|'".includes(message[index + 1] ?? "x")) {
        // ICU-Escape wie '{' oder '': bis zum nächsten Apostroph überspringen. Ein einzelner Apostroph vor
        // anderen Zeichen (z. B. "server's") ist normaler Text.
        const end = message.indexOf("'", index + 1);
        index = end === -1 ? message.length : end + 1;
      } else if (char === "{") {
        index += 1;
        parseArgument();
      } else if (char === "}") {
        return;
      } else {
        index += 1;
      }
    }
  }

  function readUntil(stops: string): string {
    const start = index;
    while (index < message.length && !stops.includes(message[index] ?? "")) {
      index += 1;
    }
    return message.slice(start, index).trim();
  }

  // Steht hinter "{": name [, type [, style | branches]] "}"
  function parseArgument(): void {
    const name = readUntil(",}");
    if (name !== "") {
      names.add(name);
    }
    if (message[index] === "}") {
      index += 1;
      return;
    }
    index += 1;
    const type = readUntil(",}");
    if (message[index] === "}") {
      index += 1;
      return;
    }
    index += 1;
    if (type === "plural" || type === "select" || type === "selectordinal") {
      // Zweige: Schlüssel { Nachricht } … bis zum schließenden "}"
      while (index < message.length && message[index] !== "}") {
        readUntil("{}");
        if (message[index] === "{") {
          index += 1;
          parseMessage();
          index += 1;
        }
      }
      index += 1;
    } else {
      // Stil wie "integer" oder "::currency/EUR"
      readUntil("}");
      index += 1;
    }
  }

  parseMessage();
  return [...names].sort();
}
