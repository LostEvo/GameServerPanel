/**
 * Prüft, ob eine Liste gewährter Rechte ein bestimmtes Recht abdeckt.
 *
 * Unterstützte Platzhalter:
 * - "*"            alles
 * - "control.*"    alle Rechte, die mit "control." beginnen (beliebig tief)
 * - "admin.*"      alle Admin-Scopes eines API-Keys
 */
export function permissionMatches(granted: string, required: string): boolean {
  if (granted === "*" || granted === required) {
    return true;
  }
  if (granted.endsWith(".*")) {
    const prefix = granted.slice(0, -1);
    return required.startsWith(prefix);
  }
  return false;
}

export function hasPermission(granted: Iterable<string>, required: string): boolean {
  for (const entry of granted) {
    if (permissionMatches(entry, required)) {
      return true;
    }
  }
  return false;
}

export function hasAllPermissions(granted: Iterable<string>, required: Iterable<string>): boolean {
  const list = Array.from(granted);
  for (const permission of required) {
    if (!hasPermission(list, permission)) {
      return false;
    }
  }
  return true;
}

/**
 * Gibt die Rechte zurück, die jemand mit `granter`-Rechten weitergeben darf.
 * Ein Sub-User kann nur Rechte vergeben, die er selbst besitzt.
 */
export function restrictToGrantable<T extends string>(
  granter: Iterable<string>,
  requested: readonly T[],
): T[] {
  const list = Array.from(granter);
  return requested.filter((permission) => hasPermission(list, permission));
}
