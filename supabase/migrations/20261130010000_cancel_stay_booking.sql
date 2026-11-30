/*
  # Cancel extended-stay bookings

  The August stay tables (stay_bookings, stay_booking_days) are used by the
  app but their original migration is not in this repository. This migration
  creates them if they are missing, then adds the cancellation record:

    - cancelled_at on the booking and on each day
    - refund_outcome: refunded, deposit_kept, no_deposit, or refund_failed
    - stripe_refund_id, refund_amount, and refund_error

  The deposit rule itself lives in cancel-stay-booking: more than 7 calendar
  days before the start (America/Chicago) refunds the deposit; 7 days or
  closer keeps it. A stay cannot be canceled once its start date has arrived.

  Writes that cancel a stay, record the refund, or mark the balance charged
  have to come from the service role. A canceled stay cannot be charged and
  cannot be reopened, including by a late deposit webhook.
*/

CREATE TABLE IF NOT EXISTS stay_bookings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  total_price NUMERIC(10, 2) NOT NULL,
  deposit_amount NUMERIC(10, 2) NOT NULL,
  deposit_paid BOOLEAN NOT NULL DEFAULT FALSE,
  balance_charged BOOLEAN NOT NULL DEFAULT FALSE,
  balance_amount NUMERIC(10, 2),
  stripe_customer_id TEXT,
  stripe_payment_method_id TEXT,
  stripe_deposit_payment_intent_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending_deposit',
  cancelled_at TIMESTAMPTZ,
  refund_outcome TEXT,
  stripe_refund_id TEXT,
  refund_amount NUMERIC(10, 2),
  refund_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS stay_booking_days (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id UUID NOT NULL REFERENCES stay_bookings(id) ON DELETE CASCADE,
  visit_date DATE NOT NULL,
  visit_count INTEGER NOT NULL CHECK (visit_count IN (3, 4)),
  day_rate NUMERIC(10, 2) NOT NULL CHECK (day_rate IN (100, 125)),
  status TEXT NOT NULL DEFAULT 'scheduled',
  cancelled_at TIMESTAMPTZ
);

ALTER TABLE stay_bookings ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;
ALTER TABLE stay_bookings ADD COLUMN IF NOT EXISTS refund_outcome TEXT;
ALTER TABLE stay_bookings ADD COLUMN IF NOT EXISTS stripe_refund_id TEXT;
ALTER TABLE stay_bookings ADD COLUMN IF NOT EXISTS refund_amount NUMERIC(10, 2);
ALTER TABLE stay_bookings ADD COLUMN IF NOT EXISTS refund_error TEXT;

ALTER TABLE stay_booking_days ADD COLUMN IF NOT EXISTS status TEXT;
ALTER TABLE stay_booking_days ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;

UPDATE stay_booking_days SET status = 'scheduled' WHERE status IS NULL;
ALTER TABLE stay_booking_days ALTER COLUMN status SET DEFAULT 'scheduled';

-- Replace any older status check so the cancellation states are allowed.
DO $$
DECLARE
  constraint_name text;
BEGIN
  FOR constraint_name IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND rel.relname = 'stay_bookings'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) ~* '\mstatus\M'
  LOOP
    EXECUTE format('ALTER TABLE public.stay_bookings DROP CONSTRAINT %I', constraint_name);
  END LOOP;
END $$;

ALTER TABLE stay_bookings DROP CONSTRAINT IF EXISTS stay_bookings_status_check;
ALTER TABLE stay_bookings
  ADD CONSTRAINT stay_bookings_status_check
  CHECK (status IN (
    'pending_deposit',
    'confirmed',
    'cancelled_refundable',
    'cancelled_nonrefundable',
    'completed'
  ));

ALTER TABLE stay_bookings DROP CONSTRAINT IF EXISTS stay_bookings_refund_outcome_check;
ALTER TABLE stay_bookings
  ADD CONSTRAINT stay_bookings_refund_outcome_check
  CHECK (
    refund_outcome IS NULL
    OR refund_outcome IN ('refunded', 'deposit_kept', 'no_deposit', 'refund_failed')
  );

DO $$
DECLARE
  constraint_name text;
BEGIN
  FOR constraint_name IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND rel.relname = 'stay_booking_days'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) ~* '\mstatus\M'
  LOOP
    EXECUTE format('ALTER TABLE public.stay_booking_days DROP CONSTRAINT %I', constraint_name);
  END LOOP;
END $$;

