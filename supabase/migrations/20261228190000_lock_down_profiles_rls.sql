-- Lock down public.profiles so signed-in users cannot read other people's
-- email/phone, and cannot escalate role or flip needs_review/active.
-- Counterpart names/roles remain available through public.profile_public.

-- Live Pawsh currently has needs_review/active even though earlier git
-- migrations never added them. Keep this migration safe on both schemas.
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS needs_review boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS active boolean NOT NULL DEFAULT true;

-- Drop the policy that exposed every profile row to every authenticated user.
DROP POLICY IF EXISTS "select_all_profiles" ON public.profiles;

-- Live currently relies on select_all_profiles for own-row reads; git's
-- original schema created select_own_profile. Recreate it either way.
DROP POLICY IF EXISTS "select_own_profile" ON public.profiles;
CREATE POLICY "select_own_profile" ON public.profiles
  FOR SELECT
  TO authenticated
  USING (auth.uid() = id);

-- Admin helper avoids recursive RLS when policies need to know the caller role.
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = auth.uid()
      AND role = 'admin'
  );
$$;

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_admin() TO service_role;

DROP POLICY IF EXISTS "admin_select_profiles" ON public.profiles;
CREATE POLICY "admin_select_profiles" ON public.profiles
  FOR SELECT
  TO authenticated
  USING (public.is_admin());

-- Public directory: names and roles only. security_invoker = false so
-- authenticated users can read counterpart names after profiles SELECT is
-- limited to the caller's own row (and admins).
DROP VIEW IF EXISTS public.profile_public;
CREATE VIEW public.profile_public
WITH (security_invoker = false) AS
SELECT id, full_name, role, created_at
FROM public.profiles;

REVOKE ALL ON public.profile_public FROM PUBLIC;
REVOKE ALL ON public.profile_public FROM anon;
GRANT SELECT ON public.profile_public TO authenticated;
GRANT SELECT ON public.profile_public TO service_role;

-- Existing live trigger only blocked role changes. Keep that behavior and
-- also stop non-admin authenticated users from changing needs_review/active.
CREATE OR REPLACE FUNCTION public.guard_profile_role()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF current_user IN ('authenticated', 'anon')
       AND NEW.role NOT IN ('client', 'walker')
       AND NOT public.is_admin() THEN
      RAISE EXCEPTION 'only an admin can change a user role';
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    IF auth.uid() IS NOT NULL AND NOT public.is_admin() THEN
      IF NEW.role IS DISTINCT FROM OLD.role
         OR NEW.needs_review IS DISTINCT FROM OLD.needs_review
         OR NEW.active IS DISTINCT FROM OLD.active THEN
        RAISE EXCEPTION 'only an admin can change role, needs_review, or active';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guard_profile_role ON public.profiles;
CREATE TRIGGER guard_profile_role
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_profile_role();

-- Dedicated BEFORE UPDATE guard in case an older guard_profile_role body is
-- restored later. Non-admin authenticated users cannot change privileged cols.
CREATE OR REPLACE FUNCTION public.guard_profile_privileged_columns()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_admin() THEN
    IF NEW.role IS DISTINCT FROM OLD.role
       OR NEW.needs_review IS DISTINCT FROM OLD.needs_review
       OR NEW.active IS DISTINCT FROM OLD.active THEN
      RAISE EXCEPTION 'only an admin can change role, needs_review, or active';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guard_profile_privileged_columns ON public.profiles;
CREATE TRIGGER guard_profile_privileged_columns
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_profile_privileged_columns();
