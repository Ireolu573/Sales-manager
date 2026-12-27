# Archived Duplicate Migrations

These files were moved out of `supabase/migrations/` to align the local migration chain with the production migration ledger (`supabase_migrations.schema_migrations`). They are kept here for historical reference and must **not** be applied independently.

## Archived files

1. `20260831142859_add_auth_profile_trigger.sql`
   - Duplicated by the recorded production migration `20261123000003_auth_profile_trigger.sql`.
   - Both run the identical idempotent `CREATE OR REPLACE TRIGGER on_auth_user_created`.

2. `20261104120000_customer_directory.sql`
   - Superseded by the recovered production migration `20261109044229_customer_directory.sql` (same DDL, indexes, policies, triggers, and functions, with fewer inline comments in the production ledger copy).
   - The customer directory SQL is also reapplied idempotently by `20261123000002_customer_directory_and_product_attributes.sql`.
