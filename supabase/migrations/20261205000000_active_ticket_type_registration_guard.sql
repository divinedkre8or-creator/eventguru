BEGIN;

-- 1. Guard against PostgREST bulk upserts padding missing `id` keys with NULL
--    when mixing existing rows (with `id`) and new rows (without `id`).
CREATE OR REPLACE FUNCTION public.ensure_ticket_type_id()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.id IS NULL THEN
    NEW.id := gen_random_uuid();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_ensure_ticket_type_id ON public.ticket_types;
CREATE TRIGGER trg_ensure_ticket_type_id
  BEFORE INSERT ON public.ticket_types
  FOR EACH ROW
  EXECUTE FUNCTION public.ensure_ticket_type_id();

-- 2. Ensure free self-registrations cannot target archived/inactive ticket tiers.
DROP POLICY IF EXISTS "Public can register only for genuinely free tickets" ON public.registrations;

CREATE POLICY "Public can register only for genuinely free tickets"
  ON public.registrations
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (
    amount_paid = 0
    AND status = 'completed'
    AND checked_in = false
    AND ticket_type_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.ticket_types t
      JOIN public.events e ON e.id = t.event_id
      WHERE t.id = ticket_type_id
        AND t.event_id = registrations.event_id
        AND t.price = 0
        AND t.is_active = true
        AND e.status = 'published'
    )
  );

COMMIT;
