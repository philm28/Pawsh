// Extended-stay cancellation dates.
//
// Stay dates are calendar dates, not timestamps. Compare them in
// America/Chicago (Frisco) so a late-evening cancellation is not pushed
// into the next day by UTC, which is the same bug the booking form avoids.
//
// The deposit is refunded only when the client cancels more than 7 calendar
// days before the start date. Canceling 7 days before, or closer, keeps the
// deposit. The start date itself is the first day of the stay, so the stay
// can no longer be canceled once that Chicago date has arrived.

export const BUSINESS_TIME_ZONE = "America/Chicago";

export const DEPOSIT_REFUND_CUTOFF_DAYS = 7;

export function chicagoCalendarDate(now: Date): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: BUSINESS_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;
  if (!year || !month || !day) {
    throw new Error("Could not read the current date in America/Chicago");
  }
  return `${year}-${month}-${day}`;
}

function dateOnly(value: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(value);
  if (!match) throw new Error("Invalid stay date");
  return match[1];
}

export function calendarDaysUntil(startDate: string, now: Date = new Date()): number {
  const today = chicagoCalendarDate(now);
  const startMs = Date.parse(`${dateOnly(startDate)}T00:00:00Z`);
  const todayMs = Date.parse(`${today}T00:00:00Z`);
  if (Number.isNaN(startMs) || Number.isNaN(todayMs)) {
    throw new Error("Invalid stay date");
  }
  return Math.round((startMs - todayMs) / 86_400_000);
}

export function stayHasStarted(startDate: string, now: Date = new Date()): boolean {
  return calendarDaysUntil(startDate, now) <= 0;
}

export function depositIsRefundable(startDate: string, now: Date = new Date()): boolean {
  return calendarDaysUntil(startDate, now) > DEPOSIT_REFUND_CUTOFF_DAYS;
}
