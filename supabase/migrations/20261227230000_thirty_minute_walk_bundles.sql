-- Add 30-minute monthly walk bundles and duration-specific walk credits.
--
-- Existing 45-minute tiers keep their IDs so current subscriptions stay valid:
--   bundle_5 / bundle_10 / bundle_20     — 45-minute walks
-- New 30-minute tiers:
--   bundle_5_30:  5 x 30-min walk credits/mo  — $170/mo ($34/credit)
--   bundle_10_30: 10 x 30-min walk credits/mo — $320/mo ($32/credit)
--   bundle_20_30: 20 x 30-min walk credits/mo — $560/mo ($28/credit)
--
-- Existing credit lots default to 45 minutes, matching the original bundles
-- and the $50 one-time walk packs.

ALTER TABLE client_bundle_subscriptions
  DROP CONSTRAINT IF EXISTS client_bundle_subscriptions_tier_check;

ALTER TABLE client_bundle_subscriptions
  ADD CONSTRAINT client_bundle_subscriptions_tier_check
  CHECK (tier IN (
    'bundle_5', 'bundle_10', 'bundle_20',
    'bundle_5_30', 'bundle_10_30', 'bundle_20_30'
  ));

ALTER TABLE credit_lots
  ADD COLUMN IF NOT EXISTS duration_minutes INTEGER NOT NULL DEFAULT 45;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'credit_lots_duration_minutes_check'
      AND conrelid = 'public.credit_lots'::regclass
  ) THEN
    ALTER TABLE credit_lots
      ADD CONSTRAINT credit_lots_duration_minutes_check
      CHECK (duration_minutes IN (30, 45));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS credit_lots_client_duration_active_idx
  ON credit_lots (client_id, duration_minutes, expires_at)
  WHERE remaining > 0 AND voided_at IS NULL;

CREATE OR REPLACE FUNCTION public.book_walk_with_credit(
  p_client_id uuid,
  p_dog_id uuid,
  p_scheduled_date date,
  p_scheduled_time time without time zone,
  p_duration_minutes integer,
  p_client_notes text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_lot_id UUID;
  v_walk_id UUID;
  v_caller UUID := auth.uid();
  v_is_admin BOOLEAN;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'not_authenticated';
  END IF;

  SELECT EXISTS (SELECT 1 FROM profiles WHERE id = v_caller AND role = 'admin') INTO v_is_admin;

  IF v_caller <> p_client_id AND NOT v_is_admin THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;

  IF p_duration_minutes NOT IN (30, 45) THEN
    RAISE EXCEPTION 'invalid_duration';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM dogs WHERE id = p_dog_id AND owner_id = p_client_id) THEN
    RAISE EXCEPTION 'dog_not_owned_by_client';
  END IF;

  SELECT id INTO v_lot_id
  FROM credit_lots
  WHERE client_id = p_client_id
    AND remaining > 0
    AND voided_at IS NULL
    AND expires_at > NOW()
    AND duration_minutes = p_duration_minutes
  ORDER BY expires_at ASC
  LIMIT 1
  FOR UPDATE SKIP LOCKED;

  IF v_lot_id IS NULL THEN
    RAISE EXCEPTION 'no_credits_available';
  END IF;

  UPDATE credit_lots SET remaining = remaining - 1 WHERE id = v_lot_id;

  INSERT INTO walks (
    dog_id, client_id, scheduled_date, scheduled_time, duration_minutes,
    status, payment_status, price, walker_notes
  ) VALUES (
    p_dog_id, p_client_id, p_scheduled_date, p_scheduled_time, p_duration_minutes,
    'scheduled', 'paid', 0, NULLIF(p_client_notes, '')
  ) RETURNING id INTO v_walk_id;

  RETURN v_walk_id;
END;
$function$;
