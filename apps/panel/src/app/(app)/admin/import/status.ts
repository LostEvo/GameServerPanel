import type { ImportStatus } from "@gsp/db";

export const RUN_STATUS_TONE = {
  PREVIEW: "info",
  RUNNING: "warning",
  COMPLETED: "positive",
  FAILED: "negative",
} as const satisfies Record<ImportStatus, "info" | "warning" | "positive" | "negative">;
