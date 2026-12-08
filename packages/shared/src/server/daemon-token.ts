import {
  createHash,
  createPrivateKey,
  createPublicKey,
  hkdfSync,
  randomBytes,
  sign,
  verify,
  type KeyObject,
} from "node:crypto";
import {
  DAEMON_TOKEN_LIFETIME_SECONDS,
  DAEMON_TOKEN_MAX_LIFETIME_SECONDS,
  daemonTokenClaimsSchema,
  type DaemonTokenClaims,
  type DaemonTokenPurpose,
} from "../daemon/console";

/**
 * Tokens, mit denen sich Browser beim Daemon anmelden: Konsole per WebSocket, Uploads und Downloads.
 *
 * Das Panel signiert sie mit Ed25519 ("EdDSA"). Der private Schlüssel wird mit HKDF-SHA256 aus dem APP_KEY
 * abgeleitet und nie gespeichert; die Daemons laden nur den öffentlichen Schlüssel (GET /api/remote/keys).
 * Ein Wechsel des APP_KEY ergibt einen neuen Schlüssel mit neuer Schlüssel-ID; Daemons holen ihn beim ersten
 * Token mit unbekannter ID automatisch nach.
 */

const HKDF_INFO = "gsp:daemon-jwt:v1";
/** DER-Präfix eines PKCS#8-Ed25519-Schlüssels; danach folgen die 32 Byte Seed. */
const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

export interface DaemonSigningKey {
  /** Schlüssel-ID: die ersten 16 Zeichen von base64url(SHA-256(öffentlicher Schlüssel)) */
  kid: string;
  privateKey: KeyObject;
  publicKey: KeyObject;
  /** Öffentlicher Schlüssel, 32 Byte, base64url ohne Auffüllung */
  publicKeyBase64: string;
}

const cache = new WeakMap<Buffer, DaemonSigningKey>();

/** Leitet den Signaturschlüssel aus dem APP_KEY ab (deterministisch, je APP_KEY einmal berechnet). */
export function deriveDaemonSigningKey(appKey: Buffer): DaemonSigningKey {
  const cached = cache.get(appKey);
  if (cached) {
    return cached;
  }
  const seed = Buffer.from(hkdfSync("sha256", appKey, Buffer.alloc(0), HKDF_INFO, 32));
  const privateKey = createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]),
    format: "der",
    type: "pkcs8",
  });
  const publicKey = createPublicKey(privateKey);
  const jwk = publicKey.export({ format: "jwk" });
  if (typeof jwk.x !== "string") {
    throw new Error("Öffentlicher Ed25519-Schlüssel konnte nicht exportiert werden.");
  }
  const raw = Buffer.from(jwk.x, "base64url");
  const key: DaemonSigningKey = {
    kid: createHash("sha256").update(raw).digest("base64url").slice(0, 16),
    privateKey,
    publicKey,
    publicKeyBase64: raw.toString("base64url"),
  };
  cache.set(appKey, key);
  return key;
}

export interface DaemonTokenInput {
  /** Basisadresse des Panels (iss) */
  issuer: string;
  userId: string;
  nodeUuid: string;
  serverUuid: string;
  permissions: readonly string[];
  /** Zweck des Tokens; der Daemon nimmt es nur dafür an. */
  purpose: DaemonTokenPurpose;
  /** Upload: Zielordner, Download: Datei, Backup: UUID des Backups */
  path?: string;
  lifetimeSeconds?: number;
  now?: Date;
}

const encodeSegment = (value: unknown) => Buffer.from(JSON.stringify(value), "utf8").toString("base64url");

/** Signiert ein Token für genau einen Server auf genau einer Node. */
export function signDaemonToken(
  key: DaemonSigningKey,
  input: DaemonTokenInput,
): { token: string; claims: DaemonTokenClaims } {
  const lifetime = input.lifetimeSeconds ?? DAEMON_TOKEN_LIFETIME_SECONDS;
  if (!Number.isInteger(lifetime) || lifetime < 1 || lifetime > DAEMON_TOKEN_MAX_LIFETIME_SECONDS) {
    throw new Error(`Laufzeit muss 1–${DAEMON_TOKEN_MAX_LIFETIME_SECONDS} Sekunden betragen.`);
  }
  const issuedAt = Math.floor((input.now ?? new Date()).getTime() / 1000);
  const claims = daemonTokenClaimsSchema.parse({
    iss: input.issuer,
    sub: input.userId,
    aud: input.nodeUuid,
    server_uuid: input.serverUuid,
    permissions: [...input.permissions],
    jti: randomBytes(16).toString("base64url"),
    iat: issuedAt,
    exp: issuedAt + lifetime,
    purpose: input.purpose,
    ...(input.path === undefined ? {} : { path: input.path }),
  });
  const signingInput = `${encodeSegment({ alg: "EdDSA", typ: "JWT", kid: key.kid })}.${encodeSegment(claims)}`;
  const signature = sign(null, Buffer.from(signingInput, "utf8"), key.privateKey);
  return { token: `${signingInput}.${signature.toString("base64url")}`, claims };
}

/**
 * Prüft Signatur und Form eines Tokens (ohne Laufzeit und Sperren – das macht der Daemon).
 * Für Tests und Fehlersuche; gibt null zurück, wenn etwas nicht stimmt.
 */
export function readDaemonToken(key: DaemonSigningKey, token: string): DaemonTokenClaims | null {
  const parts = token.split(".");
  if (parts.length !== 3) {
    return null;
  }
  const [head, body, signature] = parts as [string, string, string];
  try {
    const header = JSON.parse(Buffer.from(head, "base64url").toString("utf8")) as Record<string, unknown>;
    if (header.alg !== "EdDSA" || header.kid !== key.kid) {
      return null;
    }
    if (
      !verify(
        null,
        Buffer.from(`${head}.${body}`, "utf8"),
        key.publicKey,
        Buffer.from(signature, "base64url"),
      )
    ) {
      return null;
    }
    const parsed = daemonTokenClaimsSchema.safeParse(
      JSON.parse(Buffer.from(body, "base64url").toString("utf8")),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
