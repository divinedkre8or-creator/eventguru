-- Ensure free self-registrations cannot target archived/inactive ticket tiers.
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
