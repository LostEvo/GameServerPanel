import { describe, expect, it } from "vitest";
import {
  base32Decode,
  base32Encode,
  generateTotp,
  generateTotpSecret,
  hotp,
  totpUri,
  verifyTotp,
} from "./totp";

// Testvektoren aus RFC 4226 (Anhang D) und RFC 6238 (Anhang B, SHA1)
const RFC_SECRET = Buffer.from("12345678901234567890", "ascii");
const RFC_SECRET_BASE32 = base32Encode(RFC_SECRET);

describe("Base32", () => {
  it("kodiert und dekodiert verlustfrei", () => {
    expect(base32Encode(Buffer.from("foobar"))).toBe("MZXW6YTBOI");
    expect(base32Decode("MZXW6YTBOI").toString()).toBe("foobar");
    expect(base32Decode("mzxw 6ytb-oi").toString()).toBe("foobar");
    expect(() => base32Decode("1!")).toThrow();
  });
});

describe("HOTP/TOTP", () => {
  it("erfüllt RFC 4226", () => {
    const expected = [
      "755224",
      "287082",
      "359152",
      "969429",
      "338314",
      "254676",
      "287922",
      "162583",
      "399871",
      "520489",
    ];
    expected.forEach((code, counter) => {
      expect(hotp(RFC_SECRET, counter)).toBe(code);
    });
  });

  it("erfüllt RFC 6238 (6 Stellen)", () => {
    expect(generateTotp(RFC_SECRET_BASE32, 59_000)).toBe("287082");
    expect(generateTotp(RFC_SECRET_BASE32, 1_111_111_109_000)).toBe("081804");
    expect(generateTotp(RFC_SECRET_BASE32, 1_234_567_890_000)).toBe("005924");
    expect(generateTotp(RFC_SECRET_BASE32, 2_000_000_000_000)).toBe("279037");
  });

  it("akzeptiert ±1 Schritt und verhindert Wiederverwendung", () => {
    const secret = generateTotpSecret();
    const now = 1_700_000_000_000;
    const previous = generateTotp(secret, now - 30_000);
    const step = verifyTotp(secret, previous, { time: now });
    expect(step).not.toBeNull();
    expect(verifyTotp(secret, previous, { time: now, lastUsedStep: step })).toBeNull();
    expect(verifyTotp(secret, generateTotp(secret, now - 90_000), { time: now })).toBeNull();
    expect(verifyTotp(secret, "12345", { time: now })).toBeNull();
    expect(verifyTotp(secret, "abcdef", { time: now })).toBeNull();
  });

  it("baut eine otpauth-URI", () => {
    const uri = totpUri("ABC", "admin@example.com", "Game Panel");
    expect(uri).toBe(
      "otpauth://totp/Game%20Panel%3Aadmin%40example.com?secret=ABC&issuer=Game+Panel&algorithm=SHA1&digits=6&period=30",
    );
  });
});
