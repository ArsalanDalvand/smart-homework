/**
 * Builds a deterministic, input-order-independent blind label map (`دانشجو #۰۱`, `دانشجو #۰۲`, ...).
 * Shared across backend reports/exports and frontend React panels so anonymized IDs always match.
 */
export function buildDeterministicBlindMap(userIds: string[]): Map<string, string> {
  const unique = Array.from(new Set(userIds.filter((id) => /^\d+$/.test(id))));
  unique.sort((a, b) => {
    const ba = BigInt(a);
    const bb = BigInt(b);
    return ba < bb ? -1 : ba > bb ? 1 : 0;
  });

  const padLen = Math.max(2, String(unique.length).length);
  const toFa = (n: number) =>
    String(n)
      .padStart(padLen, '0')
      .replaceAll(/[0-9]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]);

  const map = new Map<string, string>();
  unique.forEach((uid, idx) => {
    map.set(uid, `دانشجو #${toFa(idx + 1)}`);
  });
  return map;
}

/**
 * Escapes CSV cell values against RFC 4180 quoting and spreadsheet formula injection (=, +, -, @, \t, \r).
 */
export function escapeCsvCellSafe(value: unknown): string {
  const raw = value == null ? '' : String(value);
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${neutralized.replaceAll('"', '""')}"`;
}
