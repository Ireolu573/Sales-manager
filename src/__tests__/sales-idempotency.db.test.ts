import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { randomUUID } from 'crypto'

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL || ''
let isSafeLocalTarget = false
if (TEST_DATABASE_URL) {
  try {
    const parsed = new URL(TEST_DATABASE_URL)
    isSafeLocalTarget = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'
  } catch {
    isSafeLocalTarget = false
  }
}

if (!TEST_DATABASE_URL || !isSafeLocalTarget) {
  describe.skip('record_sales_transaction database idempotency (skipped, local TEST_DATABASE_URL not set)', () => {
    it('skipped', () => {})
  })
} else {
  const { Client } = await import('pg')

  describe('record_sales_transaction database idempotency', () => {
    let client: InstanceType<typeof Client>
    const createdTenantIds: string[] = []

    beforeAll(async () => {
      client = new Client({ connectionString: TEST_DATABASE_URL })
      await client.connect()
    })

    afterAll(async () => {
      try {
        await client.query('RESET ROLE')
        for (const tId of createdTenantIds) {
          await client.query('DELETE FROM public.sales WHERE tenant_id = $1', [tId])
          await client.query('DELETE FROM public.sales_transactions WHERE tenant_id = $1', [tId])
          await client.query('DELETE FROM public.stock_records WHERE tenant_id = $1', [tId])
          await client.query('DELETE FROM public.product_units WHERE product_id IN (SELECT id FROM public.products WHERE tenant_id = $1)', [tId])
          await client.query('DELETE FROM public.products WHERE tenant_id = $1', [tId])
          await client.query('DELETE FROM public.profiles WHERE tenant_id = $1', [tId])
          await client.query('DELETE FROM public.tenants WHERE id = $1', [tId])
        }
      } finally {
        await client.end()
      }
    })

    async function setupTenantFixture(db: InstanceType<typeof Client>, stockQty = 100) {
      await db.query('RESET ROLE')
      const tenantRes = await db.query(
        'INSERT INTO public.tenants(name, created_by) VALUES($1, NULL) RETURNING id',
        [`idem-test-${randomUUID()}`]
      )
      const tenantId = tenantRes.rows[0].id as string
      createdTenantIds.push(tenantId)

      const userARes = await db.query(
        'INSERT INTO public.profiles(id, email, is_admin, tenant_id) VALUES (gen_random_uuid(), $1, true, $2) RETURNING id',
        [`usera-${randomUUID()}@test.local`, tenantId]
      )
      const userAId = userARes.rows[0].id as string

      const userBRes = await db.query(
        'INSERT INTO public.profiles(id, email, is_admin, tenant_id) VALUES (gen_random_uuid(), $1, false, $2) RETURNING id',
        [`userb-${randomUUID()}@test.local`, tenantId]
      )
      const userBId = userBRes.rows[0].id as string

      const prod1Res = await db.query(
        'INSERT INTO public.products(name, unit_label, unit_price, tenant_id) VALUES ($1, $2, $3, $4) RETURNING id',
        ['IdemWidgetA', 'unit', 1000, tenantId]
      )
      const product1Id = prod1Res.rows[0].id as string
      const unit1Res = await db.query(
        'INSERT INTO public.product_units(product_id, unit_label, unit_price, base_unit_quantity) VALUES ($1, $2, $3, $4) RETURNING id',
        [product1Id, 'unit', 1000, 1]
      )
      const unit1Id = unit1Res.rows[0].id as string

      const prod2Res = await db.query(
        'INSERT INTO public.products(name, unit_label, unit_price, tenant_id) VALUES ($1, $2, $3, $4) RETURNING id',
        ['IdemWidgetB', 'unit', 500, tenantId]
      )
      const product2Id = prod2Res.rows[0].id as string
      const unit2Res = await db.query(
        'INSERT INTO public.product_units(product_id, unit_label, unit_price, base_unit_quantity) VALUES ($1, $2, $3, $4) RETURNING id',
        [product2Id, 'unit', 500, 1]
      )
      const unit2Id = unit2Res.rows[0].id as string

      await db.query(
        `INSERT INTO public.stock_records(user_id, product_id, item_name, quantity, cost_price, base_quantity, base_cost, tenant_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8), ($1, $9, $10, $4, $11, $6, $12, $8)`,
        [userAId, product1Id, 'IdemWidgetA', stockQty, 600, stockQty, stockQty * 600, tenantId, product2Id, 'IdemWidgetB', 300, stockQty * 300]
      )

      return { tenantId, userAId, userBId, product1Id, unit1Id, product2Id, unit2Id }
    }

    async function setAuthUser(db: InstanceType<typeof Client>, userId: string, expectedTenantId?: string) {
      await db.query(
        "SELECT set_config('request.jwt.claims', json_build_object('sub', $1::text)::text, false)",
        [userId]
      )
      await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [userId])
      await db.query('SET ROLE authenticated')
      const ctx = await db.query('SELECT auth.uid() AS uid, public.current_tenant_id() AS tid')
      expect(ctx.rows[0].uid).toBe(userId)
      if (expectedTenantId) {
        expect(ctx.rows[0].tid).toBe(expectedTenantId)
      }
    }

    it('native auth.uid reads the JWT subject claim and returns NULL when it is absent', async () => {
      await client.query('BEGIN')
      try {
        const userId = randomUUID()
        await client.query(
          "SELECT set_config('request.jwt.claims', $1, true)",
          [JSON.stringify({ sub: userId, role: 'authenticated' })]
        )
        await client.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [userId])
        await client.query('SET LOCAL ROLE authenticated')

        const authenticatedUid = await client.query('SELECT auth.uid() AS uid')
        expect(authenticatedUid.rows[0].uid).toBe(userId)

        await client.query("SELECT set_config('request.jwt.claims', '{}', true)")
        await client.query("SELECT set_config('request.jwt.claim.sub', '', true)")
        const anonymousUid = await client.query('SELECT auth.uid() AS uid')
        expect(anonymousUid.rows[0].uid).toBeNull()
      } finally {
        await client.query('ROLLBACK')
      }
    })

    it('1. first submission creates expected sale rows and idempotency record', async () => {
      const f = await setupTenantFixture(client)
      await setAuthUser(client, f.userAId)
      const txnId = `txn-${randomUUID()}`
      const items = [{ product_id: f.product1Id, product_unit_id: f.unit1Id, quantity: 5, unit_price: 1000 }]

      const res = await client.query(
        'SELECT * FROM public.record_sales_transaction($1, $2::jsonb, $3::date, $4::text, NULL, NULL, false, NULL, $5::text)',
        [f.tenantId, JSON.stringify(items), '2026-12-06', 'cash', txnId]
      )
      expect(res.rows).toHaveLength(1)
      expect(res.rows[0].transaction_id).toBe(txnId)

      const salesCount = await client.query('SELECT COUNT(*)::int AS c FROM public.sales WHERE tenant_id = $1 AND transaction_id = $2', [f.tenantId, txnId])
      expect(salesCount.rows[0].c).toBe(1)

      const idemCount = await client.query('SELECT COUNT(*)::int AS c FROM public.sales_transactions WHERE tenant_id = $1 AND transaction_id = $2', [f.tenantId, txnId])
      expect(idemCount.rows[0].c).toBe(1)
    })

    it('2. same-user retry returns original rows without creating additional sales', async () => {
      const f = await setupTenantFixture(client)
      await setAuthUser(client, f.userAId)
      const txnId = `txn-${randomUUID()}`
      const items = [{ product_id: f.product1Id, product_unit_id: f.unit1Id, quantity: 4, unit_price: 1000 }]

      const first = await client.query(
        'SELECT * FROM public.record_sales_transaction($1, $2::jsonb, $3::date, $4::text, NULL, NULL, false, NULL, $5::text)',
        [f.tenantId, JSON.stringify(items), '2026-12-06', 'cash', txnId]
      )
      const retry = await client.query(
        'SELECT * FROM public.record_sales_transaction($1, $2::jsonb, $3::date, $4::text, NULL, NULL, false, NULL, $5::text)',
        [f.tenantId, JSON.stringify(items), '2026-12-06', 'cash', txnId]
      )

      expect(retry.rows).toEqual(first.rows)
      const salesCount = await client.query('SELECT COUNT(*)::int AS c FROM public.sales WHERE tenant_id = $1 AND transaction_id = $2', [f.tenantId, txnId])
      expect(salesCount.rows[0].c).toBe(1)
    })

    it('3. bulk-sale retry returns every original row without additional inventory deductions', async () => {
      const f = await setupTenantFixture(client, 50)
      await setAuthUser(client, f.userAId)
      const txnId = `txn-${randomUUID()}`
      const items = [
        { product_id: f.product1Id, product_unit_id: f.unit1Id, quantity: 3, unit_price: 1000 },
        { product_id: f.product2Id, product_unit_id: f.unit2Id, quantity: 7, unit_price: 500 },
      ]

      const first = await client.query(
        'SELECT * FROM public.record_sales_transaction($1, $2::jsonb, $3::date, $4::text, NULL, NULL, false, NULL, $5::text)',
        [f.tenantId, JSON.stringify(items), '2026-12-06', 'cash', txnId]
      )
      const retry = await client.query(
        'SELECT * FROM public.record_sales_transaction($1, $2::jsonb, $3::date, $4::text, NULL, NULL, false, NULL, $5::text)',
        [f.tenantId, JSON.stringify(items), '2026-12-06', 'cash', txnId]
      )

      expect(first.rows).toHaveLength(2)
      expect(retry.rows).toHaveLength(2)
      expect(retry.rows.map((r: { id: string }) => r.id).sort()).toEqual(
        first.rows.map((r: { id: string }) => r.id).sort()
      )

      const soldSum = await client.query(
        'SELECT COALESCE(SUM(base_quantity), 0)::int AS total_sold FROM public.sales WHERE tenant_id = $1 AND transaction_id = $2',
        [f.tenantId, txnId]
      )
      expect(soldSum.rows[0].total_sold).toBe(10)
    })

    it('4. concurrent identical submissions create only one logical sale', async () => {
      const f = await setupTenantFixture(client)
      const txnId = `txn-${randomUUID()}`
      const items = [{ product_id: f.product1Id, product_unit_id: f.unit1Id, quantity: 6, unit_price: 1000 }]

      const c1 = new Client({ connectionString: TEST_DATABASE_URL })
      const c2 = new Client({ connectionString: TEST_DATABASE_URL })
      await Promise.all([c1.connect(), c2.connect()])

      try {
        await Promise.all([setAuthUser(c1, f.userAId), setAuthUser(c2, f.userAId)])
        const [r1, r2] = await Promise.all([
          c1.query('SELECT * FROM public.record_sales_transaction($1, $2::jsonb, $3::date, $4::text, NULL, NULL, false, NULL, $5::text)', [f.tenantId, JSON.stringify(items), '2026-12-06', 'cash', txnId]),
          c2.query('SELECT * FROM public.record_sales_transaction($1, $2::jsonb, $3::date, $4::text, NULL, NULL, false, NULL, $5::text)', [f.tenantId, JSON.stringify(items), '2026-12-06', 'cash', txnId]),
        ])

        expect(r1.rows[0].id).toBe(r2.rows[0].id)
        const salesCount = await client.query('SELECT COUNT(*)::int AS c FROM public.sales WHERE tenant_id = $1 AND transaction_id = $2', [f.tenantId, txnId])
        expect(salesCount.rows[0].c).toBe(1)
      } finally {
        await Promise.all([c1.end(), c2.end()])
      }
    })

    it('5. same transaction ID with different payload is rejected', async () => {
      const f = await setupTenantFixture(client)
      await setAuthUser(client, f.userAId)
      const txnId = `txn-${randomUUID()}`

      await client.query(
        'SELECT * FROM public.record_sales_transaction($1, $2::jsonb, $3::date, $4::text, NULL, NULL, false, NULL, $5::text)',
        [f.tenantId, JSON.stringify([{ product_id: f.product1Id, product_unit_id: f.unit1Id, quantity: 2, unit_price: 1000 }]), '2026-12-06', 'cash', txnId]
      )

      await expect(
        client.query(
          'SELECT * FROM public.record_sales_transaction($1, $2::jsonb, $3::date, $4::text, NULL, NULL, false, NULL, $5::text)',
          [f.tenantId, JSON.stringify([{ product_id: f.product1Id, product_unit_id: f.unit1Id, quantity: 9, unit_price: 1000 }]), '2026-12-06', 'cash', txnId]
        )
      ).rejects.toThrow(/different sale/i)
    })

    it('6. different user in same tenant is rejected', async () => {
      const f = await setupTenantFixture(client)
      const txnId = `txn-${randomUUID()}`
      const items = [{ product_id: f.product1Id, product_unit_id: f.unit1Id, quantity: 2, unit_price: 1000 }]

      await setAuthUser(client, f.userAId)
      await client.query(
        'SELECT * FROM public.record_sales_transaction($1, $2::jsonb, $3::date, $4::text, NULL, NULL, false, NULL, $5::text)',
        [f.tenantId, JSON.stringify(items), '2026-12-06', 'cash', txnId]
      )

      await setAuthUser(client, f.userBId)
      await expect(
        client.query(
          'SELECT * FROM public.record_sales_transaction($1, $2::jsonb, $3::date, $4::text, NULL, NULL, false, NULL, $5::text)',
          [f.tenantId, JSON.stringify(items), '2026-12-06', 'cash', txnId]
        )
      ).rejects.toThrow(/another user/i)
    })

    it('7. different tenants can independently use the same transaction ID', async () => {
      const f1 = await setupTenantFixture(client)
      const f2 = await setupTenantFixture(client)
      const sharedTxnId = `txn-${randomUUID()}`

      await setAuthUser(client, f1.userAId)
      const r1 = await client.query(
        'SELECT * FROM public.record_sales_transaction($1, $2::jsonb, $3::date, $4::text, NULL, NULL, false, NULL, $5::text)',
        [f1.tenantId, JSON.stringify([{ product_id: f1.product1Id, product_unit_id: f1.unit1Id, quantity: 1, unit_price: 1000 }]), '2026-12-06', 'cash', sharedTxnId]
      )

      await setAuthUser(client, f2.userAId)
      const r2 = await client.query(
        'SELECT * FROM public.record_sales_transaction($1, $2::jsonb, $3::date, $4::text, NULL, NULL, false, NULL, $5::text)',
        [f2.tenantId, JSON.stringify([{ product_id: f2.product1Id, product_unit_id: f2.unit1Id, quantity: 1, unit_price: 1000 }]), '2026-12-06', 'cash', sharedTxnId]
      )

      expect(r1.rows[0].id).not.toBe(r2.rows[0].id)
    })

    it('8. failed inventory validation rolls back reservation so a later valid retry succeeds', async () => {
      const f = await setupTenantFixture(client, 5)
      await setAuthUser(client, f.userAId)
      const txnId = `txn-${randomUUID()}`

      await expect(
        client.query(
          'SELECT * FROM public.record_sales_transaction($1, $2::jsonb, $3::date, $4::text, NULL, NULL, false, NULL, $5::text)',
          [f.tenantId, JSON.stringify([{ product_id: f.product1Id, product_unit_id: f.unit1Id, quantity: 20, unit_price: 1000 }]), '2026-12-06', 'cash', txnId]
        )
      ).rejects.toThrow(/Insufficient stock/i)

      const idemCount = await client.query('SELECT COUNT(*)::int AS c FROM public.sales_transactions WHERE tenant_id = $1 AND transaction_id = $2', [f.tenantId, txnId])
      expect(idemCount.rows[0].c).toBe(0)

      const validRetry = await client.query(
        'SELECT * FROM public.record_sales_transaction($1, $2::jsonb, $3::date, $4::text, NULL, NULL, false, NULL, $5::text)',
        [f.tenantId, JSON.stringify([{ product_id: f.product1Id, product_unit_id: f.unit1Id, quantity: 3, unit_price: 1000 }]), '2026-12-06', 'cash', txnId]
      )
      expect(validRetry.rows).toHaveLength(1)
    })

    it('9. blocks direct writes to sales_transactions under authenticated role', async () => {
      const f = await setupTenantFixture(client)
      await setAuthUser(client, f.userAId, f.tenantId)
      await expect(
        client.query(
          "INSERT INTO public.sales_transactions(tenant_id, transaction_id, user_id, request_hash) VALUES ($1, $2, $3, 'fake')",
          [f.tenantId, `txn-${randomUUID()}`, f.userAId]
        )
      ).rejects.toThrow(/permission denied/i)
    })

    it('10. blocks retry of legacy-unverified historical transaction for both original user and other users', async () => {
      const f = await setupTenantFixture(client)
      const legacyTxnId = `legacy-${randomUUID()}`

      await client.query(
        "INSERT INTO public.sales_transactions(tenant_id, transaction_id, user_id, request_hash, is_legacy_unverified) VALUES ($1, $2, $3, 'LEGACY_UNVERIFIED', true)",
        [f.tenantId, legacyTxnId, f.userAId]
      )

      const items = [{ product_id: f.product1Id, product_unit_id: f.unit1Id, quantity: 2, unit_price: 1000 }]

      await setAuthUser(client, f.userAId, f.tenantId)
      await expect(
        client.query(
          'SELECT * FROM public.record_sales_transaction($1, $2::jsonb, $3::date, $4::text, NULL, NULL, false, NULL, $5::text)',
          [f.tenantId, JSON.stringify(items), '2026-12-06', 'cash', legacyTxnId]
        )
      ).rejects.toThrow(/legacy-unverified|manual reconciliation/i)

      await setAuthUser(client, f.userBId, f.tenantId)
      await expect(
        client.query(
          'SELECT * FROM public.record_sales_transaction($1, $2::jsonb, $3::date, $4::text, NULL, NULL, false, NULL, $5::text)',
          [f.tenantId, JSON.stringify(items), '2026-12-06', 'cash', legacyTxnId]
        )
      ).rejects.toThrow(/legacy-unverified|manual reconciliation/i)
    })

    it('11. blocks retry of historical public.sales rows with NULL user_id or bulk rows without sales_transactions entry', async () => {
      const f = await setupTenantFixture(client, 40)
      const nullUserTxnId = `hist-null-${randomUUID()}`
      const bulkHistTxnId = `hist-bulk-${randomUUID()}`

      await client.query(
        "SELECT set_config('request.jwt.claims', json_build_object('sub', $1::text)::text, false)",
        [f.userAId]
      )
      await client.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [f.userAId])
      await client.query(
        `INSERT INTO public.sales(user_id, tenant_id, product_id, item_name, unit_label, quantity, unit_price, sale_date, payment_method, transaction_id, base_quantity)
         VALUES (NULL, $1, $2, 'IdemWidgetA', 'unit', 2, 1000, '2026-12-01', 'cash', $3, 2)`,
        [f.tenantId, f.product1Id, nullUserTxnId]
      )
      await client.query(
        `INSERT INTO public.sales(user_id, tenant_id, product_id, item_name, unit_label, quantity, unit_price, sale_date, payment_method, transaction_id, base_quantity)
         VALUES ($1, $2, $3, 'IdemWidgetA', 'unit', 1, 1000, '2026-12-01', 'cash', $4, 1),
                ($1, $2, $5, 'IdemWidgetB', 'unit', 2, 500, '2026-12-01', 'cash', $4, 2)`,
        [f.userAId, f.tenantId, f.product1Id, bulkHistTxnId, f.product2Id]
      )

      const stockBefore = await client.query(
        'SELECT product_id, COALESCE(SUM(base_quantity), 0)::int AS qty FROM public.stock_records WHERE tenant_id = $1 AND product_id IN ($2, $3) GROUP BY product_id ORDER BY product_id',
        [f.tenantId, f.product1Id, f.product2Id]
      )

      const items = [{ product_id: f.product1Id, product_unit_id: f.unit1Id, quantity: 2, unit_price: 1000 }]
      await setAuthUser(client, f.userAId, f.tenantId)

      await expect(
        client.query(
          'SELECT * FROM public.record_sales_transaction($1, $2::jsonb, $3::date, $4::text, NULL, NULL, false, NULL, $5::text)',
          [f.tenantId, JSON.stringify(items), '2026-12-06', 'cash', nullUserTxnId]
        )
      ).rejects.toThrow(/legacy-unverified|manual reconciliation/i)

      await expect(
        client.query(
          'SELECT * FROM public.record_sales_transaction($1, $2::jsonb, $3::date, $4::text, NULL, NULL, false, NULL, $5::text)',
          [f.tenantId, JSON.stringify(items), '2026-12-06', 'cash', bulkHistTxnId]
        )
      ).rejects.toThrow(/legacy-unverified|manual reconciliation/i)

      await client.query('RESET ROLE')
      const stockAfter = await client.query(
        'SELECT product_id, COALESCE(SUM(base_quantity), 0)::int AS qty FROM public.stock_records WHERE tenant_id = $1 AND product_id IN ($2, $3) GROUP BY product_id ORDER BY product_id',
        [f.tenantId, f.product1Id, f.product2Id]
      )
      expect(stockAfter.rows).toEqual(stockBefore.rows)

      const nullCount = await client.query('SELECT COUNT(*)::int AS c FROM public.sales WHERE tenant_id = $1 AND transaction_id = $2', [f.tenantId, nullUserTxnId])
      const bulkCount = await client.query('SELECT COUNT(*)::int AS c FROM public.sales WHERE tenant_id = $1 AND transaction_id = $2', [f.tenantId, bulkHistTxnId])
      expect(nullCount.rows[0].c).toBe(1)
      expect(bulkCount.rows[0].c).toBe(2)
    })
  })
}
