import { test as setup } from "@playwright/test";
import { ADMIN, ADMIN_STATE, login } from "./helpers";

setup("Admin anmelden", async ({ page }) => {
  await login(page, ADMIN.username, ADMIN.password);
  await page.context().storageState({ path: ADMIN_STATE });
});
