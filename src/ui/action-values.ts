/**
 * An action input as the visitor reads it on the approval card: dates the way their own clock
 * shows them ("Tue, Dec 1, 2:00 PM"), true and false as Yes and No. What's sent is unchanged.
 */
export function displayValue(
  value: unknown,
  opts: { locale?: string; timeZone?: string; now?: Date } = {},
): string {
  if (value === true) return 'Yes';
  if (value === false) return 'No';
  const text = String(value);
  const now = opts.now ?? new Date();

  // A date and time: the moment it stands for, in the visitor's time zone.
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/.test(text)) {
    const at = new Date(text);
    if (isNaN(at.getTime())) return text;
    const year = yearIn(at, opts.timeZone);
    return at.toLocaleString(opts.locale, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      ...(year !== yearIn(now, opts.timeZone) ? { year: 'numeric' } : {}),
      hour: 'numeric',
      minute: '2-digit',
      ...(opts.timeZone ? { timeZone: opts.timeZone } : {}),
    });
  }

  // A date alone is a day on the calendar, not a moment: shown as written, never shifted a day.
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (day) {
    const [y, m, d] = day.slice(1).map(Number);
    const at = new Date(Date.UTC(y, m - 1, d, 12));
    if (at.getUTCMonth() !== m - 1) return text;
    return at.toLocaleDateString(opts.locale, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      ...(y !== yearIn(now, opts.timeZone) ? { year: 'numeric' } : {}),
      timeZone: 'UTC',
    });
  }
  return text;
}

function yearIn(at: Date, timeZone?: string): number {
  return Number(at.toLocaleString('en-US', { year: 'numeric', ...(timeZone ? { timeZone } : {}) }));
}

/**
 * An input with the name of the record it points at, when Skavelo knows it: "Maya Brooks
 * (at_813)". The ID stays, since it's what will be sent.
 */
export function displayInput(value: unknown, label?: string): string {
  const shown = displayValue(value);
  const name = label?.trim();
  return name && name !== shown ? `${name} (${shown})` : shown;
}
