import type { StayBooking } from './types';
import {
  calendarDaysUntil,
  depositIsRefundable,
  stayHasStarted,
} from '../../supabase/functions/_shared/stayCancellation';

export { calendarDaysUntil, depositIsRefundable, stayHasStarted };

const CANCELLED_STATUSES = new Set<StayBooking['status']>([
  'cancelled_refundable',
  'cancelled_nonrefundable',
]);

export function canCancelStay(
  booking: Pick<StayBooking, 'status' | 'start_date'>,
  now: Date = new Date(),
): boolean {
  if (booking.status !== 'pending_deposit' && booking.status !== 'confirmed') return false;
  return !stayHasStarted(booking.start_date, now);
}

export function canChargeStayBalance(booking: Pick<
  StayBooking,
  'status' | 'deposit_paid' | 'balance_charged' | 'total_price' | 'deposit_amount'
>): boolean {
  if (CANCELLED_STATUSES.has(booking.status)) return false;
  if (!booking.deposit_paid || booking.balance_charged) return false;
  return Number(booking.total_price) - Number(booking.deposit_amount) > 0;
}

export function stayStatusLabel(booking: Pick<StayBooking, 'status' | 'refund_outcome'>): {
  label: string;
  color: string;
} {
  if (CANCELLED_STATUSES.has(booking.status)) {
    switch (booking.refund_outcome) {
      case 'refunded':
        return { label: 'Cancelled (deposit refunded)', color: 'bg-gray-100 text-gray-500' };
      case 'deposit_kept':
        return { label: 'Cancelled (deposit kept)', color: 'bg-red-100 text-red-600' };
      case 'no_deposit':
        return { label: 'Cancelled (no deposit paid)', color: 'bg-gray-100 text-gray-500' };
      case 'refund_failed':
        return { label: 'Cancelled (refund failed)', color: 'bg-red-100 text-red-600' };
      default:
        break;
    }
  }

  switch (booking.status) {
    case 'pending_deposit':
      return { label: 'Awaiting deposit', color: 'bg-gray-100 text-gray-600' };
    case 'confirmed':
      return { label: 'Confirmed', color: 'bg-blue-100 text-blue-700' };
    case 'cancelled_refundable':
      return { label: 'Cancelled (refunded)', color: 'bg-gray-100 text-gray-500' };
    case 'cancelled_nonrefundable':
      return { label: 'Cancelled (deposit kept)', color: 'bg-red-100 text-red-600' };
    case 'completed':
      return { label: 'Completed', color: 'bg-green-100 text-green-700' };
  }
}

export function cancelConfirmation(
  booking: Pick<StayBooking, 'start_date' | 'deposit_paid' | 'deposit_amount' | 'balance_charged'>,
  now: Date = new Date(),
): { depositRefunded: boolean; message: string } {
  const amount = Number(booking.deposit_amount).toFixed(2);
  const balanceSentence = booking.balance_charged
    ? ' The remaining balance was already charged, and canceling does not refund that charge. Contact Pawsh if it should be reviewed.'
    : ' The remaining balance will not be charged.';

  if (!booking.deposit_paid) {
    return {
      depositRefunded: false,
      message: `Your deposit has not been paid, so there is nothing to refund.${balanceSentence}`,
    };
  }

  if (depositIsRefundable(booking.start_date, now)) {
    return {
      depositRefunded: true,
      message: `You are canceling more than 7 days before the start date, so your $${amount} deposit will be refunded to your original payment method.${balanceSentence}`,
    };
  }

  return {
    depositRefunded: false,
    message: `You are canceling within 7 days of the start date, so your $${amount} deposit will not be refunded.${balanceSentence}`,
  };
}
