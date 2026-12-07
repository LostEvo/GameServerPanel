import { SERVER_PERMISSION_IMPLIES, isServerPermission, type ServerPermission } from "../permissions/server";

/**
 * Übersetzt Rechte eines Pelican-Sub-Users (app/Enums/SubuserPermission.php) in die Rechte dieses Panels.
 * Gleichnamige Rechte gelten direkt. Abweichungen:
 * - control.console → Konsole lesen und schreiben, dazu Konsolen-Logs lesen
 * - control.stop → zusätzlich control.kill (Pelican erlaubt mit „Stop“ auch das harte Beenden)
 * - settings.description → settings.rename (Name und Beschreibung sind hier ein Recht)
 * - websocket.connect, mount.*, settings.change-icon gibt es hier nicht; sie entfallen
 */
const RENAMED: Record<string, readonly ServerPermission[]> = {
  "control.console": ["control.console.read", "control.console.write", "logs.read"],
  "control.stop": ["control.stop", "control.kill"],
  "settings.description": ["settings.rename"],
};

const DROPPED = new Set(["websocket.connect", "mount.read", "mount.update", "settings.change-icon"]);

export interface MappedPermissions {
  permissions: ServerPermission[];
  /** Pelican-Rechte ohne Entsprechung (unbekannte, nicht die bewusst entfallenen) */
  unknown: string[];
}

export function mapPelicanPermissions(list: readonly string[]): MappedPermissions {
  const result = new Set<ServerPermission>();
  const unknown: string[] = [];
  for (const raw of list) {
    const permission = raw.trim();
    const renamed = RENAMED[permission];
    if (renamed) {
      renamed.forEach((value) => result.add(value));
    } else if (isServerPermission(permission)) {
      result.add(permission);
    } else if (!DROPPED.has(permission) && permission !== "") {
      unknown.push(permission);
    }
  }
  // Voraussetzungen ergänzen (z. B. file.update braucht file.read), wie beim Bearbeiten im Panel
  let changed = true;
  while (changed) {
    changed = false;
    for (const permission of Array.from(result)) {
      for (const implied of SERVER_PERMISSION_IMPLIES[permission] ?? []) {
        if (!result.has(implied)) {
          result.add(implied);
          changed = true;
        }
      }
    }
  }
  return { permissions: Array.from(result).sort(), unknown: Array.from(new Set(unknown)).sort() };
}
