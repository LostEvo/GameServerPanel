/** Rückgabe aller Formular-Actions; wird mit useActionState im Client ausgewertet. */
export type ActionState<TData = undefined> =
  | { status: "idle" }
  | { status: "success"; message?: string; data?: TData }
  | { status: "error"; message?: string; fieldErrors?: Record<string, string> };

export const idleState = { status: "idle" } as const satisfies ActionState;

export function formString(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value : "";
}

export function formBoolean(formData: FormData, key: string): boolean {
  const value = formData.get(key);
  return value === "on" || value === "true" || value === "1";
}

export function formStrings(formData: FormData, key: string): string[] {
  return formData.getAll(key).filter((value): value is string => typeof value === "string");
}
