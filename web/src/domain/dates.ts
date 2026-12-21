export const TIME_ZONE = 'America/Sao_Paulo';

function offsetMinutes(utcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(utcMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return Math.round((asUtc - utcMs) / 60000);
}

/**
 * Converte "YYYY-MM-DD HH:mm" (sem fuso, horário de São Paulo) em ISO com
 * deslocamento. Retorna null para vazio ou "-"; lança erro para formato inválido.
 */
export function parseShopeeDate(value: string | null | undefined): string | null {
  const v = (value ?? '').trim();
  if (!v || /^[-–—]$/.test(v)) return null;
  const m = v.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) throw new Error(`Data inválida: "${v}"`);
  const [, y, mo, d, h, mi, s] = m.map(Number) as unknown as number[];
  const wall = Date.UTC(y, mo - 1, d, h, mi, s || 0);
  let utc = wall - offsetMinutes(wall, TIME_ZONE) * 60000;
  utc = wall - offsetMinutes(utc, TIME_ZONE) * 60000;
  const off = offsetMinutes(utc, TIME_ZONE);
  const sign = off <= 0 ? '-' : '+';
  const abs = Math.abs(off);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${y}-${pad(mo)}-${pad(d)}T${pad(h)}:${pad(mi)}:${pad(s || 0)}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

const dateTime = new Intl.DateTimeFormat('pt-BR', { timeZone: TIME_ZONE, dateStyle: 'short', timeStyle: 'short' });
const dateOnly = new Intl.DateTimeFormat('pt-BR', { timeZone: TIME_ZONE, day: '2-digit', month: '2-digit' });

export function fmtDateTime(v: string | Date | null | undefined): string {
  return v ? dateTime.format(new Date(v)) : '—';
}

export function fmtDay(v: string | Date | null | undefined): string {
  return v ? dateOnly.format(new Date(v)) : '—';
}

/** "2026-12-21T10:00" (input datetime-local, horário de SP) → ISO com fuso. */
export function localInputToIso(v: string): string | null {
  return v ? parseShopeeDate(v.replace('T', ' ')) : null;
}

export function isoToLocalInput(v: string | null | undefined): string {
  if (!v) return '';
  const parts = new Intl.DateTimeFormat('sv-SE', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(v));
  return parts.replace(' ', 'T');
}
