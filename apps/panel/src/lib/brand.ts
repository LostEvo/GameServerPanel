/** Initialen des Panel-Namens, max. zwei Zeichen. */
export function brandInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0]?.charAt(0) ?? ""}${words[1]?.charAt(0) ?? ""}`.toUpperCase();
  }
  const single = words[0] ?? "";
  const capitals = single.replace(/[^A-Z]/g, "");
  return (capitals.length >= 2 ? capitals.slice(0, 2) : single.slice(0, 2)).toUpperCase();
}
