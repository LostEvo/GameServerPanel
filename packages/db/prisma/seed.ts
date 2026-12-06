import { resolve } from "node:path";
import { config } from "dotenv";
import { SETTINGS_KEYS, defaultSettings, emailSchema, passwordSchema, usernameSchema } from "@gsp/shared";
import { hashPassword } from "@gsp/shared/password";
import { createDatabaseClient } from "../src/client";
import { seedDefaultEggs } from "../src/default-eggs";

config({
  path: [resolve(import.meta.dirname, "../.env"), resolve(import.meta.dirname, "../../../.env")],
  quiet: true,
});

/**
 * Idempotenter Seed:
 * 1. legt fehlende Einstellungs-Abschnitte mit Standardwerten an (bestehende bleiben unverändert),
 * 2. legt fehlende Standard-Nests und -Eggs (Minecraft, Garry's Mod, FiveM) an,
 * 3. legt einen Root-Admin an, wenn es noch keinen gibt und SEED_ADMIN_* gesetzt sind.
 */
async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL ist nicht gesetzt.");
  }
  const db = createDatabaseClient({ url, connectionLimit: 2 });

  try {
    for (const key of SETTINGS_KEYS) {
      await db.setting.upsert({
        where: { key },
        create: { key, value: defaultSettings(key) },
        update: {},
      });
    }
    console.warn(`Einstellungen geprüft (${SETTINGS_KEYS.length} Abschnitte).`);

    const eggs = await seedDefaultEggs(db);
    console.warn(`Standard-Eggs geprüft (${eggs.nests} Nests und ${eggs.eggs} Eggs neu angelegt).`);

    const existingRoot = await db.user.count({ where: { rootAdmin: true } });
    if (existingRoot > 0) {
      console.warn("Root-Admin existiert bereits, übersprungen.");
      return;
    }

    const rawEmail = process.env.SEED_ADMIN_EMAIL;
    const rawUsername = process.env.SEED_ADMIN_USERNAME;
    const rawPassword = process.env.SEED_ADMIN_PASSWORD;
    if (!rawEmail || !rawUsername || !rawPassword) {
      console.warn(
        "Kein Root-Admin vorhanden. Setze SEED_ADMIN_EMAIL, SEED_ADMIN_USERNAME und SEED_ADMIN_PASSWORD.",
      );
      return;
    }

    const email = emailSchema.parse(rawEmail);
    const username = usernameSchema.parse(rawUsername);
    const password = passwordSchema.parse(rawPassword);

    await db.user.create({
      data: {
        email,
        username,
        passwordHash: await hashPassword(password),
        passwordChangedAt: new Date(),
        emailVerifiedAt: new Date(),
        rootAdmin: true,
      },
    });
    console.warn(`Root-Admin "${username}" angelegt.`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
