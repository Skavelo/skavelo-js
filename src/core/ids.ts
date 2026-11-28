/**
 * Whether a path segment is a record's ID, like 8213, cus_8Ka2xQ, INV-1042 or a UUID, rather than a
 * page of its own, like new, settings or check-in. The same rule learning uses to write :id in a
 * page's pattern (backend learning/crawler.ts, isIdSegment), so :id here stands for what it did there.
 */
export function isIdSegment(seg: string): boolean {
  if (!/\d/.test(seg)) return false;
  return (
    /^\d+$/.test(seg) ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(seg) ||
    /^[0-9a-z]{20,}$/i.test(seg) ||
    (/^[\w-]{16,}$/.test(seg) && /[a-z]/.test(seg) && /[A-Z]/.test(seg)) ||
    /^[a-z]{1,8}[_-][0-9a-z]+$/i.test(seg) ||
    (/^[0-9a-z]{6,}$/i.test(seg) && (seg.match(/\d/g) ?? []).length >= 2)
  );
}
