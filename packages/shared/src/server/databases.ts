import { randomBytes } from "node:crypto";
import { DATABASE_PASSWORD_LENGTH, DATABASE_USER_MAX } from "../databases";

/** Benutzername: "u" + Kurz-ID + Zufall, eindeutig pro Host und unabhängig vom Datenbanknamen */
export function databaseUsername(shortId: string, random: Buffer = randomBytes(6)): string {
  return `u${shortId}_${random.toString("hex")}`.slice(0, DATABASE_USER_MAX);
}

const PASSWORD_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

/** Zufallspasswort ohne Sonderzeichen, damit es in Konfigurationsdateien ohne Escaping funktioniert */
export function generateDatabasePassword(length: number = DATABASE_PASSWORD_LENGTH): string {
  const alphabet = PASSWORD_ALPHABET;
  // Ablehnungsverfahren: nur Bytes unter dem größten Vielfachen der Alphabetlänge, sonst Verzerrung
  const limit = 256 - (256 % alphabet.length);
  let result = "";
  while (result.length < length) {
    for (const byte of randomBytes(length * 2)) {
      if (byte < limit && result.length < length) {
        result += alphabet.charAt(byte % alphabet.length);
      }
    }
  }
  return result;
}
