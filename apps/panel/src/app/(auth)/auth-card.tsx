import type { ReactNode } from "react";
import { Card } from "@/components/ui/card";

export function AuthCard({
  title,
  description,
  children,
  footer,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <>
      <Card className="p-6">
        <div className="mb-5 space-y-1">
          <h1 className="text-lg text-fg">{title}</h1>
          {description ? <p className="text-sm text-fg-muted">{description}</p> : null}
        </div>
        {children}
      </Card>
      {footer ? <div className="mt-4 text-center text-sm text-fg-faint">{footer}</div> : null}
    </>
  );
}
