import { fileURLToPath } from "node:url";

/** Update-Ordner des Test-Panels (statt /update im Container); bei E2E_BASE_URL über E2E_UPDATE_DIR anzugeben. */
export const E2E_UPDATE_DIR =
  process.env.E2E_UPDATE_DIR ?? fileURLToPath(new URL("../.update", import.meta.url));
