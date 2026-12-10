/** The open-source build's version.ts: no download site to check, so never a newer version to tell of. */
export function newerThan(a: string, b: string): boolean {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

export async function newerNote(): Promise<string | undefined> {
  return undefined;
}
