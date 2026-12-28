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
  describe.skip('delete_sales_transaction database hardening (skipped, local TEST_DATABASE_URL not set)', () => {
    it('skipped', () => {})
  })
} else {
  const { Client } = await import('pg')

  // Every test runs inside one transaction that is always rolled back, so no
  // fixture data is ever committed and no cleanup is needed.
  describe('delete_sales_transaction database hardening', () => {
    let client: InstanceType<typeof Client>

    beforeAll(async () => {
      client = new Client({ connectionString: TEST_DATABASE_URL })
      await client.connect()
    })

    afterAll(async () => {
      try {
        await client.query('ROLLBACK')
      } catch {
        // no open transaction
      }
      await client.end()
    })

    async function asSuperuser(db: InstanceType<typeof Client>) {
      await db.query('RESET ROLE')
    }

    async function asUser(db: InstanceType<typeof Client>, userId: string | null, role = 'authenticated') {
      await db.query('RESET ROLE')
      await db.query(
        "SELECT set_config('request.jwt.claims', $1, true)",
        [userId ? JSON.stringify({ sub: userId }) : '']
      )
      await db.query(
        "SELECT set_config('request.jwt.claim.sub', $1, true)",
        [userId ?? '']
      )
      await db.query(`SET LOCAL ROLE ${role}`)
    }

    async function expectRejects(db: InstanceType<typeof Client>, sql: string, params: unknown[], pattern?: RegExp) {
      await db.query('SAVEPOINT expect_reject')
      const attempt = db.query(sql, params)
      if (pattern) {
        await expect(attempt).rejects.toThrow(pattern)
      } else {
        await expect(attempt).rejects.toThrow()
      }
      await db.query('ROLLBACK TO SAVEPOINT expect_reject')
    }

    async function createUser(db: InstanceType<typeof Client>, label: string, tenantId: string | null, isAdmin: boolean) {
      await asSuperuser(db)
      const id = randomUUID()
      await db.query('INSERT INTO auth.users(id, email) VALUES ($1, $2)', [id, `${label}-${id}@test.local`])
      // handle_new_user() normally creates the profile; make this robust either way.
      await db.query(
        `INSERT INTO public.profiles(id, email, is_admin, tenant_id, permissions)
         VALUES ($1, $2, $3, $4, $5::jsonb)
         ON CONFLICT (id) DO UPDATE SET is_admin = EXCLUDED.is_admin, tenant_id = EXCLUDED.tenant_id, permissions = EXCLUDED.permissions`,
        [id, `${label}-${id}@test.local`, isAdmin, tenantId, JSON.stringify(
          isAdmin
            ? { can_record_sales: true, can_view_history: true, can_view_stock: true, can_add_stock: true, can_view_analytics: true, can_manage_credit: true }
            : { can_record_sales: true, can_view_history: true, can_view_stock: false, can_add_stock: false, can_view_analytics: false, can_manage_credit: false }
        )]
      )
      return id
    }

    async function createTenantFixture(db: InstanceType<typeof Client>) {
      await asSuperuser(db)
      const tenantId = (await db.query(
        'INSERT INTO public.tenants(name) VALUES ($1) RETURNING id',
        [`del-test-${randomUUID()}`]
      )).rows[0].id as string

      const adminId = await createUser(db, 'admin', tenantId, true)
      const staffId = await createUser(db, 'staff', tenantId, false)
      const staff2Id = await createUser(db, 'staff2', tenantId, false)

      const productId = (await db.query(
        'INSERT INTO public.products(name, tenant_id) VALUES ($1, $2) RETURNING id',
        [`DelWidget-${randomUUID()}`, tenantId]
      )).rows[0].id as string
      const unitId = (await db.query(
        'INSERT INTO public.product_units(product_id, unit_label, unit_price, base_unit_quantity) VALUES ($1, $2, $3, $4) RETURNING id',
        [productId, 'unit', 1000, 1]
      )).rows[0].id as string
      await db.query(
        `INSERT INTO public.stock_records(user_id, product_id, item_name, quantity, cost_price, base_quantity, base_cost, tenant_id)
         VALUES ($1, $2, 'DelWidget', 1000, 600, 1000, 600000, $3)`,
        [adminId, productId, tenantId]
      )
      // Customer for credit sales (credit rules are enforced by a trigger that needs auth context).
      await asUser(db, adminId, 'postgres')
      await db.query(
        'INSERT INTO public.customers(tenant_id, name, allow_credit) VALUES ($1, $2, true)',
        [tenantId, 'Ada Test']
      )
      return { tenantId, adminId, staffId, staff2Id, productId, unitId }
    }

    async function recordSaleAs(
      db: InstanceType<typeof Client>,
      userId: string,
      fx: { tenantId: string; productId: string; unitId: string },
      opts: { payment?: 'cash' | 'credit'; customer?: string } = {}
    ) {
      await asUser(db, userId)
      const items = JSON.stringify([{ product_id: fx.productId, product_unit_id: fx.unitId, quantity: 1, unit_price: 1000 }])
      const res = await db.query(
        `SELECT id FROM public.record_sales_transaction($1, $2::jsonb, current_date, $3, $4, NULL, false, NULL, $5)`,
        [fx.tenantId, items, opts.payment ?? 'cash', opts.customer ?? null, `del-${randomUUID()}`]
      )
      return res.rows[0].id as string
    }

    async function saleExists(db: InstanceType<typeof Client>, saleId: string) {
      await asSuperuser(db)
      const r = await db.query('SELECT 1 FROM public.sales WHERE id = $1', [saleId])
      return r.rowCount === 1
    }

    async function inTransaction(fn: () => Promise<void>) {
      await client.query('BEGIN')
      try {
        await fn()
      } finally {
        await client.query('ROLLBACK')
      }
    }

    it('admin can delete a cash sale in their own tenant', async () => {
      await inTransaction(async () => {
        const fx = await createTenantFixture(client)
        const saleId = await recordSaleAs(client, fx.staffId, fx, {})
        await asUser(client, fx.adminId)
        await client.query('SELECT public.delete_sales_transaction($1)', [saleId])
        expect(await saleExists(client, saleId)).toBe(false)
      })
    })

    it('staff can still delete a sale they recorded themselves (existing behaviour preserved)', async () => {
      await inTransaction(async () => {
        const fx = await createTenantFixture(client)
        const saleId = await recordSaleAs(client, fx.staffId, fx, {})
        await asUser(client, fx.staffId)
        await client.query('SELECT public.delete_sales_transaction($1)', [saleId])
        expect(await saleExists(client, saleId)).toBe(false)
      })
    })

    it("staff cannot delete another staff member's sale", async () => {
      await inTransaction(async () => {
        const fx = await createTenantFixture(client)
        const saleId = await recordSaleAs(client, fx.staffId, fx, {})
        await asUser(client, fx.staff2Id)
        await expectRejects(client, 'SELECT public.delete_sales_transaction($1)', [saleId], /not found or access denied/i)
        expect(await saleExists(client, saleId)).toBe(true)
      })
    })

    it('REMOVED staff can no longer delete a sale they recorded before removal', async () => {
      await inTransaction(async () => {
        const fx = await createTenantFixture(client)
        const saleId = await recordSaleAs(client, fx.staffId, fx, {})

        await asUser(client, fx.adminId)
        await client.query('SELECT public.remove_staff_member($1)', [fx.staffId])

        await asUser(client, fx.staffId)
        await expectRejects(client, 'SELECT public.delete_sales_transaction($1)', [saleId], /not found or access denied/i)
        expect(await saleExists(client, saleId)).toBe(true)
      })
    })

    it('staff who moved to a different business cannot delete sales from the old one', async () => {
      await inTransaction(async () => {
        const fx = await createTenantFixture(client)
        const saleId = await recordSaleAs(client, fx.staffId, fx, {})

        await asSuperuser(client)
        const otherTenantId = (await client.query(
          'INSERT INTO public.tenants(name) VALUES ($1) RETURNING id',
          [`del-other-${randomUUID()}`]
        )).rows[0].id as string
        await client.query('UPDATE public.profiles SET tenant_id = $1 WHERE id = $2', [otherTenantId, fx.staffId])

        await asUser(client, fx.staffId)
        await expectRejects(client, 'SELECT public.delete_sales_transaction($1)', [saleId], /not found or access denied/i)
        expect(await saleExists(client, saleId)).toBe(true)
      })
    })

    it("an admin of another business cannot delete this business's sale", async () => {
      await inTransaction(async () => {
        const fx = await createTenantFixture(client)
        const other = await createTenantFixture(client)
        const saleId = await recordSaleAs(client, fx.staffId, fx, {})
        await asUser(client, other.adminId)
        await expectRejects(client, 'SELECT public.delete_sales_transaction($1)', [saleId], /not found or access denied/i)
        expect(await saleExists(client, saleId)).toBe(true)
      })
    })

    it('a sale that has credit payments cannot be deleted, and its payment history is kept', async () => {
      await inTransaction(async () => {
        const fx = await createTenantFixture(client)
        const saleId = await recordSaleAs(client, fx.adminId, fx, { payment: 'credit', customer: 'Ada Test' })

        await asUser(client, fx.adminId)
        await client.query("SELECT public.record_credit_payment($1, 400, 'cash', 'part payment')", [saleId])

        await expectRejects(client, 'SELECT public.delete_sales_transaction($1)', [saleId], /credit payments/i)

        await asSuperuser(client)
        expect(await saleExists(client, saleId)).toBe(true)
        const payments = await client.query('SELECT count(*)::int AS n FROM public.credit_payments WHERE sale_id = $1', [saleId])
        expect(payments.rows[0].n).toBe(1)
      })
    })

    it('a credit sale with NO payments can still be deleted', async () => {
      await inTransaction(async () => {
        const fx = await createTenantFixture(client)
        const saleId = await recordSaleAs(client, fx.adminId, fx, { payment: 'credit', customer: 'Ada Test' })
        await asUser(client, fx.adminId)
        await client.query('SELECT public.delete_sales_transaction($1)', [saleId])
        expect(await saleExists(client, saleId)).toBe(false)
      })
    })

    it('the database itself refuses to delete a sale that has payments (not only the RPC)', async () => {
      await inTransaction(async () => {
        const fx = await createTenantFixture(client)
        const saleId = await recordSaleAs(client, fx.adminId, fx, { payment: 'credit', customer: 'Ada Test' })
        await asUser(client, fx.adminId)
        await client.query("SELECT public.record_credit_payment($1, 400, 'cash', NULL)", [saleId])

        await asSuperuser(client) // bypasses RLS: only the foreign key can protect the payment now
        await expectRejects(client, 'DELETE FROM public.sales WHERE id = $1', [saleId], /credit_payments_sale_id_fkey|violates foreign key/i)
      })
    })

    it('deleting a whole business still works (cleanup is not blocked by the new constraint)', async () => {
      await inTransaction(async () => {
        const fx = await createTenantFixture(client)
        const saleId = await recordSaleAs(client, fx.adminId, fx, { payment: 'credit', customer: 'Ada Test' })
        await asUser(client, fx.adminId)
        await client.query("SELECT public.record_credit_payment($1, 400, 'cash', NULL)", [saleId])

        await asSuperuser(client)
        await client.query('DELETE FROM public.profiles WHERE tenant_id = $1', [fx.tenantId])
        await client.query('DELETE FROM public.tenants WHERE id = $1', [fx.tenantId])
        const left = await client.query('SELECT count(*)::int AS n FROM public.sales WHERE tenant_id = $1', [fx.tenantId])
        expect(left.rows[0].n).toBe(0)
      })
    })

    it('anonymous callers cannot execute the function at all', async () => {
      await inTransaction(async () => {
        const fx = await createTenantFixture(client)
        const saleId = await recordSaleAs(client, fx.adminId, fx, {})
        await asUser(client, null, 'anon')
        await expectRejects(client, 'SELECT public.delete_sales_transaction($1)', [saleId], /permission denied/i)
      })
    })
  })
}