ALTER TABLE stay_booking_days DROP CONSTRAINT IF EXISTS stay_booking_days_status_check;
ALTER TABLE stay_booking_days
  ADD CONSTRAINT stay_booking_days_status_check
  CHECK (status IS NULL OR status IN ('scheduled', 'cancelled'));

CREATE INDEX IF NOT EXISTS stay_bookings_client_id_idx ON stay_bookings (client_id);
CREATE INDEX IF NOT EXISTS stay_bookings_start_date_idx ON stay_bookings (start_date);
CREATE INDEX IF NOT EXISTS stay_booking_days_booking_id_idx ON stay_booking_days (booking_id);

-- Same idea as guard_walk_payment_columns: payment and cancellation fields
-- are written by edge functions with the service role key.
CREATE OR REPLACE FUNCTION guard_stay_booking_cancel()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Nested checks so OLD is never read on INSERT. PL/pgSQL does not
  -- short-circuit AND, and OLD is unassigned for inserts.
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status IN ('cancelled_refundable', 'cancelled_nonrefundable')
       AND NEW.status IS DISTINCT FROM OLD.status
       AND NEW.status NOT IN ('cancelled_refundable', 'cancelled_nonrefundable') THEN
      RAISE EXCEPTION 'A canceled stay booking cannot be reopened';
    END IF;

    IF OLD.status IN ('cancelled_refundable', 'cancelled_nonrefundable')
       AND COALESCE(NEW.deposit_paid, FALSE)
       AND COALESCE(OLD.deposit_paid, FALSE) IS NOT TRUE THEN
      RAISE EXCEPTION 'Cannot record a deposit on a canceled stay booking; refund the Stripe payment';
    END IF;
  END IF;

  IF NEW.status IN ('cancelled_refundable', 'cancelled_nonrefundable')
     AND COALESCE(NEW.balance_charged, FALSE) THEN
    IF TG_OP = 'INSERT' THEN
      RAISE EXCEPTION 'Cannot charge the balance on a canceled stay booking';
    ELSIF COALESCE(OLD.balance_charged, FALSE) IS NOT TRUE THEN
      RAISE EXCEPTION 'Cannot charge the balance on a canceled stay booking';
    END IF;
  END IF;

  IF coalesce(auth.role(), '') IS DISTINCT FROM 'service_role' AND TG_OP = 'UPDATE' THEN
    IF NEW.status IS DISTINCT FROM OLD.status
       AND NEW.status IN ('cancelled_refundable', 'cancelled_nonrefundable') THEN
      RAISE EXCEPTION 'Stay bookings can only be canceled through the app';
    END IF;

    IF NEW.balance_charged IS DISTINCT FROM OLD.balance_charged
       OR NEW.cancelled_at IS DISTINCT FROM OLD.cancelled_at
       OR NEW.refund_outcome IS DISTINCT FROM OLD.refund_outcome
       OR NEW.stripe_refund_id IS DISTINCT FROM OLD.stripe_refund_id
       OR NEW.refund_amount IS DISTINCT FROM OLD.refund_amount
       OR NEW.refund_error IS DISTINCT FROM OLD.refund_error
       OR NEW.deposit_paid IS DISTINCT FROM OLD.deposit_paid THEN
      RAISE EXCEPTION 'Stay payment and cancellation details can only be changed by the system';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS stay_bookings_guard_cancel ON stay_bookings;
CREATE TRIGGER stay_bookings_guard_cancel
  BEFORE INSERT OR UPDATE ON stay_bookings
  FOR EACH ROW EXECUTE FUNCTION guard_stay_booking_cancel();

CREATE OR REPLACE FUNCTION guard_stay_booking_day_cancel()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND coalesce(auth.role(), '') IS DISTINCT FROM 'service_role'
     AND (
       NEW.status IS DISTINCT FROM OLD.status
       OR NEW.cancelled_at IS DISTINCT FROM OLD.cancelled_at
     ) THEN
    RAISE EXCEPTION 'Stay days can only be canceled through the app';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS stay_booking_days_guard_cancel ON stay_booking_days;
CREATE TRIGGER stay_booking_days_guard_cancel
  BEFORE UPDATE ON stay_booking_days
  FOR EACH ROW EXECUTE FUNCTION guard_stay_booking_day_cancel();

