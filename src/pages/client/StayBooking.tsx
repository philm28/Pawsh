import { useEffect, useMemo, useState } from 'react';
import Modal from '../../components/ui/Modal';
import { useToast } from '../../contexts/ToastContext';
import { supabase, callEdgeFunction } from '../../lib/supabase';
import {
  canCancelStay,
  cancelConfirmation,
  stayHasStarted,
  stayStatusLabel,
} from '../../lib/stayCancellation';
import type { StayBooking } from '../../lib/types';

interface DayEntry {
  date: string; // yyyy-mm-dd
  visitCount: 3 | 4;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function buildDayRange(start: string, end: string): string[] {
  if (!start || !end) return [];
  const days: string[] = [];
  const [sy, sm, sd] = start.split('-').map(Number);
  const [ey, em, ed] = end.split('-').map(Number);
  // Construct with explicit y/m/d args (local time), never parse the raw
  // "yyyy-mm-dd" string directly — that gets read as UTC midnight and
  // shifts a day backward once rendered in a UTC-negative timezone.
  const cur = new Date(sy, sm - 1, sd);
  const last = new Date(ey, em - 1, ed);
  while (cur <= last) {
    days.push(`${cur.getFullYear()}-${pad(cur.getMonth() + 1)}-${pad(cur.getDate())}`);
    cur.setDate(cur.getDate() + 1);
  }
  return days;
}

function formatDisplayDate(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
}

function money(value: number | string): string {
  return Number(value).toFixed(2);
}

export default function StayBooking() {
  const { toast } = useToast();
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [dayEntries, setDayEntries] = useState<DayEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [bookings, setBookings] = useState<StayBooking[]>([]);
  const [bookingsLoading, setBookingsLoading] = useState(true);
  const [bookingsError, setBookingsError] = useState<string | null>(null);
  const [cancellingBooking, setCancellingBooking] = useState<StayBooking | null>(null);
  const [cancelling, setCancelling] = useState(false);

  const dayCount = useMemo(() => buildDayRange(startDate, endDate).length, [startDate, endDate]);
  const isValidRange = dayCount >= 3;

  function handleDateChange(newStart: string, newEnd: string) {
    setError(null);
    setStartDate(newStart);
    setEndDate(newEnd);
    const range = buildDayRange(newStart, newEnd);
    setDayEntries(range.map((date) => ({ date, visitCount: 3 })));
  }

  function toggleFourthVisit(date: string) {
    setDayEntries((prev) =>
      prev.map((d) => (d.date === date ? { ...d, visitCount: d.visitCount === 4 ? 3 : 4 } : d)),
    );
  }

  const totalPrice = dayEntries.reduce((sum, d) => sum + (d.visitCount === 4 ? 125 : 100), 0);
  const depositAmount = Math.round(totalPrice * 0.25 * 100) / 100;

  async function loadBookings() {
    setBookingsLoading(true);
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      setBookings([]);
      setBookingsLoading(false);
      return;
    }

    const { data, error: loadError } = await supabase
      .from('stay_bookings')
      .select('*')
      .eq('client_id', user.id)
      .order('start_date', { ascending: true });

    if (loadError) {
      setBookingsError(loadError.message);
    } else {
      setBookingsError(null);
      setBookings((data ?? []) as unknown as StayBooking[]);
    }
    setBookingsLoading(false);
  }

  useEffect(() => {
    loadBookings();
  }, []);

  async function confirmCancel() {
    if (!cancellingBooking) return;
    setCancelling(true);
    try {
      const response = await callEdgeFunction('cancel-stay-booking', {
        booking_id: cancellingBooking.id,
      });
      const result: {
        cancelled?: boolean;
        refunded?: boolean;
        refund_outcome?: string;
        refund_amount?: number | null;
        error?: string | null;
      } = await response.json();

      if (!response.ok || !result.cancelled) {
        toast(result.error ?? 'Failed to cancel stay.', 'error');
        setCancelling(false);
        return;
      }

      if (result.refund_outcome === 'refunded' && result.refund_amount != null) {
        toast(`Stay cancelled. $${Number(result.refund_amount).toFixed(2)} deposit refund is on its way.`, 'success');
      } else if (result.refund_outcome === 'deposit_kept') {
        toast('Stay cancelled. The deposit is not refunded within 7 days of the start date.', 'info');
      } else if (result.refund_outcome === 'refund_failed') {
        toast(result.error ?? 'Stay cancelled, but the deposit refund failed. Please contact Pawsh.', 'error');
      } else {
        toast('Stay cancelled.', 'success');
      }

      setCancellingBooking(null);
      await loadBookings();
    } catch (err: unknown) {
      toast(err instanceof Error ? err.message : 'Failed to cancel stay.', 'error');
    }
    setCancelling(false);
  }

