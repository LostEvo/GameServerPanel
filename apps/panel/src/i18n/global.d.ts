import type messages from "../../messages/de.json";
import type { Locale } from "@gsp/shared";

declare module "next-intl" {
  interface AppConfig {
    Locale: Locale;
    Messages: typeof messages;
  }
}
