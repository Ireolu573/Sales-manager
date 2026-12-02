Accounting Implementation Note

Repository: Sales Manager
Path: supabase RPCs and frontend services

Date: 2026-09-01
Author: business-accounting-engine (AI assistant using Copilot CLI runtime in VS Code)

Summary
-------
This note documents the current accounting implementation in the repository and the intended accounting rules for clarity. No production schema or accounting behavior is changed by these notes or the accompanying tests.

1. Current authoritative implementation
------------------------------------
- Authoritative accounting and inventory logic is implemented in database RPCs (Supabase/Postgres):
  - public.record_sales_transaction (SECURITY DEFINER) — calculates COGS, enforces tenant and auth checks, and writes sales rows.
  - public.get_inventory_summary — aggregates stock_records and sales to compute available stock.
  - public.record_credit_payment, public.delete_sales_transaction — auxiliary functions.
- The frontend calls record_sales_transaction via the supabase RPC endpoint (see src/services/sales.service.ts -> SalesService.recordTransaction).
- Direct client writes into the sales table are intentionally blocked by RLS policies; the RPC is the safe entrypoint.

2. Current accounting model (observed)
-------------------------------------
- Inventory costing method: perpetual weighted-average (per-sale unit cost derived from current remaining stock cost and quantity).
  - Formula implemented in record_sales_transaction:
    - available_base := SUM(stock_records.base_quantity) - SUM(sales.base_quantity)
    - available_cost := SUM(COALESCE(stock_records.base_cost, stock_records.total_cost)) - SUM(sales.cogs_amount)
    - unit_cost := CASE WHEN available_base > 0 THEN GREATEST(available_cost, 0) / available_base ELSE 0 END
    - cogs_amount := ROUND(requested_base * unit_cost, 2)
- Monetary types: numeric (Postgres) and rounding of cogs to 2 decimals is applied at insert time.
- Tax handling: No explicit tax fields or tax ledger exist in the current schema. total_amount on sales is quantity * unit_price and is treated as the sale amount (no tax separation).
- Credit/receivable model: credit_payments table and record_credit_payment RPC track payments against sales and set paid_at when fully paid.
- Tenant safety: RPCs use public.current_tenant_id() and RLS policies; advisory locks are used to avoid sale concurrency races.
- Historical integrity: sales rows record base_quantity and cogs_amount at sale time — preserving historical cost assigned to the sale.

3. Noted strengths
------------------
- Proper encapsulation of inventory/COGS logic inside a SECURITY DEFINER RPC with RLS and advisory locks.
- Use of numeric types and storing cogs_amount at sale time preserves historical COGS.
- Clear guardrails for negative inventory and admin override with reason.

4. Observed risks and edge cases (no changes implemented here)
-------------------------------------------------------------
- Tax: no separation of tax and revenue — if the business needs VAT tracking, this is currently missing.
- delete_sales_transaction deletes sales rows (destructive). The codebase lacks a reversal/credit-note pattern; deleting historical rows may hurt auditability.
- Weighted-average relies on cumulative subtraction of prior sales.cogs_amount; incorrect historical cogs_amount values or manual edits could skew future unit_cost calculations.
- Rounding policy: cogs rounded to 2 decimals at insertion time. The policy (round intermediate vs final) should be documented for consistency.
- Multi-tenant seed data: queries include sr.tenant_id IS NULL OR = p_tenant_id — ensure this behavior is intended (global seeded stock) and documented.

5. Intended accounting rules (recommended, to be implemented later)
-------------------------------------------------------------------
- Preserve perpetual weighted-average COGS for now (maintains current behaviour).
- When implementing taxes (future): store tax_rate, tax_amount and price_is_tax_inclusive on sales rows; treat tax as a liability (not revenue).
- Replace destructive deletions with controlled reversal/credit operations that restore inventory, reverse COGS, and keep an audit trail.
- Document rounding policy globally: currency precision 2 decimals, rounding mode: bankers or away-from-zero (team decision).
- Maintain tenant-scoped data and document the meaning of tenant_id IS NULL stock records.

6. Tests created (do not change schema)
--------------------------------------
- Frontend/service-level tests (vitest) that mock Supabase to verify SalesService.recordTransaction behavior and error handling.
- Database-level tests that execute SQL expressions reproducing the record_sales_transaction COGS formula (these tests are read-only and do not require schema changes). If DATABASE_URL is present the tests will connect and run SQL-only checks; tests will skip if no DATABASE_URL.

7. Running the tests
--------------------
- The repository uses vitest (npm test).
- Database-level tests will only run if an environment variable DATABASE_URL is present and points to a testable Postgres instance. The tests do not alter schema or production data and are executed in SQL-only mode (no RPC auth emulation).

8. Next steps (pick one when ready)
----------------------------------
- Implement tax-separated accounting: add tax fields and RPC updates plus backfill strategy (requires migrations and careful deployment).
- Design reversal/credit-note flow to replace destructive deletes.
- Add reconciliation RPCs and periodic checks.

No production schema changes or accounting-behavior changes were made by these files.

End of note.

