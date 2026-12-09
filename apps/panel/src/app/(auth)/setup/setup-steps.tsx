import { getTranslations } from "next-intl/server";
import { cn } from "@/lib/utils";

/** Fortschritt des Assistenten: Konto → Node → Installation. */
export async function SetupSteps({ current }: { current: 1 | 2 | 3 }) {
  const t = await getTranslations("setup.steps");
  const steps = [t("account"), t("node"), t("install")];
  return (
    <ol className="mb-5 flex gap-1.5 text-xs" aria-label={t("label")}>
      {steps.map((label, index) => {
        const step = index + 1;
        return (
          <li
            key={label}
            aria-current={step === current ? "step" : undefined}
            className={cn(
              "flex-1 rounded-md border px-2 py-1.5 text-center",
              step === current
                ? "border-accent/50 bg-accent/10 text-fg"
                : step < current
                  ? "border-line text-fg-muted"
                  : "border-line text-fg-faint",
            )}
          >
            {step}. {label}
          </li>
        );
      })}
    </ol>
  );
}
