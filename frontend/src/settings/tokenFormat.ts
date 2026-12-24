export function parseTokenCount(raw: string | number): number | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    return Math.round(raw);
  }
  const cleaned = String(raw || '').replace(/[,\s]/g, '');
  if (!cleaned) return null;
  const m = cleaned.match(/^(\d+(?:\.\d+)?)([km])?$/i);
  if (!m) return null;
  const base = Number(m[1]);
  const unit = (m[2] || '').toLowerCase();
  const mult = unit === 'm' ? 1000000 : unit === 'k' ? 1000 : 1;
  const val = Math.round(base * mult);
  if (!Number.isFinite(val) || val <= 0) return null;
  return val;
}

export function formatTokenCompact(n: number): string {
  if (n >= 1000000) return `${+(n / 1000000).toFixed(2)}M`;
  if (n >= 1000) return `${+(n / 1000).toFixed(1)}k`;
  return String(n);
}
