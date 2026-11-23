/**
 * Per-module factor that scales blamed lines up to the whole module (ARCHITECTURE §11):
 * `module_lines / blamed_module_lines`. A module with nothing blamed has factor 0: there is no
 * evidence about who owns it.
 */
export function extrapolate(
  moduleLines: ReadonlyMap<number, number>,
  blamedLines: ReadonlyMap<number, number>,
): Map<number, number> {
  const factors = new Map<number, number>();
  for (const [moduleId, total] of moduleLines) {
    const blamed = blamedLines.get(moduleId) ?? 0;
    factors.set(moduleId, blamed > 0 ? total / blamed : 0);
  }
  return factors;
}