  const confirmation = cancellingBooking ? cancelConfirmation(cancellingBooking) : null;

  async function handleBookStay() {
    setError(null);

    if (!isValidRange) {
      setError('Extended stays require a minimum of 3 days.');
      return;
    }

    setLoading(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) {
        setError('You must be signed in to book a stay.');
        setLoading(false);
        return;
      }

      const day_visit_counts: Record<string, number> = {};
      dayEntries.forEach((d) => {
        day_visit_counts[d.date] = d.visitCount;
      });

      const response = await callEdgeFunction('create-stay-deposit', {
        client_id: user.id,
        start_date: startDate,
        end_date: endDate,
        day_visit_counts,
        success_url: `${window.location.origin}/client/stays?booking=success`,
        cancel_url: `${window.location.origin}/client/stays?booking=cancelled`,
      });

      const result = await response.json();

      if (result.error) {
        setError(result.error);
        setLoading(false);
        return;
      }

      // Redirect to Stripe Checkout — same pattern as your existing walk-pack checkout flow
      window.location.href = result.checkout_url;
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Something went wrong booking your stay.');
      setLoading(false);
    }
  }

  return (
    <div className="max-w-2xl mx-auto px-4 py-8">
      <h1 className="font-serif text-3xl mb-2">Book an Extended Stay</h1>
      <p className="text-gray-600 mb-6">
        Extended stays require a minimum of 3 days. A 25% deposit locks in your dates today —
        the remaining balance is collected separately before your stay begins.
        <span className="block mt-2 text-sm text-amber-700">
          Deposits become non-refundable if you cancel within 7 days of your stay's start date.
        </span>
      </p>

      <div className="grid grid-cols-2 gap-4 mb-6">
        <label className="flex flex-col">
          <span className="text-sm font-medium mb-1">Start date</span>
          <input
            type="date"
            value={startDate}
            onChange={(e) => handleDateChange(e.target.value, endDate)}
            className="border rounded-lg px-3 py-2"
          />
        </label>
        <label className="flex flex-col">
          <span className="text-sm font-medium mb-1">End date</span>
          <input
            type="date"
            value={endDate}
            onChange={(e) => handleDateChange(startDate, e.target.value)}
            className="border rounded-lg px-3 py-2"
          />
        </label>
      </div>

      {startDate && endDate && !isValidRange && (
        <p className="text-red-600 text-sm mb-4">
          That's only {dayCount} day{dayCount === 1 ? '' : 's'} — extended stays need at least 3.
        </p>
      )}

      {isValidRange && (
        <div className="mb-6">
          <h2 className="font-medium mb-3">Daily visits</h2>
          <p className="text-sm text-gray-500 mb-3">
            Each day includes up to 3 visits at $100. Add a 4th visit for any day that needs it (+$25).
          </p>
          <div className="space-y-2">
            {dayEntries.map((d) => (
              <div key={d.date} className="flex items-center justify-between border rounded-lg px-4 py-3">
                <span>{formatDisplayDate(d.date)}</span>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={d.visitCount === 4}
                    onChange={() => toggleFourthVisit(d.date)}
                  />
                  Add 4th visit (+$25)
                </label>
                <span className="font-medium">${d.visitCount === 4 ? 125 : 100}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {isValidRange && (
        <div className="bg-amber-50 rounded-lg p-4 mb-6">
          <div className="flex justify-between text-sm mb-1">
            <span>Total stay cost</span>
            <span>${totalPrice.toFixed(2)}</span>
          </div>
          <div className="flex justify-between font-medium">
            <span>Deposit due today (25%)</span>
            <span>${depositAmount.toFixed(2)}</span>
          </div>
          <div className="flex justify-between text-sm text-gray-500">
            <span>Remaining balance (collected later)</span>
            <span>${(totalPrice - depositAmount).toFixed(2)}</span>
          </div>
        </div>
      )}

      {error && <p className="text-red-600 text-sm mb-4">{error}</p>}

      <button
        onClick={handleBookStay}
        disabled={!isValidRange || loading}
        className="w-full bg-yellow-500 hover:bg-yellow-600 disabled:bg-gray-300 text-white font-medium rounded-lg py-3"
      >
        {loading ? 'Redirecting to checkout…' : `Pay deposit & lock in dates`}
      </button>

      <div className="mt-10 pt-8 border-t border-gray-200">
        <h2 className="font-serif text-2xl mb-3">Your stays</h2>
        {bookingsError && <p className="text-red-600 text-sm mb-3">{bookingsError}</p>}
        {bookingsLoading ? (
          <p className="text-sm text-gray-500">Loading your stays…</p>
        ) : bookings.length === 0 ? (
          <p className="text-sm text-gray-500">You don't have any extended stays yet.</p>
        ) : (
          <div className="space-y-3">
            {bookings.map((booking) => {
              const status = stayStatusLabel(booking);
              const cancellable = canCancelStay(booking);
              const started = stayHasStarted(booking.start_date);
              return (
                <div key={booking.id} className="border rounded-lg p-4">
                  <div className="flex items-start justify-between gap-3 mb-2">
                    <div>
                      <div className="font-medium">
                        {formatDisplayDate(booking.start_date)} – {formatDisplayDate(booking.end_date)}
                      </div>
                      <div className="text-sm text-gray-500">
                        Deposit ${money(booking.deposit_amount)}
                        {booking.deposit_paid ? ' paid' : ' not paid yet'}
                        {' · '}
                        Total ${money(booking.total_price)}
                      </div>
                    </div>
                    <span className={`text-xs font-medium px-2 py-1 rounded-full shrink-0 ${status.color}`}>
                      {status.label}
                    </span>
                  </div>

                  {cancellable && (
                    <button
                      onClick={() => setCancellingBooking(booking)}
                      className="text-sm font-medium text-red-600 hover:text-red-700"
                    >
                      Cancel stay
                    </button>
                  )}

                  {!cancellable && started && (booking.status === 'confirmed' || booking.status === 'pending_deposit') && (
                    <p className="text-sm text-gray-400">
                      This stay has started, so it can no longer be canceled here.
                    </p>
                  )}

                  {booking.refund_outcome === 'refund_failed' && booking.refund_error && (
                    <p className="mt-2 text-sm text-red-600">{booking.refund_error}</p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <Modal
        open={!!cancellingBooking}
        onClose={() => { if (!cancelling) setCancellingBooking(null); }}
        title="Cancel stay"
        footer={
          <div className="flex gap-3">
            <button
              onClick={() => setCancellingBooking(null)}
              disabled={cancelling}
              className="flex-1 py-3 rounded-xl border border-gray-200 text-gray-700 text-sm font-medium hover:bg-gray-50 transition-colors disabled:opacity-60"
            >
              Keep stay
            </button>
            <button
              onClick={confirmCancel}
              disabled={cancelling}
              className="flex-1 py-3 rounded-xl bg-red-500 text-white text-sm font-semibold disabled:opacity-60 hover:bg-red-600 transition-colors"
            >
              {cancelling ? 'Cancelling…' : 'Yes, cancel stay'}
            </button>
          </div>
        }
      >
        <p className="text-gray-600 text-sm py-2">
          Are you sure you want to cancel the stay from{' '}
          <strong className="text-gray-900">
            {cancellingBooking ? formatDisplayDate(cancellingBooking.start_date) : ''}
          </strong>
          {' '}to{' '}
          <strong className="text-gray-900">
            {cancellingBooking ? formatDisplayDate(cancellingBooking.end_date) : ''}
          </strong>
          ?
        </p>
        {confirmation && (
          <div
            className={`mt-2 px-3 py-2.5 rounded-xl text-xs ${
              confirmation.depositRefunded
                ? 'bg-green-50 border border-green-100 text-green-700'
                : 'bg-amber-50 border border-amber-100 text-amber-800'
            }`}
          >
            {confirmation.message}
          </div>
        )}
      </Modal>
    </div>
  );
}
