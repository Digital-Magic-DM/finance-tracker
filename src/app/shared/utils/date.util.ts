/** Safe multi-format date parsing (handles Date, Firestore Timestamp {seconds}, strings, numbers). */
export function parseDateSafe(raw: unknown): Date | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (raw instanceof Date) {
    return isNaN(raw.getTime()) ? null : raw;
  }
  if (typeof raw === 'object' && raw !== null && 'seconds' in raw) {
    const secs = (raw as { seconds?: unknown }).seconds;
    if (typeof secs === 'number' && Number.isFinite(secs)) {
      const d = new Date(secs * 1000);
      return isNaN(d.getTime()) ? null : d;
    }
  }
  if (typeof raw === 'string') {
    const isoDateOnly = raw.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (isoDateOnly) {
      const d = new Date(
        Number(isoDateOnly[1]),
        Number(isoDateOnly[2]) - 1,
        Number(isoDateOnly[3])
      );
      return isNaN(d.getTime()) ? null : d;
    }
  }
  const parsed = new Date(raw as string | number);
  return isNaN(parsed.getTime()) ? null : parsed;
}

/** Formats a date into a local YYYY-MM-DD key without UTC midnight shift (safe in IST +05:30). */
export function toLocalDateKey(raw: unknown = new Date()): string {
  const d = parseDateSafe(raw);
  if (!d) return '';
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/** Parses YYYY-MM-DD at local start-of-day or end-of-day milliseconds. */
export function parseLocalDateBoundaryMs(dateStr: string, endOfDay = false): number | null {
  const match = (dateStr || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (match) {
    const d = new Date(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3]),
      endOfDay ? 23 : 0,
      endOfDay ? 59 : 0,
      endOfDay ? 59 : 0,
      endOfDay ? 999 : 0
    );
    return isNaN(d.getTime()) ? null : d.getTime();
  }
  const d = parseDateSafe(dateStr);
  if (!d) return null;
  if (endOfDay) {
    d.setHours(23, 59, 59, 999);
  } else {
    d.setHours(0, 0, 0, 0);
  }
  return d.getTime();
}
