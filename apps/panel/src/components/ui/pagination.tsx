import Link from "next/link";
import type { Route } from "next";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { buttonVariants } from "./button";

/** Vor/Zurück-Blättern über Suchparameter; behält alle anderen Parameter bei. */
export function Pagination({
  page,
  pageCount,
  basePath,
  params,
  labels,
}: {
  page: number;
  pageCount: number;
  basePath: string;
  params: Record<string, string>;
  labels: { previous: string; next: string; status: string };
}) {
  if (pageCount <= 1) {
    return null;
  }
  const href = (target: number) => {
    const search = new URLSearchParams({ ...params, page: String(target) });
    return `${basePath}?${search.toString()}` as Route;
  };
  const disabled = "pointer-events-none opacity-40";
  return (
    <div className="flex items-center justify-between gap-3 border-t border-line px-4.5 py-3">
      <p className="text-sm text-fg-faint">{labels.status}</p>
      <div className="flex gap-2">
        <Link
          href={href(page - 1)}
          aria-disabled={page <= 1}
          className={cn(buttonVariants({ variant: "secondary", size: "sm" }), page <= 1 && disabled)}
        >
          <ChevronLeftIcon />
          {labels.previous}
        </Link>
        <Link
          href={href(page + 1)}
          aria-disabled={page >= pageCount}
          className={cn(buttonVariants({ variant: "secondary", size: "sm" }), page >= pageCount && disabled)}
        >
          {labels.next}
          <ChevronRightIcon />
        </Link>
      </div>
    </div>
  );
}
