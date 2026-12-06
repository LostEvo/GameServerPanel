import { base } from "@gsp/config/eslint";
import nextVitals from "eslint-config-next/core-web-vitals";

const config = [
  // Next-Regeln zuerst, damit die typisierte TypeScript-Konfiguration aus `base` den Parser bestimmt.
  ...nextVitals,
  ...base,
  {
    settings: {
      next: { rootDir: import.meta.dirname },
    },
  },
];

export default config;
