import { describe, expect, it } from "vitest";
import { parseSshPublicKey } from "./ssh-key";

/** Erzeugt mit golang.org/x/crypto/ssh (wie der Daemon); Fingerabdrücke von ssh.FingerprintSHA256. */
const keys = {
  ed25519: {
    key: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDzr5M3fhRpBKKyDEyj43bIW5WO10uFChfCjnjQ5Q4H+",
    fingerprint: "SHA256:ckx2D5E+4C6fe2ZIbx92vBuFsbyxT0T+hb29fJ7cbdg",
  },
  ecdsa384: {
    key: "ecdsa-sha2-nistp384 AAAAE2VjZHNhLXNoYTItbmlzdHAzODQAAAAIbmlzdHAzODQAAABhBAEdvedWgoPcjKDqIhW5nHP7B1UHyJlgxLYWLDxRDt79Raz9vs+JkOoX9sF/opfLLxeIkd9ZiY68QtATGvWZ91+XOgNIg6QOuA2uhn/rve87og3ECZn4IM2FMkrcv2349w==",
    fingerprint: "SHA256:vjTcKjOEmrjzhRfcJajrwQ2n0/afo5iQuz7sRIj9+NY",
  },
  rsa1024: {
    key: "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAAAgQDMptKCW9pjHLqvEbXF6YRhk5EhisN7MculHvnObffsAWB3UIkzV//0FyrPsBay9W3A4HTH/pjNkkJWQC4eARW5erMnGwVhUpg97I9aaaoIqX12lPv0UWSaXTTfizaSrT4gvw35XR8dxzbDHYHaORxUeP1CiFBFFRqYSI6ia1Cpkw==",
    fingerprint: "SHA256:EdWMgXExFRT1L6LTghV56DBiYEYvdYLSIfqKXUfnqaw",
  },
  rsa3072: {
    key: "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQDfUD46ZE3n6s9shIiOKG0jZ3ru3i/dM5V50i+JyA6YHQaiO3jPD2ZE+0kU/wLRldNcviYj8D84p90YgJjvTRarKOs1q2rxLNINU2YK5JLIkNrCixoSQxw7xs+vrO9y7PK+/FMPvqyy6PccvgMZ9mh+A5us5Da363ZJ1mltgeKvpUUq/hhd8YCiVi3AFV3m7p+8M6wa5ww9DkcBSLLuafu1yPhRD6eKUr2lZCU39B1Lb1KKlY3T2A/T/naZ9cVVjR429RCg/85peoUo1OYVoaa7ySZcl8sA7L5AlCp6CbQbwgwuKSjNzOSdsKFoHVAhrWADJGrHWBVPenWOCx3KL+JAHQNbaI0T3hFdCzuiZTIOVA+n57Pig+CTJOaWhekcVHIyPVhFTE/J8S/JPe4zp2AH9Qi2ZBAtTi7fEcjmuNAcLCkT9ZmY2f/3oZolRQ10ccOzB/IxFxy79X2R83eiJ1+hs8taz8mrsnu0E4l9guu61Akl4bqxtbOywxKRPtlPZkM=",
    fingerprint: "SHA256:KN6pNIkaPZnnIxpRGC0rtBnlSTy9f+DcoB3qOrH6CIo",
  },
};

describe("parseSshPublicKey", () => {
  it("berechnet Fingerabdrücke wie OpenSSH", () => {
    for (const name of ["ed25519", "ecdsa384", "rsa3072"] as const) {
      const result = parseSshPublicKey(`  ${keys[name].key} nutzer@pc  `);
      expect(result.ok, name).toBe(true);
      if (result.ok) {
        expect(result.key.fingerprint).toBe(keys[name].fingerprint);
        expect(result.key.publicKey).toBe(keys[name].key);
        expect(result.key.comment).toBe("nutzer@pc");
      }
    }
    const rsa = parseSshPublicKey(keys.rsa3072.key);
    expect(rsa.ok && rsa.key.bits).toBe(3072);
  });

  it("lehnt kurze RSA-Schlüssel, fremde Typen und kaputte Daten ab", () => {
    expect(parseSshPublicKey(keys.rsa1024.key)).toEqual({ ok: false, error: "rsa_too_short" });
    expect(parseSshPublicKey("ssh-dss AAAAB3NzaC1kc3M=")).toEqual({ ok: false, error: "unsupported_type" });
    expect(parseSshPublicKey("-----BEGIN OPENSSH PRIVATE KEY-----")).toEqual({
      ok: false,
      error: "invalid_format",
    });
    const [, data] = keys.ed25519.key.split(" ");
    expect(parseSshPublicKey(`ssh-rsa ${data}`)).toEqual({ ok: false, error: "invalid_format" });
    expect(parseSshPublicKey("ssh-ed25519 AAAA!")).toEqual({ ok: false, error: "invalid_format" });
    expect(parseSshPublicKey(`${keys.ed25519.key}\nssh-ed25519 x`)).toEqual({
      ok: false,
      error: "invalid_format",
    });
    expect(parseSshPublicKey("")).toEqual({ ok: false, error: "invalid_format" });
  });
});
