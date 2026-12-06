import { z } from "zod";

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 256;

/** Benutzernamen erscheinen im SFTP-Login ("<username>.<shortId>") und dürfen daher keinen Punkt enthalten. */
export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(32)
  .regex(/^[a-z0-9][a-z0-9_-]*$/, "Nur Kleinbuchstaben, Ziffern, _ und -; Beginn mit Buchstabe oder Ziffer.");

export const emailSchema = z.string().trim().toLowerCase().max(191).pipe(z.email());

export const passwordSchema = z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH);
