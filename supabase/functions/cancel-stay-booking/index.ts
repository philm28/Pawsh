import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import Stripe from "npm:stripe@17.7.0";
import {
  depositIsRefundable,
  stayHasStarted,
} from "../_shared/stayCancellation.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

const CANCELLABLE_STATUSES = ["pending_deposit", "confirmed"];

interface StayBookingRow {
  id: string;
  client_id: string;
  start_date: string;
  status: string;
  deposit_paid: boolean;
  deposit_amount: number | string;
  balance_charged: boolean;
  stripe_deposit_payment_intent_id: string | null;
  refund_outcome: string | null;
  refund_amount: number | string | null;
  cancelled_at: string | null;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function stripeErrorCode(err: unknown): string | null {
  if (err && typeof err === "object" && "code" in err && typeof err.code === "string") {
    return err.code;
  }
  return null;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return "Something went wrong canceling this stay.";
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const stripeKey = Deno.env.get("STRIPE_SECRET_KEY")!;

    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return json({ error: "Unauthorized" }, 401);
    }

    const callerClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: { user } } = await callerClient.auth.getUser();
    if (!user) {
      return json({ error: "Unauthorized" }, 401);
    }

    const { booking_id } = await req.json();
    if (!booking_id || typeof booking_id !== "string") {
      return json({ error: "Missing booking_id" }, 400);
    }

    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { data: booking, error: bookingErr } = await admin
      .from("stay_bookings")
      .select("id, client_id, start_date, status, deposit_paid, deposit_amount, balance_charged, stripe_deposit_payment_intent_id, refund_outcome, refund_amount, cancelled_at")
      .eq("id", booking_id)
      .eq("client_id", user.id)
      .maybeSingle();

    if (bookingErr || !booking) {
      return json({ error: "Stay booking not found" }, 404);
    }

    const stay = booking as StayBookingRow;

    if (!CANCELLABLE_STATUSES.includes(stay.status)) {
      return json({ error: "This stay is already canceled or completed." }, 400);
    }

    if (stayHasStarted(stay.start_date)) {
      return json({ error: "This stay has already started and can no longer be canceled." }, 400);
    }

    const refundableByPolicy = depositIsRefundable(stay.start_date);
    const stripe = new Stripe(stripeKey);
    const paymentIntentId = stay.stripe_deposit_payment_intent_id;
    let depositCaptured = stay.deposit_paid === true;
    let openPaymentIntent: Stripe.PaymentIntent | null = null;

    if (paymentIntentId) {
      try {
        const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId);
        if (paymentIntent.status === "succeeded") {
          depositCaptured = true;
        } else if (paymentIntent.status === "processing") {
          depositCaptured = stay.deposit_paid === true;
        } else {
          depositCaptured = false;
          openPaymentIntent = paymentIntent;
        }
      } catch (stripeErr) {
        console.error("Could not read deposit payment intent:", errorMessage(stripeErr));
      }
    }

    let refundOutcome: "refunded" | "deposit_kept" | "no_deposit" | "refund_failed";
    let stripeRefundId: string | null = null;
    let refundAmount: number | null = null;
    let refundError: string | null = null;

    if (!depositCaptured) {
      refundOutcome = "no_deposit";
      const cancelable = [
        "requires_payment_method",
        "requires_confirmation",
        "requires_action",
        "requires_capture",
      ];
      if (openPaymentIntent && cancelable.includes(openPaymentIntent.status)) {
        try {
          await stripe.paymentIntents.cancel(openPaymentIntent.id);
        } catch (stripeErr) {
          console.error("Could not cancel an open deposit payment:", errorMessage(stripeErr));
        }
      }
    } else if (!refundableByPolicy) {
      refundOutcome = "deposit_kept";
    } else if (!paymentIntentId) {
      refundOutcome = "refund_failed";
      refundError = "The deposit was paid, but this booking has no Stripe payment to refund.";
    } else {
      try {
        const refund = await stripe.refunds.create(
          { payment_intent: paymentIntentId },
          { idempotencyKey: `stay-cancel-${stay.id}` },
        );
        if (refund.status === "succeeded" || refund.status === "pending") {
          refundOutcome = "refunded";
          stripeRefundId = refund.id;
          refundAmount = refund.amount / 100;
        } else {
          refundOutcome = "refund_failed";
          refundError = `Stripe refund status: ${refund.status ?? "unknown"}`;
        }
      } catch (stripeErr) {
        if (stripeErrorCode(stripeErr) === "charge_already_refunded") {
          refundOutcome = "refunded";
          refundAmount = Number(stay.deposit_amount);
        } else {
          console.error("Stripe refund failed:", errorMessage(stripeErr));
          refundOutcome = "refund_failed";
          refundError = errorMessage(stripeErr);
        }
      }
    }

    const nextStatus = refundOutcome === "deposit_kept"
      ? "cancelled_nonrefundable"
      : "cancelled_refundable";
    const cancelledAt = new Date().toISOString();

    const { data: canceledRows, error: cancelErr } = await admin.rpc("cancel_stay_booking_rows", {
      p_booking_id: stay.id,
      p_client_id: user.id,
      p_status: nextStatus,
      p_cancelled_at: cancelledAt,
      p_refund_outcome: refundOutcome,
      p_stripe_refund_id: stripeRefundId,
      p_refund_amount: refundAmount,
      p_refund_error: refundError,
    });

    const canceled = Array.isArray(canceledRows)
      ? canceledRows[0]
      : canceledRows;

    if (cancelErr || !canceled) {
      const { data: current } = await admin
        .from("stay_bookings")
        .select("status, refund_outcome, refund_amount")
        .eq("id", stay.id)
        .eq("client_id", user.id)
        .maybeSingle();

      if (current && String(current.status).startsWith("cancelled")) {
        return json({
          cancelled: true,
          refunded: current.refund_outcome === "refunded",
          refund_outcome: current.refund_outcome,
          refund_amount: current.refund_amount == null ? null : Number(current.refund_amount),
        });
      }

      const detail = cancelErr?.message ?? "Stay booking could not be canceled";
      if (refundOutcome === "refunded") {
        return json({
          error: `The deposit was refunded, but the booking could not be marked canceled. ${detail}`,
        }, 500);
      }
      return json({ error: detail }, 500);
    }

    return json({
      cancelled: true,
      refunded: refundOutcome === "refunded",
      refund_outcome: refundOutcome,
      refund_amount: refundAmount,
      error: refundError,
    });
  } catch (err) {
    console.error("Cancel stay error:", errorMessage(err));
    return json({ error: errorMessage(err) }, 500);
  }
});
