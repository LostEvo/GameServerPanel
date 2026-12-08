import { describe, expect, it } from "vitest";
import {
  backupOAuthAuthorizeUrl,
  BackupOAuthError,
  createOAuthChallenge,
  exchangeBackupOAuthCode,
} from "./backup-oauth";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("OAuth für Backup-Ziele", () => {
  it("baut die Login-Adresse mit PKCE und Refresh-Token", () => {
    const { state, challenge, verifier } = createOAuthChallenge();
    expect(verifier).not.toBe(challenge);
    const url = new URL(
      backupOAuthAuthorizeUrl("gdrive", { clientId: "c", redirectUri: "https://panel/cb", state, challenge }),
    );
    expect(url.origin).toBe("https://accounts.google.com");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: "c",
      redirect_uri: "https://panel/cb",
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
      access_type: "offline",
      scope: "https://www.googleapis.com/auth/drive.file",
    });
    expect(
      new URL(
        backupOAuthAuthorizeUrl("dropbox", { clientId: "c", redirectUri: "x", state, challenge }),
      ).searchParams.get("scope"),
    ).toBeNull();
  });

  it("tauscht den Code und liest bei OneDrive Laufwerk und Konto", async () => {
    const calls: string[] = [];
    const fetchMock = (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/token")) {
        const body = init?.body as URLSearchParams;
        expect(body.get("code_verifier")).toBe("v");
        expect(body.get("client_secret")).toBe("s");
        return Promise.resolve(
          json({ access_token: "at", refresh_token: "rt", expires_in: 3600, token_type: "Bearer" }),
        );
      }
      if (url.endsWith("/me/drive")) {
        return Promise.resolve(
          json({ id: "drive-1", driveType: "personal", owner: { user: { displayName: "Max" } } }),
        );
      }
      return Promise.resolve(json({ mail: null, userPrincipalName: "max@example.com" }));
    };
    const result = await exchangeBackupOAuthCode(
      "onedrive",
      { clientId: "c", clientSecret: "s", redirectUri: "https://panel/cb", code: "code", verifier: "v" },
      { fetch: fetchMock, now: new Date("2026-12-08T10:00:00Z") },
    );
    expect(result).toMatchObject({ account: "max@example.com", driveId: "drive-1", driveType: "personal" });
    expect(JSON.parse(result.token)).toEqual({
      access_token: "at",
      token_type: "Bearer",
      refresh_token: "rt",
      expiry: "2026-12-08T11:00:00.000Z",
    });
    expect(calls).toHaveLength(3);
  });

  it("meldet abgelehnte Codes und fehlende Refresh-Tokens", async () => {
    const input = { clientId: "c", clientSecret: "", redirectUri: "x", code: "c", verifier: "v" };
    await expect(
      exchangeBackupOAuthCode("dropbox", input, {
        fetch: () =>
          Promise.resolve(json({ error: "invalid_grant", error_description: "code expired" }, 400)),
      }),
    ).rejects.toMatchObject({ code: "token_exchange", message: "code expired" });
    await expect(
      exchangeBackupOAuthCode("gdrive", input, { fetch: () => Promise.resolve(json({ access_token: "a" })) }),
    ).rejects.toBeInstanceOf(BackupOAuthError);
  });

  it("lässt das Konto leer, wenn der Anbieter es nicht verrät", async () => {
    let first = true;
    const result = await exchangeBackupOAuthCode(
      "dropbox",
      { clientId: "c", clientSecret: "", redirectUri: "x", code: "c", verifier: "v" },
      {
        fetch: () => {
          if (first) {
            first = false;
            return Promise.resolve(json({ access_token: "a", refresh_token: "r" }));
          }
          return Promise.resolve(json({}, 401));
        },
      },
    );
    expect(result.account).toBe("");
  });
});
