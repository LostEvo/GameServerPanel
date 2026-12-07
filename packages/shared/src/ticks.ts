const NICE_STEPS = [1, 2, 2.5, 5, 10] as const;

/**
 * Gleichmäßige Achsenwerte ab 0 für Byte-Größen, deren Schrittweite in der passenden Binäreinheit
 * (KiB, MiB, GiB …) rund ist, z. B. 0, 2, 4, 6 MiB/s. Der letzte Wert ist ≥ max.
 */
export function byteTicks(max: number, targetCount = 4): number[] {
  if (!Number.isFinite(max) || max <= 0) {
    return [0, 1024];
  }
  const unit = 1024 ** Math.max(0, Math.floor(Math.log(max) / Math.log(1024)));
  const raw = max / unit / targetCount;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const factor = NICE_STEPS.find((step) => step * magnitude >= raw) ?? 10;
  // Unterhalb von 1 KiB keine Bruchteile von Bytes: sonst ergeben gerundete Beschriftungen Doppelte.
  const step = Math.max(factor * magnitude * unit, unit === 1 ? 1 : 0);
  const count = Math.ceil(max / step - 1e-9);
  return Array.from({ length: count + 1 }, (_, index) => index * step);
}
