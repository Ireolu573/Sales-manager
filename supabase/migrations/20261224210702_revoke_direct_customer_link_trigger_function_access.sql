-- Trigger-only function. Clients must not invoke it directly.
REVOKE ALL ON FUNCTION public.link_existing_sales_to_customer() FROM PUBLIC, anon, authenticated;
