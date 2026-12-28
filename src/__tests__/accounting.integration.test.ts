import { describe, it, expect, beforeAll, afterAll } from 'vitest'

let DATABASE_URL = process.env.DATABASE_URL || process.env.TEST_DATABASE_URL || ''

if (!DATABASE_URL) {
  describe.skip('Accounting integration tests (skipped, DATABASE_URL not set)', () => {
    it('skipped', () => {})
  })
} else {
  const { Client } = await import('pg')

  describe('Accounting integration tests against local Supabase (transactional, rollback)', () => {
    let client: any

    beforeAll(async () => {
      client = new Client({ connectionString: DATABASE_URL })
      await client.connect()
    })

    afterAll(async () => {
      if (client) await client.end()
    })

    it('basic sale reduces inventory, records cogs and gross profit (transaction rolled back)', async () => {
      await client.query('BEGIN')
      try {
        // Create tenant
        const tenantRes = await client.query("INSERT INTO public.tenants(name, created_by) VALUES($1, NULL) RETURNING id", ['t-integ-tenant'])
        const tenantId = tenantRes.rows[0].id

        // Create admin profile for auth.uid()
        const userRes = await client.query("INSERT INTO public.profiles(id, email, is_admin, tenant_id) VALUES (gen_random_uuid(), $1, true, $2) RETURNING id", ['admin@example.com', tenantId])
        const adminId = userRes.rows[0].id

        await client.query("SELECT set_config('request.jwt.claims', json_build_object('sub', $1::text)::text, true)", [adminId])
        await client.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [adminId])

        // Create a product and unit
        const prodRes = await client.query("INSERT INTO public.products(name, unit_label, unit_price, tenant_id) VALUES ($1, $2, $3, $4) RETURNING id", ['TestWidget', 'unit', 1000, tenantId])
        const productId = prodRes.rows[0].id
        const unitRes = await client.query("INSERT INTO public.product_units(product_id, unit_label, unit_price, base_unit_quantity) VALUES ($1, $2, $3, $4) RETURNING id", [productId, 'unit', 1000, 1])
        const unitId = unitRes.rows[0].id

        // Insert initial inventory: 100 units @ 600 (base_quantity & base_cost)
        await client.query(
          `INSERT INTO public.stock_records(user_id, product_id, item_name, quantity, cost_price, base_quantity, base_cost, tenant_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [adminId, productId, 'TestWidget', 100, 600, 100, 60000, tenantId],
        )

        // Call the record_sales_transaction RPC to sell 10 units @ 1000
        const items = [{ product_id: productId, product_unit_id: unitId, quantity: 10, unit_price: 1000 }]
        const rpcRes = await client.query("SELECT * FROM public.record_sales_transaction($1, $2::jsonb, $3::date, $4::text)", [tenantId, JSON.stringify(items), '2026-09-01', 'cash'])
        // RPC returns rows with id, transaction_id, total_amount
        const saleRow = rpcRes.rows[0]
        expect(saleRow).toBeDefined()

        // Query the inserted sales row to read cogs_amount and total_amount
        const s = await client.query('SELECT id, total_amount, cogs_amount, base_quantity, paid_at FROM public.sales WHERE id = $1', [saleRow.id])
        const sale = s.rows[0]
        expect(String(sale.total_amount)).toBe('10000') // 10 * 1000
        // COGS expected 10 * 600 = 6000.00 (rounded)
        expect(String(sale.cogs_amount)).toBe('6000.00')

        // Check inventory remaining (available_base = tot_stock - tot_sold)
        const inv = await client.query('SELECT available_stock FROM public.get_inventory_summary($1) WHERE product_id = $2', [tenantId, productId])
        const available = inv.rows[0].available_stock
        expect(String(available)).toBe('90')

        // Compute remaining value: previous total cost 60000 - cogs 6000 = 54000
        // Recompute via SQL to be safe
        const rem = await client.query(
          `SELECT (COALESCE(SUM(COALESCE(sr.base_cost, sr.total_cost,0)),0) - COALESCE((SELECT SUM(COALESCE(s.cogs_amount,0)) FROM public.sales s WHERE s.product_id = $1),0))::numeric AS remaining_value FROM public.stock_records sr WHERE sr.product_id = $1`,
          [productId],
        )
        expect(String(rem.rows[0].remaining_value)).toBe('54000.00')

      } finally {
        await client.query('ROLLBACK')
      }
    })

    it('weighted-average COGS across two purchases', async () => {
      await client.query('BEGIN')
      try {
        const tenantRes = await client.query("INSERT INTO public.tenants(name, created_by) VALUES($1, NULL) RETURNING id", ['t-integ-tenant-2'])
        const tenantId = tenantRes.rows[0].id
        const userRes = await client.query("INSERT INTO public.profiles(id, email, is_admin, tenant_id) VALUES (gen_random_uuid(), $1, true, $2) RETURNING id", ['admin2@example.com', tenantId])
        const adminId = userRes.rows[0].id
        await client.query("SELECT set_config('request.jwt.claims', json_build_object('sub', $1::text)::text, true)", [adminId])
        await client.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [adminId])

        const prodRes = await client.query("INSERT INTO public.products(name, unit_label, unit_price, tenant_id) VALUES ($1, $2, $3, $4) RETURNING id", ['AvgWidget', 'unit', 1000, tenantId])
        const productId = prodRes.rows[0].id
        const unitRes = await client.query("INSERT INTO public.product_units(product_id, unit_label, unit_price, base_unit_quantity) VALUES ($1, $2, $3, $4) RETURNING id", [productId, 'unit', 1000, 1])
        const unitId = unitRes.rows[0].id

        // Purchase 1: 100 @ 600
        await client.query(`INSERT INTO public.stock_records(user_id, product_id, item_name, quantity, cost_price, base_quantity, base_cost, tenant_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [adminId, productId, 'AvgWidget', 100, 600, 100, 60000, tenantId])
        // Purchase 2: 100 @ 800
        await client.query(`INSERT INTO public.stock_records(user_id, product_id, item_name, quantity, cost_price, base_quantity, base_cost, tenant_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [adminId, productId, 'AvgWidget', 100, 800, 100, 80000, tenantId])

        // Sell 20 units
        const items = [{ product_id: productId, product_unit_id: unitId, quantity: 20, unit_price: 2000 }]
        const rpcRes = await client.query("SELECT * FROM public.record_sales_transaction($1, $2::jsonb, $3::date, $4::text)", [tenantId, JSON.stringify(items), '2026-09-02', 'cash'])
        const saleRow = rpcRes.rows[0]
        expect(saleRow).toBeDefined()

        const s = await client.query('SELECT id, total_amount, cogs_amount, base_quantity FROM public.sales WHERE id = $1', [saleRow.id])
        const sale = s.rows[0]
        // expected unit cost = (60000 + 80000) / 200 = 700
        // expected cogs = 20 * 700 = 14000
        expect(String(sale.cogs_amount)).toBe('14000.00')

      } finally {
        await client.query('ROLLBACK')
      }
    })

    it('prevents negative inventory without override and allows with admin override', async () => {
      await client.query('BEGIN')
      try {
        const tenantRes = await client.query("INSERT INTO public.tenants(name, created_by) VALUES($1, NULL) RETURNING id", ['t-integ-tenant-3'])
        const tenantId = tenantRes.rows[0].id
        const adminRes = await client.query("INSERT INTO public.profiles(id, email, is_admin, tenant_id) VALUES (gen_random_uuid(), $1, true, $2) RETURNING id", ['admin3@example.com', tenantId])
        const adminId = adminRes.rows[0].id
        await client.query("SELECT set_config('request.jwt.claims', json_build_object('sub', $1::text)::text, true)", [adminId])
        await client.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [adminId])

        const prodRes = await client.query("INSERT INTO public.products(name, unit_label, unit_price, tenant_id) VALUES ($1, $2, $3, $4) RETURNING id", ['ShortWidget', 'unit', 1000, tenantId])
        const productId = prodRes.rows[0].id
        const unitRes = await client.query("INSERT INTO public.product_units(product_id, unit_label, unit_price, base_unit_quantity) VALUES ($1, $2, $3, $4) RETURNING id", [productId, 'unit', 1000, 1])
        const unitId = unitRes.rows[0].id

        // No stock inserted -> available_base = 0
        // Attempt sale without override -> expect failure
        const items = [{ product_id: productId, product_unit_id: unitId, quantity: 5, unit_price: 1000 }]
        await client.query('SAVEPOINT insufficient_stock')
        let threw = false
        try {
          await client.query("SELECT * FROM public.record_sales_transaction($1, $2::jsonb, $3::date, $4::text)", [tenantId, JSON.stringify(items), '2026-09-03', 'cash'])
        } catch (err) {
          threw = true
        }
        expect(threw).toBe(true)
        await client.query('ROLLBACK TO SAVEPOINT insufficient_stock')

        // Now attempt override with admin true -> should succeed
        const rpcRes = await client.query("SELECT * FROM public.record_sales_transaction($1, $2::jsonb, $3::date, $4::text, NULL, NULL, true, $5::text)", [tenantId, JSON.stringify(items), '2026-09-03', 'cash', 'testing override'])
        expect(rpcRes.rows[0]).toBeDefined()

      } finally {
        await client.query('ROLLBACK')
      }
    })

    it('credit sale remains unpaid until credit_payment recorded by admin', async () => {
      await client.query('BEGIN')
      try {
        const tenantRes = await client.query("INSERT INTO public.tenants(name, created_by) VALUES($1, NULL) RETURNING id", ['t-integ-tenant-4'])
        const tenantId = tenantRes.rows[0].id
        const adminRes = await client.query("INSERT INTO public.profiles(id, email, is_admin, tenant_id) VALUES (gen_random_uuid(), $1, true, $2) RETURNING id", ['admin4@example.com', tenantId])
        const adminId = adminRes.rows[0].id
        // record_credit_payment stores auth.uid() in a foreign key to auth.users.
        // The earlier profile fixture alone is sufficient for the sales RPC but
        // not for the payment record.
        await client.query('INSERT INTO auth.users(id, email) VALUES ($1, $2)', [adminId, 'admin4@example.com'])
        await client.query("SELECT set_config('request.jwt.claims', json_build_object('sub', $1::text)::text, true)", [adminId])
        await client.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [adminId])

        const prodRes = await client.query("INSERT INTO public.products(name, unit_label, unit_price, tenant_id) VALUES ($1, $2, $3, $4) RETURNING id", ['CreditWidget', 'unit', 1000, tenantId])
        const productId = prodRes.rows[0].id
        const unitRes = await client.query("INSERT INTO public.product_units(product_id, unit_label, unit_price, base_unit_quantity) VALUES ($1, $2, $3, $4) RETURNING id", [productId, 'unit', 1000, 1])
        const unitId = unitRes.rows[0].id

        // Provide stock
        await client.query(`INSERT INTO public.stock_records(user_id, product_id, item_name, quantity, cost_price, base_quantity, base_cost, tenant_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [adminId, productId, 'CreditWidget', 10, 500, 10, 5000, tenantId])

        // Credit sales must link to a saved customer after the customer-directory migration.
        await client.query('INSERT INTO public.customers(tenant_id, name) VALUES ($1, $2)', [tenantId, 'Integration Customer'])

        // Record credit sale (payment_method = 'credit') for 5 units
        const items = [{ product_id: productId, product_unit_id: unitId, quantity: 5, unit_price: 1500 }]
        const rpcRes = await client.query("SELECT * FROM public.record_sales_transaction($1, $2::jsonb, $3::date, $4::text, $5::text)", [tenantId, JSON.stringify(items), '2026-09-04', 'credit', 'Integration Customer'])
        const saleRow = rpcRes.rows[0]
        const s = await client.query('SELECT id, total_amount, paid_at FROM public.sales WHERE id = $1', [saleRow.id])
        expect(s.rows[0].paid_at).toBeNull()

        // Record a credit payment as admin using record_credit_payment
        const pay = await client.query('SELECT * FROM public.record_credit_payment($1, $2::numeric, $3::text, $4::text)', [saleRow.id, 7500, 'bank', 'partial'])
        expect(pay.rows[0]).toBeDefined()

      } finally {
        await client.query('ROLLBACK')
      }
    })

    it('prevents cross-tenant sale recording (tenant isolation)', async () => {
      await client.query('BEGIN')
      try {
        // Tenant A and admin
        const tA = await client.query("INSERT INTO public.tenants(name, created_by) VALUES($1, NULL) RETURNING id", ['tenant-A'])
        const tenantA = tA.rows[0].id
        const adminAres = await client.query("INSERT INTO public.profiles(id, email, is_admin, tenant_id) VALUES (gen_random_uuid(), $1, true, $2) RETURNING id", ['adminA@example.com', tenantA])
        const adminA = adminAres.rows[0].id

        // Tenant B
        const tB = await client.query("INSERT INTO public.tenants(name, created_by) VALUES($1, NULL) RETURNING id", ['tenant-B'])
        const tenantB = tB.rows[0].id

        // set auth to adminA (belongs to tenantA)
        await client.query("SELECT set_config('request.jwt.claims', json_build_object('sub', $1::text)::text, true)", [adminA])
        await client.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [adminA])

        // Create a product for tenant B
        const prodRes = await client.query("INSERT INTO public.products(name, unit_label, unit_price, tenant_id) VALUES ($1, $2, $3, $4) RETURNING id", ['CrossWidget', 'unit', 1000, tenantB])
        const productId = prodRes.rows[0].id
        const unitRes = await client.query("INSERT INTO public.product_units(product_id, unit_label, unit_price, base_unit_quantity) VALUES ($1, $2, $3, $4) RETURNING id", [productId, 'unit', 1000, 1])
        const unitId = unitRes.rows[0].id

        // Attempt to record a sale for tenant B while authenticated as tenant A admin
        let threw = false
        try {
          const items = [{ product_id: productId, product_unit_id: unitId, quantity: 1, unit_price: 1000 }]
          await client.query("SELECT * FROM public.record_sales_transaction($1, $2::jsonb, $3::date, $4::text)", [tenantB, JSON.stringify(items), '2026-09-05', 'cash'])
        } catch (err) {
          threw = true
        }
        expect(threw).toBe(true)

      } finally {
        await client.query('ROLLBACK')
      }
    })

  })
}
