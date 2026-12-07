import { createHash } from "node:crypto";

/** Schlüsseltypen, die das Panel für SFTP annimmt. DSA und kurze RSA-Schlüssel sind nicht mehr sicher. */
export const SSH_KEY_TYPES = [
  "ssh-ed25519",
  "ecdsa-sha2-nistp256",
  "ecdsa-sha2-nistp384",
  "ecdsa-sha2-nistp521",
  "ssh-rsa",
  "sk-ssh-ed25519@openssh.com",
  "sk-ecdsa-sha2-nistp256@openssh.com",
] as const;
export type SshKeyType = (typeof SSH_KEY_TYPES)[number];

export const SSH_RSA_MIN_BITS = 2048;
/** Längste angenommene Zeile (RSA 16384 Bit mit Kommentar) */
export const SSH_KEY_MAX_LENGTH = 16_384;

export interface ParsedSshKey {
  type: SshKeyType;
  /** "SHA256:…" wie bei ssh-keygen -l */
  fingerprint: string;
  /** "<typ> <base64>" ohne Kommentar */
  publicKey: string;
  comment: string;
  /** nur bei RSA */
  bits: number | null;
}

export type SshKeyError = "invalid_format" | "unsupported_type" | "rsa_too_short";

/** Liest einen Wert mit Längenpräfix (uint32) aus dem Schlüssel-Blob. */
function readField(blob: Buffer, offset: number): { value: Buffer; next: number } | null {
  if (offset + 4 > blob.length) {
    return null;
  }
  const length = blob.readUInt32BE(offset);
  const start = offset + 4;
  if (start + length > blob.length) {
    return null;
  }
  return { value: blob.subarray(start, start + length), next: start + length };
}

function mpintBits(value: Buffer): number {
  let index = 0;
  while (index < value.length && value[index] === 0) {
    index += 1;
  }
  if (index === value.length) {
    return 0;
  }
  return (value.length - index - 1) * 8 + (32 - Math.clz32(value[index] ?? 0));
}

/**
 * Prüft eine Zeile im authorized_keys-Format ("ssh-ed25519 AAAA… kommentar"). Optionen vor dem Typ und
 * private Schlüssel werden abgelehnt.
 */
export function parseSshPublicKey(
  input: string,
): { ok: true; key: ParsedSshKey } | { ok: false; error: SshKeyError } {
  const line = input.trim();
  if (line.length === 0 || line.length > SSH_KEY_MAX_LENGTH || /[\r\n]/.test(line)) {
    return { ok: false, error: "invalid_format" };
  }
  const [type, data, ...rest] = line.split(/\s+/);
  if (!type || !data || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
    return { ok: false, error: "invalid_format" };
  }
  if (!(SSH_KEY_TYPES as readonly string[]).includes(type)) {
    return { ok: false, error: type.startsWith("-") ? "invalid_format" : "unsupported_type" };
  }
  const blob = Buffer.from(data, "base64");
  if (blob.toString("base64").replace(/=+$/, "") !== data.replace(/=+$/, "")) {
    return { ok: false, error: "invalid_format" };
  }
  const header = readField(blob, 0);
  if (!header || header.value.toString("latin1") !== type) {
    return { ok: false, error: "invalid_format" };
  }
  let bits: number | null = null;
  if (type === "ssh-rsa") {
    const exponent = readField(blob, header.next);
    const modulus = exponent ? readField(blob, exponent.next) : null;
    if (!exponent || !modulus || modulus.next !== blob.length) {
      return { ok: false, error: "invalid_format" };
    }
    bits = mpintBits(modulus.value);
    if (bits < SSH_RSA_MIN_BITS) {
      return { ok: false, error: "rsa_too_short" };
    }
  } else if (type === "ssh-ed25519") {
    const point = readField(blob, header.next);
    if (!point || point.value.length !== 32 || point.next !== blob.length) {
      return { ok: false, error: "invalid_format" };
    }
  } else if (blob.length < header.next + 8) {
    return { ok: false, error: "invalid_format" };
  }
  return {
    ok: true,
    key: {
      type: type as SshKeyType,
      fingerprint: sshFingerprint(blob),
      publicKey: `${type} ${blob.toString("base64")}`,
      comment: rest.join(" ").slice(0, 255),
      bits,
    },
  };
}

/** SHA256-Fingerabdruck wie OpenSSH: Base64 ohne Auffüllzeichen. */
export function sshFingerprint(blob: Buffer): string {
  return `SHA256:${createHash("sha256").update(blob).digest("base64").replace(/=+$/, "")}`;
}
