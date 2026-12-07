import { createHmac, randomBytes } from "node:crypto";

/**
 * TOTP nach RFC 6238 (HMAC-SHA1, 6 Stellen, 30 Sekunden), kompatibel mit allen gängigen Authenticator-Apps.
 */
export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(data: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of data) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET.charAt((value >>> (bits - 5)) & 31);
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET.charAt((value << (5 - bits)) & 31);
  }
  return output;
}

export function base32Decode(input: string): Buffer {
  const cleaned = input.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of cleaned) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index === -1) {
      throw new Error("Ungültiges Base32-Zeichen.");
    }
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** Neues Geheimnis mit 160 Bit, Base32-kodiert. */
export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function totpStep(time: number = Date.now()): number {
  return Math.floor(time / 1000 / TOTP_PERIOD_SECONDS);
}

/** HOTP-Wert für einen Zählerstand (RFC 4226). */
export function hotp(secret: Buffer, counter: number, digits = TOTP_DIGITS): string {
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", secret).update(counterBuffer).digest();
  const offset = (digest[digest.length - 1] ?? 0) & 0x0f;
  const binary = digest.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** digits).padStart(digits, "0");
}

export function generateTotp(secretBase32: string, time: number = Date.now()): string {
  return hotp(base32Decode(secretBase32), totpStep(time));
}

/**
 * Prüft einen Code mit ±`window` Zeitschritten Toleranz.
 * Gibt den getroffenen Zeitschritt zurück (für den Schutz vor Wiederverwendung) oder null.
 * Codes aus Schritten ≤ `lastUsedStep` werden abgelehnt.
 */
export function verifyTotp(
  secretBase32: string,
  code: string,
  options: { time?: number; window?: number; lastUsedStep?: number | null } = {},
): number | null {
  const normalized = code.replace(/\s/g, "");
  if (!/^\d{6}$/.test(normalized)) {
    return null;
  }
  const secret = base32Decode(secretBase32);
  const current = totpStep(options.time ?? Date.now());
  const window = options.window ?? 1;
  for (let offset = -window; offset <= window; offset += 1) {
    const step = current + offset;
    if (options.lastUsedStep !== undefined && options.lastUsedStep !== null && step <= options.lastUsedStep) {
      continue;
    }
    if (hotp(secret, step) === normalized) {
      return step;
    }
  }
  return null;
}

/** otpauth-URI für QR-Codes. */
export function totpUri(secretBase32: string, accountName: string, issuer: string): string {
  const label = encodeURIComponent(`${issuer}:${accountName}`);
  const params = new URLSearchParams({
    secret: secretBase32,
    issuer,
    algorithm: "SHA1",
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}