-- Marks the booking and every day in one transaction. Granted only to the
-- service role; cancel-stay-booking checks that the caller owns the booking
-- before it calls this.
CREATE OR REPLACE FUNCTION cancel_stay_booking_rows(
  p_booking_id UUID,
  p_client_id UUID,
  p_status TEXT,
  p_cancelled_at TIMESTAMPTZ,
  p_refund_outcome TEXT,
  p_stripe_refund_id TEXT,
  p_refund_amount NUMERIC,
  p_refund_error TEXT
)
RETURNS TABLE (
  out_id UUID,
  out_status TEXT,
  out_refund_outcome TEXT,
  out_refund_amount NUMERIC,
  out_cancelled_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_start date;
  v_status text;
BEGIN
  -- Output names are deliberately not id/status/cancelled_at. Those clash
  -- with the table columns inside this function.
  IF p_status NOT IN ('cancelled_refundable', 'cancelled_nonrefundable') THEN
    RAISE EXCEPTION 'Invalid cancellation status';
  END IF;

  IF p_refund_outcome NOT IN ('refunded', 'deposit_kept', 'no_deposit', 'refund_failed') THEN
    RAISE EXCEPTION 'Invalid refund outcome';
  END IF;

  SELECT b.start_date, b.status
  INTO v_start, v_status
  FROM stay_bookings b
  WHERE b.id = p_booking_id
    AND b.client_id = p_client_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Stay booking not found';
  END IF;

  IF v_status NOT IN ('pending_deposit', 'confirmed') THEN
    RAISE EXCEPTION 'Stay booking could not be canceled';
  END IF;

  -- Start date is the first day of the stay in Frisco local time.
  IF v_start <= (timezone('America/Chicago', now()))::date THEN
    RAISE EXCEPTION 'This stay has already started and can no longer be canceled';
  END IF;

  UPDATE stay_bookings
  SET
    status = p_status,
    cancelled_at = p_cancelled_at,
    refund_outcome = p_refund_outcome,
    stripe_refund_id = p_stripe_refund_id,
    refund_amount = p_refund_amount,
    refund_error = p_refund_error
  WHERE id = p_booking_id
    AND client_id = p_client_id;

  UPDATE stay_booking_days
  SET
    status = 'cancelled',
    cancelled_at = COALESCE(cancelled_at, p_cancelled_at)
  WHERE booking_id = p_booking_id;

  RETURN QUERY
  SELECT b.id, b.status, b.refund_outcome, b.refund_amount, b.cancelled_at
  FROM stay_bookings b
  WHERE b.id = p_booking_id;
END;
$$;

REVOKE ALL ON FUNCTION cancel_stay_booking_rows(UUID, UUID, TEXT, TIMESTAMPTZ, TEXT, TEXT, NUMERIC, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION cancel_stay_booking_rows(UUID, UUID, TEXT, TIMESTAMPTZ, TEXT, TEXT, NUMERIC, TEXT) FROM anon;
REVOKE ALL ON FUNCTION cancel_stay_booking_rows(UUID, UUID, TEXT, TIMESTAMPTZ, TEXT, TEXT, NUMERIC, TEXT) FROM authenticated;
GRANT EXECUTE ON FUNCTION cancel_stay_booking_rows(UUID, UUID, TEXT, TIMESTAMPTZ, TEXT, TEXT, NUMERIC, TEXT) TO service_role;

ALTER TABLE stay_bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE stay_booking_days ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "select_stay_bookings" ON stay_bookings;
CREATE POLICY "select_stay_bookings" ON stay_bookings
  FOR SELECT TO authenticated
  USING (
    client_id = auth.uid()
    OR EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role = 'admin')
  );

DROP POLICY IF EXISTS "insert_own_stay_bookings" ON stay_bookings;
CREATE POLICY "insert_own_stay_bookings" ON stay_bookings
  FOR INSERT TO authenticated
  WITH CHECK (
    client_id = auth.uid()
    AND status = 'pending_deposit'
    AND deposit_paid = FALSE
    AND balance_charged = FALSE
    AND cancelled_at IS NULL
    AND refund_outcome IS NULL
  );

DROP POLICY IF EXISTS "select_stay_booking_days" ON stay_booking_days;
CREATE POLICY "select_stay_booking_days" ON stay_booking_days
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM stay_bookings b
      WHERE b.id = stay_booking_days.booking_id
        AND (
          b.client_id = auth.uid()
          OR EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role = 'admin')
        )
    )
  );

DROP POLICY IF EXISTS "insert_own_stay_booking_days" ON stay_booking_days;
CREATE POLICY "insert_own_stay_booking_days" ON stay_booking_days
  FOR INSERT TO authenticated
  WITH CHECK (
    status IS NOT DISTINCT FROM 'scheduled'
    AND cancelled_at IS NULL
    AND EXISTS (
      SELECT 1 FROM stay_bookings b
      WHERE b.id = booking_id
        AND b.client_id = auth.uid()
        AND b.status = 'pending_deposit'
    )
  );
