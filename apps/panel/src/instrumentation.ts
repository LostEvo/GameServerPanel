/** Läuft einmal beim Start des Next-Servers (nicht beim Build). */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") {
    return;
  }
  const { checkStartup } = await import("./server/startup");
  checkStartup();
}
