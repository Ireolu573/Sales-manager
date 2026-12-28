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
  describe.skip('staff permissions database integration (skipped, local TEST_DATABASE_URL not set)', () => {
    it('skipped', () => {})
  })
} else {
  const { Client } = await import('pg')

  describe('staff permissions database integration', () => {
    let client: InstanceType<typeof Client>
    const createdTenantIds: string[] = []
    const createdUserIds: string[] = []

    beforeAll(async () => {
      client = new Client({ connectionString: TEST_DATABASE_URL })
      await client.connect()
      await client.query(`SELECT set_config('request.jwt.claims', '{}', false)`)
      await client.query(`SELECT set_config('request.jwt.claim.sub', '', false)`)
    })

    afterAll(async () => {
      try {
        await client.query('RESET ROLE')
        for (const uId of createdUserIds) {
          await client.query('DELETE FROM public.profiles WHERE id = $1', [uId])
        }
        for (const tId of createdTenantIds) {
          await client.query('DELETE FROM public.tenants WHERE id = $1', [tId])
        }
        for (const uId of createdUserIds) {
          await client.query('DELETE FROM auth.users WHERE id = $1', [uId])
        }
      } finally {
        await client.end()
      }
    })

    async function setAuthUser(db: InstanceType<typeof Client>, userId: string) {
      await db.query('SET LOCAL ROLE authenticated')
      await db.query(`SELECT set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: userId, role: 'authenticated' }),
      ])
      await db.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [userId])
      await db.query(`SELECT set_config('request.jwt.claim.role', 'authenticated', true)`)
    }

    async function setAnon(db: InstanceType<typeof Client>) {
      await db.query('SET LOCAL ROLE anon')
      await db.query(`SELECT set_config('request.jwt.claims', '{}', true)`)
      await db.query(`SELECT set_config('request.jwt.claim.sub', '', true)`)
      await db.query(`SELECT set_config('request.jwt.claim.role', 'anon', true)`)
    }

    async function expectRejects(db: InstanceType<typeof Client>, sql: string, params: unknown[] = []) {
      await db.query('SAVEPOINT sp')
      await expect(db.query(sql, params)).rejects.toThrow()
      await db.query('ROLLBACK TO SAVEPOINT sp')
    }

    async function createTestUser(email: string, isAdmin: boolean, tenantId: string | null) {
      const id = randomUUID()
      createdUserIds.push(id)
      // Satisfy foreign keys referencing auth.users (e.g. credit_payments.received_by)
      // and handle the on_auth_user_created trigger that pre-creates public.profiles.
      await client.query('INSERT INTO auth.users(id, email) VALUES ($1, $2)', [id, email])
      await client.query(
        `INSERT INTO public.profiles(id, email, is_admin, tenant_id)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (id) DO UPDATE
           SET email = EXCLUDED.email,
               is_admin = EXCLUDED.is_admin,
               tenant_id = EXCLUDED.tenant_id`,
        [id, email, isAdmin, tenantId],
      )
      return id
    }

    async function setupTwoTenants() {
      await client.query('RESET ROLE')
      const t1 = (await client.query('INSERT INTO public.tenants(name) VALUES($1) RETURNING id', [`perm-t1-${randomUUID()}`])).rows[0].id as string
      const t2 = (await client.query('INSERT INTO public.tenants(name) VALUES($1) RETURNING id', [`perm-t2-${randomUUID()}`])).rows[0].id as string
      createdTenantIds.push(t1, t2)

      const admin1 = await createTestUser(`admin1-${randomUUID()}@test.local`, true, t1)
      const admin1b = await createTestUser(`admin1b-${randomUUID()}@test.local`, true, t1)
      const staff1 = await createTestUser(`staff1-${randomUUID()}@test.local`, false, t1)
      const staff2 = await createTestUser(`staff2-${randomUUID()}@test.local`, false, t2)

      return { t1, t2, admin1, admin1b, staff1, staff2 }
    }

    async function setupProductAndStock(tenantId: string, adminId: string) {
      await client.query('RESET ROLE')
      const productId = (await client.query(
        `INSERT INTO public.products(tenant_id, name, is_active) VALUES ($1, $2, true) RETURNING id`,
        [tenantId, `Maize-${randomUUID().slice(0, 6)}`],
      )).rows[0].id as string
      const unitId = (await client.query(
        `INSERT INTO public.product_units(product_id, unit_label, unit_price, base_unit_quantity) VALUES ($1, 'bag', 1000, 1) RETURNING id`,
        [productId],
      )).rows[0].id as string
      const stockId = (await client.query(
        `INSERT INTO public.stock_records(tenant_id, user_id, product_id, item_name, quantity, cost_price, base_quantity, base_cost)
         VALUES ($1, $2, $3, 'Maize', 100, 500, 100, 50000) RETURNING id`,
        [tenantId, adminId, productId],
      )).rows[0].id as string
      return { productId, unitId, stockId }
    }

    async function setStaffPermissions(userId: string, perms: Record<string, unknown> | null) {
      await client.query('RESET ROLE')
      await client.query(`UPDATE public.profiles SET permissions = $2::jsonb WHERE id = $1`, [
        userId,
        perms === null ? null : JSON.stringify(perms),
      ])
    }

    it('allows tenant admin to update staff permissions and ignores unknown keys', async () => {
      const { admin1, staff1 } = await setupTwoTenants()
      await client.query('BEGIN')
      try {
        await setAuthUser(client, admin1)
        const res = await client.query(
          `SELECT public.update_staff_permissions($1, $2::jsonb) AS perms`,
          [staff1, JSON.stringify({ can_add_stock: true, unknown_key: true })],
        )
        expect(res.rows[0].perms.can_add_stock).toBe(true)
        expect(res.rows[0].perms.unknown_key).toBeUndefined()
      } finally {
        await client.query('ROLLBACK')
      }
    })

    it('rejects non-boolean permission values', async () => {
      const { admin1, staff1 } = await setupTwoTenants()
      await client.query('BEGIN')
      try {
        await setAuthUser(client, admin1)
        await expectRejects(
          client,
          `SELECT public.update_staff_permissions($1, $2::jsonb)`,
          [staff1, JSON.stringify({ can_add_stock: 'yes' })],
        )
      } finally {
        await client.query('ROLLBACK')
      }
    })

    it('preserves omitted keys and repairs malformed existing permissions', async () => {
      const { admin1, staff1 } = await setupTwoTenants()
      await setStaffPermissions(staff1, { can_record_sales: 'bad' })

      await client.query('BEGIN')
      try {
        await setAuthUser(client, admin1)
        const res = await client.query(
          `SELECT public.update_staff_permissions($1, $2::jsonb) AS perms`,
          [staff1, JSON.stringify({ can_manage_credit: true })],
        )
        expect(res.rows[0].perms).toEqual({
          can_record_sales: true,
          can_view_history: true,
          can_view_stock: false,
          can_add_stock: false,
          can_view_analytics: false,
          can_manage_credit: true,
        })
      } finally {
        await client.query('ROLLBACK')
      }
    })

    it('rejects non-admin, self-modification, another admin, and cross-tenant updates', async () => {
      const { admin1, admin1b, staff1, staff2 } = await setupTwoTenants()
      await client.query('BEGIN')
      try {
        await setAuthUser(client, staff1)
        await expectRejects(client, `SELECT public.update_staff_permissions($1, '{"can_add_stock":true}'::jsonb)`, [staff1])

        await setAuthUser(client, admin1)
        await expectRejects(client, `SELECT public.update_staff_permissions($1, '{"can_add_stock":true}'::jsonb)`, [admin1])
        await expectRejects(client, `SELECT public.update_staff_permissions($1, '{"can_add_stock":true}'::jsonb)`, [admin1b])
        await expectRejects(client, `SELECT public.update_staff_permissions($1, '{"can_add_stock":true}'::jsonb)`, [staff2])
      } finally {
        await client.query('ROLLBACK')
      }
    })

    it('allows admin to remove staff and blocks former tenant access', async () => {
      const { admin1, admin1b, staff1, staff2 } = await setupTwoTenants()
      await client.query('BEGIN')
      try {
        await setAuthUser(client, staff1)
        await expectRejects(client, `SELECT public.remove_staff_member($1)`, [staff1])

        await setAuthUser(client, admin1)
        await expectRejects(client, `SELECT public.remove_staff_member($1)`, [admin1])
        await expectRejects(client, `SELECT public.remove_staff_member($1)`, [admin1b])
        await expectRejects(client, `SELECT public.remove_staff_member($1)`, [staff2])

        await client.query(`SELECT public.remove_staff_member($1)`, [staff1])

        await setAuthUser(client, staff1)
        const tenantRes = await client.query(`SELECT public.current_tenant_id() AS tid`)
        expect(tenantRes.rows[0].tid).toBeNull()
        const permRes = await client.query(`SELECT public.has_staff_permission('can_record_sales') AS allowed`)
        expect(permRes.rows[0].allowed).toBe(false)
      } finally {
        await client.query('ROLLBACK')
      }
    })

    it('keeps direct profiles table updates blocked', async () => {
      const { admin1, staff1 } = await setupTwoTenants()
      await client.query('BEGIN')
      try {
        await setAuthUser(client, admin1)
        const res = await client.query(`UPDATE public.profiles SET is_admin = true WHERE id = $1 RETURNING id`, [staff1])
        expect(res.rowCount).toBe(0)
      } finally {
        await client.query('ROLLBACK')
      }
    })

    it('evaluates has_staff_permission safely for admins, staff, invalid keys, and malformed JSON', async () => {
      const { admin1, staff1 } = await setupTwoTenants()
      await client.query('BEGIN')
      try {
        await setAuthUser(client, admin1)
        expect((await client.query(`SELECT public.has_staff_permission('can_manage_credit') AS ok`)).rows[0].ok).toBe(true)
        expect((await client.query(`SELECT public.has_staff_permission('not_a_real_perm') AS ok`)).rows[0].ok).toBe(false)

        await setAuthUser(client, staff1)
        expect((await client.query(`SELECT public.has_staff_permission('can_record_sales') AS ok`)).rows[0].ok).toBe(true)
        expect((await client.query(`SELECT public.has_staff_permission('can_view_stock') AS ok`)).rows[0].ok).toBe(false)
        expect((await client.query(`SELECT public.has_staff_permission('can_add_stock') AS ok`)).rows[0].ok).toBe(false)
        expect((await client.query(`SELECT public.has_staff_permission('unknown') AS ok`)).rows[0].ok).toBe(false)

        await client.query('RESET ROLE')
        await setStaffPermissions(staff1, null)
        await setAuthUser(client, staff1)
        expect((await client.query(`SELECT public.has_staff_permission('can_record_sales') AS ok`)).rows[0].ok).toBe(false)

        await client.query('RESET ROLE')
        await setStaffPermissions(staff1, { can_record_sales: 'true' })
        await setAuthUser(client, staff1)
        expect((await client.query(`SELECT public.has_staff_permission('can_record_sales') AS ok`)).rows[0].ok).toBe(false)
      } finally {
        await client.query('ROLLBACK')
      }
    })

    it('enforces can_record_sales in record_sales_transaction', async () => {
      const { t1, admin1, staff1 } = await setupTwoTenants()
      const { productId, unitId } = await setupProductAndStock(t1, admin1)
      const items = JSON.stringify([{ product_id: productId, product_unit_id: unitId, quantity: 1, unit_price: 1000 }])

      await setStaffPermissions(staff1, {
        can_record_sales: false,
        can_view_history: false,
        can_view_stock: false,
        can_add_stock: false,
        can_view_analytics: false,
        can_manage_credit: false,
      })

      await client.query('BEGIN')
      try {
        await setAuthUser(client, staff1)
        await expectRejects(
          client,
          `SELECT * FROM public.record_sales_transaction($1, $2::jsonb, current_date, 'cash', NULL, NULL, false, NULL, $3)`,
          [t1, items, `TXN-DENY-${randomUUID()}`],
        )

        await client.query('RESET ROLE')
        await setStaffPermissions(staff1, {
          can_record_sales: true,
          can_view_history: false,
          can_view_stock: false,
          can_add_stock: false,
          can_view_analytics: false,
          can_manage_credit: false,
        })
        await setAuthUser(client, staff1)
        const allowed = await client.query(
          `SELECT * FROM public.record_sales_transaction($1, $2::jsonb, current_date, 'cash', NULL, NULL, false, NULL, $3)`,
          [t1, items, `TXN-OK-${randomUUID()}`],
        )
        expect(allowed.rowCount).toBe(1)

        await setAuthUser(client, admin1)
        const adminSale = await client.query(
          `SELECT * FROM public.record_sales_transaction($1, $2::jsonb, current_date, 'cash', NULL, NULL, false, NULL, $3)`,
          [t1, items, `TXN-ADMIN-${randomUUID()}`],
        )
        expect(adminSale.rowCount).toBe(1)
      } finally {
        await client.query('ROLLBACK')
      }
    })

    it('enforces sales and stock RLS policies plus get_inventory_summary by permission and tenant', async () => {
      const { t1, t2, admin1, staff1, staff2 } = await setupTwoTenants()
      const { productId, unitId, stockId } = await setupProductAndStock(t1, admin1)
      const items = JSON.stringify([{ product_id: productId, product_unit_id: unitId, quantity: 1, unit_price: 1000 }])

      await client.query('BEGIN')
      try {
        await setAuthUser(client, admin1)
        await client.query(
          `SELECT * FROM public.record_sales_transaction($1, $2::jsonb, current_date, 'cash', NULL, NULL, false, NULL, $3)`,
          [t1, items, `TXN-SEED-${randomUUID()}`],
        )

        // Staff with no read permissions
        await client.query('RESET ROLE')
        await setStaffPermissions(staff1, {
          can_record_sales: true,
          can_view_history: false,
          can_view_stock: false,
          can_add_stock: false,
          can_view_analytics: false,
          can_manage_credit: false,
        })
        await setAuthUser(client, staff1)
        expect((await client.query(`SELECT id FROM public.sales WHERE tenant_id = $1`, [t1])).rowCount).toBe(0)
        expect((await client.query(`SELECT id FROM public.stock_records WHERE tenant_id = $1`, [t1])).rowCount).toBe(0)
        await expectRejects(
          client,
          `INSERT INTO public.stock_records(tenant_id, user_id, product_id, item_name, quantity, cost_price, base_quantity, base_cost)
           VALUES ($1, $2, $3, 'Maize', 10, 500, 10, 5000)`,
          [t1, staff1, productId],
        )
        await expectRejects(client, `SELECT * FROM public.get_inventory_summary($1)`, [t1])

        // Staff with can_view_history
        await client.query('RESET ROLE')
        await setStaffPermissions(staff1, {
          can_record_sales: false,
          can_view_history: true,
          can_view_stock: false,
          can_add_stock: false,
          can_view_analytics: false,
          can_manage_credit: false,
        })
        await setAuthUser(client, staff1)
        expect((await client.query(`SELECT id FROM public.sales WHERE tenant_id = $1`, [t1])).rowCount).toBe(1)

        // Staff with can_view_stock
        await client.query('RESET ROLE')
        await setStaffPermissions(staff1, {
          can_record_sales: false,
          can_view_history: false,
          can_view_stock: true,
          can_add_stock: false,
          can_view_analytics: false,
          can_manage_credit: false,
        })
        await setAuthUser(client, staff1)
        expect((await client.query(`SELECT id FROM public.stock_records WHERE tenant_id = $1`, [t1])).rowCount).toBe(1)
        expect((await client.query(`SELECT * FROM public.get_inventory_summary($1)`, [t1])).rowCount).toBe(1)

        // Staff with can_add_stock can insert but cannot delete
        await client.query('RESET ROLE')
        await setStaffPermissions(staff1, {
          can_record_sales: false,
          can_view_history: false,
          can_view_stock: false,
          can_add_stock: true,
          can_view_analytics: false,
          can_manage_credit: false,
        })
        await setAuthUser(client, staff1)
        const ins = await client.query(
          `INSERT INTO public.stock_records(tenant_id, user_id, product_id, item_name, quantity, cost_price, base_quantity, base_cost)
           VALUES ($1, $2, $3, 'Maize', 10, 500, 10, 5000) RETURNING id`,
          [t1, staff1, productId],
        )
        expect(ins.rowCount).toBe(1)
        const del = await client.query(`DELETE FROM public.stock_records WHERE id = $1 RETURNING id`, [stockId])
        expect(del.rowCount).toBe(0)

        // Cross-tenant staff cannot read t1 even with full perms
        await client.query('RESET ROLE')
        await setStaffPermissions(staff2, {
          can_record_sales: true,
          can_view_history: true,
          can_view_stock: true,
          can_add_stock: true,
          can_view_analytics: true,
          can_manage_credit: true,
        })
        await setAuthUser(client, staff2)
        expect((await client.query(`SELECT id FROM public.sales WHERE tenant_id = $1`, [t1])).rowCount).toBe(0)
        expect((await client.query(`SELECT id FROM public.stock_records WHERE tenant_id = $1`, [t1])).rowCount).toBe(0)
        await expectRejects(client, `SELECT * FROM public.get_inventory_summary($1)`, [t1])
        expect((await client.query(`SELECT id FROM public.sales WHERE tenant_id = $1`, [t2])).rowCount).toBe(0)

        // Strict stock isolation: NULL tenant_id and fuzzy-name stock records are excluded
        await client.query('RESET ROLE')
        const riceProductId = (await client.query(
          `INSERT INTO public.products(tenant_id, name, is_active) VALUES ($1, 'Rice', true) RETURNING id`,
          [t1],
        )).rows[0].id as string
        const riceUnitId = (await client.query(
          `INSERT INTO public.product_units(product_id, unit_label, unit_price, base_unit_quantity) VALUES ($1, 'bag', 1000, 1) RETURNING id`,
          [riceProductId],
        )).rows[0].id as string
        await client.query(
          `INSERT INTO public.stock_records(tenant_id, user_id, product_id, item_name, quantity, cost_price, base_quantity, base_cost)
           VALUES (NULL, $1, $2, 'Rice', 50, 500, 50, 25000)`,
          [admin1, riceProductId],
        )
        await client.query(
          `INSERT INTO public.stock_records(tenant_id, user_id, product_id, item_name, quantity, cost_price, base_quantity, base_cost)
           VALUES ($1, $2, NULL, 'Brown Rice', 50, 500, 50, 25000)`,
          [t1, admin1],
        )
        await setAuthUser(client, admin1)
        await expectRejects(
          client,
          `SELECT * FROM public.record_sales_transaction($1, $2::jsonb, current_date, 'cash', NULL, NULL, false, NULL, $3)`,
          [t1, JSON.stringify([{ product_id: riceProductId, product_unit_id: riceUnitId, quantity: 1, unit_price: 1000 }]), `TXN-STRICT-${randomUUID()}`],
        )
      } finally {
        await client.query('ROLLBACK')
      }
    })

    it('matches inventory strictly by tenant_id and product_id without name fallback', async () => {
      const { t1, admin1 } = await setupTwoTenants()
      await client.query('RESET ROLE')
      // Two distinct products with the exact same normalized name in the same tenant
      const prodA = (await client.query(
        `INSERT INTO public.products(tenant_id, name, is_active) VALUES ($1, 'Maize', true) RETURNING id`,
        [t1],
      )).rows[0].id as string
      const unitA = (await client.query(
        `INSERT INTO public.product_units(product_id, unit_label, unit_price, base_unit_quantity) VALUES ($1, 'bag', 1000, 1) RETURNING id`,
        [prodA],
      )).rows[0].id as string
      const prodB = (await client.query(
        `INSERT INTO public.products(tenant_id, name, is_active) VALUES ($1, ' maize ', true) RETURNING id`,
        [t1],
      )).rows[0].id as string
      const unitB = (await client.query(
        `INSERT INTO public.product_units(product_id, unit_label, unit_price, base_unit_quantity) VALUES ($1, 'bag', 1000, 1) RETURNING id`,
        [prodB],
      )).rows[0].id as string

      // Stock for prodA (10 units)
      await client.query(
        `INSERT INTO public.stock_records(tenant_id, user_id, product_id, item_name, quantity, cost_price, base_quantity, base_cost)
         VALUES ($1, $2, $3, 'Maize', 10, 500, 10, 5000)`,
        [t1, admin1, prodA],
      )
      // Stock with NULL product_id and matching name (50 units) - must be ignored
      await client.query(
        `INSERT INTO public.stock_records(tenant_id, user_id, product_id, item_name, quantity, cost_price, base_quantity, base_cost)
         VALUES ($1, $2, NULL, 'Maize', 50, 500, 50, 25000)`,
        [t1, admin1],
      )
      // Stock for prodB with matching item_name (25 units) - must not count for prodA
      await client.query(
        `INSERT INTO public.stock_records(tenant_id, user_id, product_id, item_name, quantity, cost_price, base_quantity, base_cost)
         VALUES ($1, $2, $3, 'Maize', 25, 500, 25, 12500)`,
        [t1, admin1, prodB],
      )

      await client.query('BEGIN')
      try {
        await setAuthUser(client, admin1)
        const summaryBefore = (await client.query(`SELECT * FROM public.get_inventory_summary($1)`, [t1])).rows
        const rowA = summaryBefore.find(r => r.product_id === prodA)
        const rowB = summaryBefore.find(r => r.product_id === prodB)
        expect(Number(rowA.available_stock)).toBe(10)
        expect(Number(rowB.available_stock)).toBe(25)

        // Selling 11 units of prodA must fail (cannot borrow NULL or prodB stock)
        await expectRejects(
          client,
          `SELECT * FROM public.record_sales_transaction($1, $2::jsonb, current_date, 'cash', NULL, NULL, false, NULL, $3)`,
          [t1, JSON.stringify([{ product_id: prodA, product_unit_id: unitA, quantity: 11, unit_price: 1000 }]), `TXN-PROD-OVER-${randomUUID()}`],
        )

        // Selling 4 units of prodA succeeds and only deducts from prodA
        await client.query(
          `SELECT * FROM public.record_sales_transaction($1, $2::jsonb, current_date, 'cash', NULL, NULL, false, NULL, $3)`,
          [t1, JSON.stringify([{ product_id: prodA, product_unit_id: unitA, quantity: 4, unit_price: 1000 }]), `TXN-PROD-A-${randomUUID()}`],
        )
        const summaryAfter = (await client.query(`SELECT * FROM public.get_inventory_summary($1)`, [t1])).rows
        expect(Number(summaryAfter.find(r => r.product_id === prodA).available_stock)).toBe(6)
        expect(Number(summaryAfter.find(r => r.product_id === prodB).available_stock)).toBe(25)

        // Selling 25 units of prodB still succeeds independently
        const saleB = await client.query(
          `SELECT * FROM public.record_sales_transaction($1, $2::jsonb, current_date, 'cash', NULL, NULL, false, NULL, $3)`,
          [t1, JSON.stringify([{ product_id: prodB, product_unit_id: unitB, quantity: 25, unit_price: 1000 }]), `TXN-PROD-B-${randomUUID()}`],
        )
        expect(saleB.rowCount).toBe(1)
      } finally {
        await client.query('ROLLBACK')
      }
    })

    it('lets staff read their own sales while hiding other users sales without view permissions', async () => {
      const { t1, admin1, staff1 } = await setupTwoTenants()
      const { productId, unitId } = await setupProductAndStock(t1, admin1)
      const items = JSON.stringify([{ product_id: productId, product_unit_id: unitId, quantity: 1, unit_price: 1000 }])

      await setStaffPermissions(staff1, {
        can_record_sales: true,
        can_view_history: false,
        can_view_stock: false,
        can_add_stock: false,
        can_view_analytics: false,
        can_manage_credit: false,
      })

      await client.query('BEGIN')
      try {
        await setAuthUser(client, admin1)
        const adminSaleId = (await client.query(
          `SELECT id FROM public.record_sales_transaction($1, $2::jsonb, current_date, 'cash', NULL, NULL, false, NULL, $3)`,
          [t1, items, `TXN-OTHER-${randomUUID()}`],
        )).rows[0].id as string

        await setAuthUser(client, staff1)
        const ownSaleId = (await client.query(
          `SELECT id FROM public.record_sales_transaction($1, $2::jsonb, current_date, 'cash', NULL, NULL, false, NULL, $3)`,
          [t1, items, `TXN-OWN-${randomUUID()}`],
        )).rows[0].id as string

        expect((await client.query(`SELECT id FROM public.sales WHERE id = $1`, [ownSaleId])).rowCount).toBe(1)
        expect((await client.query(`SELECT id FROM public.sales WHERE id = $1`, [adminSaleId])).rowCount).toBe(0)
      } finally {
        await client.query('ROLLBACK')
      }
    })

    it('enforces can_manage_credit in record_credit_payment and blocks unauthenticated calls', async () => {
      const { t1, admin1, staff1 } = await setupTwoTenants()
      const { productId, unitId } = await setupProductAndStock(t1, admin1)
      const items = JSON.stringify([{ product_id: productId, product_unit_id: unitId, quantity: 1, unit_price: 1000 }])

      await client.query('BEGIN')
      try {
        await setAuthUser(client, admin1)
        await client.query(
          `INSERT INTO public.customers(tenant_id, name, allow_credit) VALUES ($1, 'Test Customer', true)`,
          [t1],
        )
        const saleId = (await client.query(
          `SELECT id FROM public.record_sales_transaction($1, $2::jsonb, current_date, 'credit', 'Test Customer', NULL, false, NULL, $3)`,
          [t1, items, `TXN-CRED-${randomUUID()}`],
        )).rows[0].id as string
        const cashSaleId = (await client.query(
          `SELECT id FROM public.record_sales_transaction($1, $2::jsonb, current_date, 'cash', NULL, NULL, false, NULL, $3)`,
          [t1, items, `TXN-CASH-${randomUUID()}`],
        )).rows[0].id as string
        const transferSaleId = (await client.query(
          `SELECT id FROM public.record_sales_transaction($1, $2::jsonb, current_date, 'transfer', NULL, NULL, false, NULL, $3)`,
          [t1, items, `TXN-XFER-${randomUUID()}`],
        )).rows[0].id as string

        await client.query('RESET ROLE')
        await setStaffPermissions(staff1, {
          can_record_sales: true,
          can_view_history: true,
          can_view_stock: false,
          can_add_stock: false,
          can_view_analytics: false,
          can_manage_credit: false,
        })
        await setAuthUser(client, staff1)
        await expectRejects(
          client,
          `SELECT * FROM public.record_credit_payment($1, 200, 'cash', 'Denied')`,
          [saleId],
        )

        await client.query('RESET ROLE')
        await setStaffPermissions(staff1, {
          can_record_sales: false,
          can_view_history: false,
          can_view_stock: false,
          can_add_stock: false,
          can_view_analytics: false,
          can_manage_credit: true,
        })
        await setAuthUser(client, staff1)
        const visibleCredit = await client.query(`SELECT id FROM public.sales WHERE id = $1`, [saleId])
        expect(visibleCredit.rowCount).toBe(1)
        const hiddenCash = await client.query(`SELECT id FROM public.sales WHERE id = $1`, [cashSaleId])
        expect(hiddenCash.rowCount).toBe(0)
        await expectRejects(
          client,
          `SELECT * FROM public.record_credit_payment($1, 200, 'cash', 'CashSaleDenied')`,
          [cashSaleId],
        )
        await expectRejects(
          client,
          `SELECT * FROM public.record_credit_payment($1, 200, 'cash', 'TransferSaleDenied')`,
          [transferSaleId],
        )
        await expectRejects(
          client,
          `SELECT * FROM public.record_credit_payment($1, NULL, 'cash', 'NullAmount')`,
          [saleId],
        )
        await expectRejects(
          client,
          `SELECT * FROM public.record_credit_payment($1, 0, 'cash', 'ZeroAmount')`,
          [saleId],
        )
        await expectRejects(
          client,
          `SELECT * FROM public.record_credit_payment($1, -50, 'cash', 'NegativeAmount')`,
          [saleId],
        )
        await expectRejects(
          client,
          `SELECT * FROM public.record_credit_payment($1, 1001, 'cash', 'ExcessiveAmount')`,
          [saleId],
        )
        const pay = await client.query(
          `SELECT * FROM public.record_credit_payment($1, 200, 'cash', 'Allowed')`,
          [saleId],
        )
        expect(pay.rowCount).toBe(1)

        await setAnon(client)
        await expectRejects(client, `SELECT public.has_staff_permission('can_record_sales')`)
        await expectRejects(client, `SELECT * FROM public.record_credit_payment($1, 100, 'cash', 'Anon')`, [saleId])
      } finally {
        await client.query('ROLLBACK')
      }
    })

    it('handles concurrent permission updates safely', async () => {
      const { admin1, staff1 } = await setupTwoTenants()
      const c1 = new Client({ connectionString: TEST_DATABASE_URL })
      const c2 = new Client({ connectionString: TEST_DATABASE_URL })
      await Promise.all([c1.connect(), c2.connect()])

      try {
        await Promise.all([
          (async () => {
            await c1.query('BEGIN')
            await setAuthUser(c1, admin1)
            await c1.query(`SELECT public.update_staff_permissions($1, '{"can_add_stock":true}'::jsonb)`, [staff1])
            await c1.query('COMMIT')
          })(),
          (async () => {
            await c2.query('BEGIN')
            await setAuthUser(c2, admin1)
            await c2.query(`SELECT public.update_staff_permissions($1, '{"can_manage_credit":true}'::jsonb)`, [staff1])
            await c2.query('COMMIT')
          })(),
        ])

        await client.query('RESET ROLE')
        const finalRes = await client.query(`SELECT permissions FROM public.profiles WHERE id = $1`, [staff1])
        expect(finalRes.rows[0].permissions.can_add_stock).toBe(true)
        expect(finalRes.rows[0].permissions.can_manage_credit).toBe(true)
      } finally {
        await Promise.all([c1.end(), c2.end()])
      }
    })

    it('rejects NULL and cross-tenant product_id on stock_records INSERT', async () => {
      const { t1, t2, admin1, staff1 } = await setupTwoTenants()
      await client.query('RESET ROLE')
      const t2ProductId = (await client.query(
        `INSERT INTO public.products(tenant_id, name, is_active) VALUES ($1, 'OtherTenantProduct', true) RETURNING id`,
        [t2],
      )).rows[0].id as string
      await setStaffPermissions(staff1, {
        can_record_sales: false,
        can_view_history: false,
        can_view_stock: true,
        can_add_stock: true,
        can_view_analytics: false,
        can_manage_credit: false,
      })

      await client.query('BEGIN')
      try {
        await setAuthUser(client, staff1)
        await expectRejects(
          client,
          `INSERT INTO public.stock_records(tenant_id, user_id, product_id, item_name, quantity, cost_price, base_quantity, base_cost)
           VALUES ($1, $2, NULL, 'MissingProduct', 5, 100, 5, 500)`,
          [t1, staff1],
        )
        await expectRejects(
          client,
          `INSERT INTO public.stock_records(tenant_id, user_id, product_id, item_name, quantity, cost_price, base_quantity, base_cost)
           VALUES ($1, $2, $3, 'CrossTenantProduct', 5, 100, 5, 500)`,
          [t1, staff1, t2ProductId],
        )
        await setAuthUser(client, admin1)
        await expectRejects(
          client,
          `INSERT INTO public.stock_records(tenant_id, user_id, product_id, item_name, quantity, cost_price, base_quantity, base_cost)
           VALUES ($1, $2, NULL, 'AdminMissingProduct', 5, 100, 5, 500)`,
          [t1, admin1],
        )
      } finally {
        await client.query('ROLLBACK')
      }
    })

    it('grants analytics-only staff read access to sales, stock_records, and inventory summary', async () => {
      const { t1, admin1, staff1 } = await setupTwoTenants()
      const { productId, unitId } = await setupProductAndStock(t1, admin1)
      const items = JSON.stringify([{ product_id: productId, product_unit_id: unitId, quantity: 1, unit_price: 1000 }])

      await setStaffPermissions(staff1, {
        can_record_sales: false,
        can_view_history: false,
        can_view_stock: false,
        can_add_stock: false,
        can_view_analytics: true,
        can_manage_credit: false,
      })

      await client.query('BEGIN')
      try {
        await setAuthUser(client, admin1)
        await client.query(
          `SELECT * FROM public.record_sales_transaction($1, $2::jsonb, current_date, 'cash', NULL, NULL, false, NULL, $3)`,
          [t1, items, `TXN-ANA-${randomUUID()}`],
        )

        await setAuthUser(client, staff1)
        expect((await client.query(`SELECT id FROM public.sales WHERE tenant_id = $1`, [t1])).rowCount).toBe(1)
        expect((await client.query(`SELECT id FROM public.stock_records WHERE tenant_id = $1`, [t1])).rowCount).toBe(1)
        expect((await client.query(`SELECT * FROM public.get_inventory_summary($1)`, [t1])).rowCount).toBe(1)
        await expectRejects(
          client,
          `INSERT INTO public.stock_records(tenant_id, user_id, product_id, item_name, quantity, cost_price, base_quantity, base_cost)
           VALUES ($1, $2, $3, 'Maize', 5, 100, 5, 500)`,
          [t1, staff1, productId],
        )
      } finally {
        await client.query('ROLLBACK')
      }
    })

    it('enforces credit_payments SELECT policy by permission and tenant', async () => {
      const { t1, admin1, staff1, staff2 } = await setupTwoTenants()
      const { productId, unitId } = await setupProductAndStock(t1, admin1)
      const items = JSON.stringify([{ product_id: productId, product_unit_id: unitId, quantity: 1, unit_price: 1000 }])

      await client.query('BEGIN')
      try {
        await setAuthUser(client, admin1)
        await client.query(
          `INSERT INTO public.customers(tenant_id, name, allow_credit) VALUES ($1, 'Credit Viewer Customer', true)`,
          [t1],
        )
        const saleId = (await client.query(
          `SELECT id FROM public.record_sales_transaction($1, $2::jsonb, current_date, 'credit', 'Credit Viewer Customer', NULL, false, NULL, $3)`,
          [t1, items, `TXN-CP-${randomUUID()}`],
        )).rows[0].id as string
        await client.query(`SELECT * FROM public.record_credit_payment($1, 200, 'cash', 'Seed')`, [saleId])

        // Staff without can_manage_credit cannot read credit_payments
        await client.query('RESET ROLE')
        await setStaffPermissions(staff1, {
          can_record_sales: true,
          can_view_history: true,
          can_view_stock: false,
          can_add_stock: false,
          can_view_analytics: false,
          can_manage_credit: false,
        })
        await setAuthUser(client, staff1)
        expect((await client.query(`SELECT id FROM public.credit_payments WHERE sale_id = $1`, [saleId])).rowCount).toBe(0)

        // Staff with can_manage_credit can read same-tenant credit_payments
        await client.query('RESET ROLE')
        await setStaffPermissions(staff1, {
          can_record_sales: false,
          can_view_history: false,
          can_view_stock: false,
          can_add_stock: false,
          can_view_analytics: false,
          can_manage_credit: true,
        })
        await setAuthUser(client, staff1)
        expect((await client.query(`SELECT id FROM public.credit_payments WHERE sale_id = $1`, [saleId])).rowCount).toBe(1)

        // Cross-tenant staff with can_manage_credit cannot read t1 credit_payments
        await client.query('RESET ROLE')
        await setStaffPermissions(staff2, {
          can_record_sales: true,
          can_view_history: true,
          can_view_stock: true,
          can_add_stock: true,
          can_view_analytics: true,
          can_manage_credit: true,
        })
        await setAuthUser(client, staff2)
        expect((await client.query(`SELECT id FROM public.credit_payments WHERE sale_id = $1`, [saleId])).rowCount).toBe(0)
      } finally {
        await client.query('ROLLBACK')
      }
    })

    it('blocks direct stock_records UPDATE and direct sales writes for both staff and admins', async () => {
      const { t1, admin1, staff1 } = await setupTwoTenants()
      const { productId, unitId, stockId } = await setupProductAndStock(t1, admin1)
      const items = JSON.stringify([{ product_id: productId, product_unit_id: unitId, quantity: 1, unit_price: 1000 }])

      await client.query('BEGIN')
      try {
        await setAuthUser(client, admin1)
        const saleId = (await client.query(
          `SELECT id FROM public.record_sales_transaction($1, $2::jsonb, current_date, 'cash', NULL, NULL, false, NULL, $3)`,
          [t1, items, `TXN-DIRECT-${randomUUID()}`],
        )).rows[0].id as string

        // Direct stock_records UPDATE blocked for admin and staff
        expect((await client.query(`UPDATE public.stock_records SET quantity = 999 WHERE id = $1 RETURNING id`, [stockId])).rowCount).toBe(0)
        // Direct sales INSERT/UPDATE/DELETE blocked for admin
        await expectRejects(
          client,
          `INSERT INTO public.sales(tenant_id, user_id, product_id, item_name, unit_label, quantity, unit_price, payment_method)
           VALUES ($1, $2, $3, 'Maize', 'bag', 1, 1000, 'cash')`,
          [t1, admin1, productId],
        )
        expect((await client.query(`UPDATE public.sales SET unit_price = 1 WHERE id = $1 RETURNING id`, [saleId])).rowCount).toBe(0)
        expect((await client.query(`DELETE FROM public.sales WHERE id = $1 RETURNING id`, [saleId])).rowCount).toBe(0)

        // Direct stock_records UPDATE and sales INSERT/UPDATE/DELETE blocked for staff
        await setAuthUser(client, staff1)
        expect((await client.query(`UPDATE public.stock_records SET quantity = 999 WHERE id = $1 RETURNING id`, [stockId])).rowCount).toBe(0)
        await expectRejects(
          client,
          `INSERT INTO public.sales(tenant_id, user_id, product_id, item_name, unit_label, quantity, unit_price, payment_method)
           VALUES ($1, $2, $3, 'Maize', 'bag', 1, 1000, 'cash')`,
          [t1, staff1, productId],
        )
        expect((await client.query(`UPDATE public.sales SET unit_price = 1 WHERE id = $1 RETURNING id`, [saleId])).rowCount).toBe(0)
        expect((await client.query(`DELETE FROM public.sales WHERE id = $1 RETURNING id`, [saleId])).rowCount).toBe(0)
      } finally {
        await client.query('ROLLBACK')
      }
    })

    it('rejects anonymous calls to all sensitive RPCs and helper functions', async () => {
      const { t1, staff1 } = await setupTwoTenants()
      await client.query('BEGIN')
      try {
        await setAnon(client)
        await expectRejects(client, `SELECT public.admin_permissions()`)
        await expectRejects(client, `SELECT public.has_staff_permission('can_record_sales')`)
        await expectRejects(client, `SELECT public.update_staff_permissions($1, '{"can_add_stock":true}'::jsonb)`, [staff1])
        await expectRejects(client, `SELECT public.remove_staff_member($1)`, [staff1])
        await expectRejects(client, `SELECT * FROM public.record_sales_transaction($1, '[]'::jsonb)`, [t1])
        await expectRejects(client, `SELECT * FROM public.get_inventory_summary($1)`, [t1])
      } finally {
        await client.query('ROLLBACK')
      }
    })

    it('assigns canonical default permissions to new owners and invited staff', async () => {
      await client.query('RESET ROLE')
      const ownerId = await createTestUser(`owner-${randomUUID()}@test.local`, false, null)
      const inviteeId = await createTestUser(`invitee-${randomUUID()}@test.local`, false, null)

      await client.query('BEGIN')
      try {
        await setAuthUser(client, ownerId)
        const tenantId = (await client.query(
          `SELECT public.create_business('Owner Shop', 'AgriLedger', '#16A34A', '🌱') AS tid`,
        )).rows[0].tid as string
        createdTenantIds.push(tenantId)

        await client.query('RESET ROLE')
        const generatedInviteRow = (await client.query(`SELECT invite_code FROM public.tenants WHERE id = $1`, [tenantId])).rows[0]
        expect(generatedInviteRow.invite_code).toMatch(/^[0-9a-f]{8}$/)
        await client.query(`UPDATE public.tenants SET invite_code = 'testcode1' WHERE id = $1`, [tenantId])
        const ownerRow = (await client.query(`SELECT is_admin, permissions FROM public.profiles WHERE id = $1`, [ownerId])).rows[0]
        expect(ownerRow.is_admin).toBe(true)
        expect(ownerRow.permissions).toEqual({
          can_record_sales: true,
          can_view_history: true,
          can_view_stock: true,
          can_add_stock: true,
          can_view_analytics: true,
          can_manage_credit: true,
        })

        await setAuthUser(client, inviteeId)
        const joinResult = (await client.query(`SELECT public.join_business_v2('TESTCODE1') AS result`)).rows[0].result
        expect(joinResult).toEqual({
          ok: true,
          tenant_id: tenantId,
          error_code: null,
          message: null,
          retry_after_seconds: null,
        })

        await client.query('RESET ROLE')
        const staffRow = (await client.query(`SELECT is_admin, tenant_id, permissions FROM public.profiles WHERE id = $1`, [inviteeId])).rows[0]
        expect(staffRow.is_admin).toBe(false)
        expect(staffRow.tenant_id).toBe(tenantId)
        expect(staffRow.permissions).toEqual({
          can_record_sales: true,
          can_view_history: true,
          can_view_stock: false,
          can_add_stock: false,
          can_view_analytics: false,
          can_manage_credit: false,
        })
      } finally {
        await client.query('ROLLBACK')
      }
    })

    it('keeps legacy join_business(text) returning uuid and raising on invalid codes during transition', async () => {
      await client.query('RESET ROLE')
      const { t1 } = await setupTwoTenants()
      const legacyCode = `legacy${randomUUID().slice(0, 6)}`
      await client.query(`UPDATE public.tenants SET invite_code = $1 WHERE id = $2`, [legacyCode, t1])
      const legacyInviteeId = await createTestUser(`legacy-${randomUUID()}@test.local`, false, null)

      await client.query('BEGIN')
      try {
        await setAuthUser(client, legacyInviteeId)
        await expectRejects(client, `SELECT public.join_business('invalid-legacy-code')`)

        const returnedTenantId = (await client.query(`SELECT public.join_business($1) AS tid`, [legacyCode])).rows[0].tid as string
        expect(returnedTenantId).toBe(t1)

        await client.query('RESET ROLE')
        const staffRow = (await client.query(`SELECT is_admin, tenant_id, permissions FROM public.profiles WHERE id = $1`, [legacyInviteeId])).rows[0]
        expect(staffRow.is_admin).toBe(false)
        expect(staffRow.tenant_id).toBe(t1)
        expect(staffRow.permissions).toEqual({
          can_record_sales: true,
          can_view_history: true,
          can_view_stock: false,
          can_add_stock: false,
          can_view_analytics: false,
          can_manage_credit: false,
        })
      } finally {
        await client.query('ROLLBACK')
      }
    })

    it('allows only tenant admins to regenerate invite codes and invalidates old codes', async () => {
      const { t1, t2, admin1, staff1 } = await setupTwoTenants()
      await client.query('RESET ROLE')
      const noTenantUser = await createTestUser(`notenant-${randomUUID()}@test.local`, false, null)
      const newStaff = await createTestUser(`newstaff-${randomUUID()}@test.local`, false, null)

      await client.query('BEGIN')
      try {
        await client.query('RESET ROLE')
        const t2OriginalCode = `t2orig${randomUUID().slice(0, 6)}`
        await client.query(`UPDATE public.tenants SET invite_code = $1 WHERE id = $2`, [t2OriginalCode, t2])

        // Anon and non-admins must be rejected.
        await setAnon(client)
        await expectRejects(client, `SELECT public.regenerate_invite_code()`)

        await setAuthUser(client, staff1)
        await expectRejects(client, `SELECT public.regenerate_invite_code()`)

        await setAuthUser(client, noTenantUser)
        await expectRejects(client, `SELECT public.regenerate_invite_code()`)

        // Admin1 regenerates twice and gets two distinct 12-char lowercase hex codes.
        await setAuthUser(client, admin1)
        const firstCode = (await client.query(`SELECT public.regenerate_invite_code() AS code`)).rows[0].code as string
        const secondCode = (await client.query(`SELECT public.regenerate_invite_code() AS code`)).rows[0].code as string

        expect(firstCode).toMatch(/^[0-9a-f]{12}$/)
        expect(secondCode).toMatch(/^[0-9a-f]{12}$/)
        expect(secondCode).not.toBe(firstCode)

        // Tenant 2 invite code must remain untouched.
        await client.query('RESET ROLE')
        const t2Row = (await client.query(`SELECT invite_code FROM public.tenants WHERE id = $1`, [t2])).rows[0]
        expect(t2Row.invite_code).toBe(t2OriginalCode)

        // Old code fails; new code succeeds.
        await setAuthUser(client, newStaff)
        const oldJoin = (await client.query(`SELECT public.join_business_v2($1) AS result`, [firstCode])).rows[0].result
        expect(oldJoin.ok).toBe(false)
        expect(oldJoin.error_code).toBe('invalid_code')

        const newJoin = (await client.query(`SELECT public.join_business_v2($1) AS result`, [secondCode])).rows[0].result
        expect(newJoin.ok).toBe(true)
        expect(newJoin.tenant_id).toBe(t1)

        // Successful join must clear failed-attempt tracking.
        await client.query('RESET ROLE')
        const limitRow = await client.query(`SELECT * FROM public.join_business_rate_limits WHERE user_id = $1`, [newStaff])
        expect(limitRow.rowCount).toBe(0)
      } finally {
        await client.query('ROLLBACK')
      }
    })

    it('preserves untouched keys during partial permission updates and normalizes malformed payloads', async () => {
      const { admin1, staff1 } = await setupTwoTenants()

      await client.query('BEGIN')
      try {
        await client.query('RESET ROLE')
        await client.query(`UPDATE public.profiles SET permissions = '"corrupted"'::jsonb WHERE id = $1`, [staff1])

        await setAuthUser(client, admin1)
        const firstUpdate = (await client.query(
          `SELECT public.update_staff_permissions($1, '{"can_add_stock": true}'::jsonb) AS perms`,
          [staff1],
        )).rows[0].perms

        expect(firstUpdate).toEqual({
          can_record_sales: true,
          can_view_history: true,
          can_view_stock: false,
          can_add_stock: true,
          can_view_analytics: false,
          can_manage_credit: false,
        })

        const secondUpdate = (await client.query(
          `SELECT public.update_staff_permissions($1, '{"can_manage_credit": true}'::jsonb) AS perms`,
          [staff1],
        )).rows[0].perms

        expect(secondUpdate).toEqual({
          can_record_sales: true,
          can_view_history: true,
          can_view_stock: false,
          can_add_stock: true,
          can_view_analytics: false,
          can_manage_credit: true,
        })
      } finally {
        await client.query('ROLLBACK')
      }
    })

    it('persists join_business rate limits, blocks clients from reading the table, and resets after expiry', async () => {
      await client.query('RESET ROLE')
      const { t1, staff1 } = await setupTwoTenants()
      const validCode = `valid${randomUUID().slice(0, 7)}`
      await client.query(`UPDATE public.tenants SET invite_code = $1 WHERE id = $2`, [validCode, t1])

      const candidateId = await createTestUser(`ratelimit-${randomUUID()}@test.local`, false, null)

      // Clients must never read or modify join_business_rate_limits directly.
      await client.query('BEGIN')
      try {
        await setAnon(client)
        await expectRejects(client, `SELECT * FROM public.join_business_rate_limits`)
        await expectRejects(client, `SELECT public.join_business_v2('anything')`)

        await setAuthUser(client, staff1)
        await expectRejects(client, `SELECT * FROM public.join_business_rate_limits`)
        await expectRejects(client, `DELETE FROM public.join_business_rate_limits`)
        // Users already in a business cannot join another business.
        await expectRejects(client, `SELECT public.join_business_v2($1)`, [validCode])
      } finally {
        await client.query('ROLLBACK')
      }

      // Run committed calls so we prove counter persistence across transactions.
      const userClient = new Client({ connectionString: TEST_DATABASE_URL })
      await userClient.connect()
      try {
        const callJoin = async (code: string) => {
          await userClient.query('BEGIN')
          try {
            await setAuthUser(userClient, candidateId)
            const res = (await userClient.query(`SELECT public.join_business_v2($1) AS result`, [code])).rows[0].result
            await userClient.query('COMMIT')
            return res
          } catch (err) {
            await userClient.query('ROLLBACK')
            throw err
          }
        }

        for (let i = 1; i <= 4; i++) {
          const res = await callJoin(`bad-code-${i}`)
          expect(res.ok).toBe(false)
          expect(res.error_code).toBe('invalid_code')
        }

        const fifth = await callJoin('bad-code-5')
        expect(fifth.ok).toBe(false)
        expect(fifth.error_code).toBe('rate_limited')
        expect(fifth.retry_after_seconds).toBeGreaterThan(0)

        // Even a valid code must be blocked while rate-limited.
        const blockedValid = await callJoin(validCode)
        expect(blockedValid.ok).toBe(false)
        expect(blockedValid.error_code).toBe('rate_limited')

        // Simulate window expiry (16 minutes ago).
        await client.query('RESET ROLE')
        await client.query(
          `UPDATE public.join_business_rate_limits
           SET window_started_at = now() - interval '16 minutes'
           WHERE user_id = $1`,
          [candidateId],
        )

        const afterExpiry = await callJoin(validCode)
        expect(afterExpiry.ok).toBe(true)
        expect(afterExpiry.tenant_id).toBe(t1)

        const remainingRow = await client.query(`SELECT * FROM public.join_business_rate_limits WHERE user_id = $1`, [candidateId])
        expect(remainingRow.rowCount).toBe(0)
      } finally {
        await userClient.end()
        await client.query('RESET ROLE')
        await client.query(`DELETE FROM public.join_business_rate_limits WHERE user_id = $1`, [candidateId])
      }
    })

    it('serializes concurrent join_business attempts so users cannot bypass the 5-attempt limit', async () => {
      await client.query('RESET ROLE')
      const candidateId = await createTestUser(`concurrent-${randomUUID()}@test.local`, false, null)
      const totalRequests = 8

      const clients = await Promise.all(
        Array.from({ length: totalRequests }, async () => {
          const c = new Client({ connectionString: TEST_DATABASE_URL })
          await c.connect()
          return c
        }),
      )

      try {
        const results = await Promise.all(
          clients.map(async (c, idx) => {
            await c.query('BEGIN')
            try {
              await setAuthUser(c, candidateId)
              const res = (await c.query(`SELECT public.join_business_v2($1) AS result`, [`wrong-${idx}`])).rows[0].result
              await c.query('COMMIT')
              return res
            } catch (err) {
              await c.query('ROLLBACK')
              throw err
            }
          }),
        )

        const invalidCount = results.filter((r) => r.error_code === 'invalid_code').length
        const rateLimitedCount = results.filter((r) => r.error_code === 'rate_limited').length
        expect(invalidCount).toBe(4)
        expect(rateLimitedCount).toBe(totalRequests - 4)

        await client.query('RESET ROLE')
        const row = (await client.query(`SELECT failed_attempts FROM public.join_business_rate_limits WHERE user_id = $1`, [candidateId])).rows[0]
        expect(row.failed_attempts).toBe(5)
      } finally {
        await Promise.all(clients.map((c) => c.end()))
        await client.query('RESET ROLE')
        await client.query(`DELETE FROM public.join_business_rate_limits WHERE user_id = $1`, [candidateId])
      }
    })

    it('counts blank and whitespace-only invite codes as invalid attempts', async () => {
      await client.query('RESET ROLE')
      const candidateId = await createTestUser(`blankcode-${randomUUID()}@test.local`, false, null)

      const userClient = new Client({ connectionString: TEST_DATABASE_URL })
      await userClient.connect()
      try {
        const callJoin = async (code: string) => {
          await userClient.query('BEGIN')
          try {
            await setAuthUser(userClient, candidateId)
            const res = (await userClient.query(`SELECT public.join_business_v2($1) AS result`, [code])).rows[0].result
            await userClient.query('COMMIT')
            return res
          } catch (err) {
            await userClient.query('ROLLBACK')
            throw err
          }
        }

        const blankRes = await callJoin('')
        expect(blankRes.ok).toBe(false)
        expect(blankRes.error_code).toBe('invalid_code')

        const spacesRes = await callJoin('   \t  ')
        expect(spacesRes.ok).toBe(false)
        expect(spacesRes.error_code).toBe('invalid_code')

        await client.query('RESET ROLE')
        const row = (await client.query(`SELECT failed_attempts FROM public.join_business_rate_limits WHERE user_id = $1`, [candidateId])).rows[0]
        expect(row.failed_attempts).toBe(2)
      } finally {
        await userClient.end()
        await client.query('RESET ROLE')
        await client.query(`DELETE FROM public.join_business_rate_limits WHERE user_id = $1`, [candidateId])
      }
    })

    it('keeps invite codes unique and tenant-isolated under concurrent regeneration', async () => {
      await client.query('RESET ROLE')
      const { t1, t2, admin1, admin1b } = await setupTwoTenants()
      const admin2 = await createTestUser(`admin2-${randomUUID()}@test.local`, true, t2)
      const actors = [
        { userId: admin1, tenantId: t1 },
        { userId: admin1b, tenantId: t1 },
        { userId: admin2, tenantId: t2 },
        { userId: admin1, tenantId: t1 },
      ]

      const clients = await Promise.all(
        actors.map(async () => {
          const c = new Client({ connectionString: TEST_DATABASE_URL })
          await c.connect()
          return c
        }),
      )

      try {
        const codes = await Promise.all(
          clients.map(async (c, idx) => {
            await c.query('BEGIN')
            try {
              await setAuthUser(c, actors[idx].userId)
              const code = (await c.query(`SELECT public.regenerate_invite_code() AS code`)).rows[0].code as string
              await c.query('COMMIT')
              return { tenantId: actors[idx].tenantId, code }
            } catch (err) {
              await c.query('ROLLBACK')
              throw err
            }
          }),
        )

        for (const item of codes) {
          expect(item.code).toMatch(/^[0-9a-f]{12}$/)
        }
        expect(new Set(codes.map((c) => c.code)).size).toBe(codes.length)

        await client.query('RESET ROLE')
        const t1DbCode = (await client.query(`SELECT invite_code FROM public.tenants WHERE id = $1`, [t1])).rows[0].invite_code as string
        const t2DbCode = (await client.query(`SELECT invite_code FROM public.tenants WHERE id = $1`, [t2])).rows[0].invite_code as string

        const t1Generated = codes.filter((c) => c.tenantId === t1).map((c) => c.code)
        const t2Generated = codes.filter((c) => c.tenantId === t2).map((c) => c.code)

        expect(t1Generated).toContain(t1DbCode)
        expect(t2Generated).toContain(t2DbCode)
        expect(t1DbCode).not.toBe(t2DbCode)
      } finally {
        await Promise.all(clients.map((c) => c.end()))
      }
    })

    it('blocks direct anon and authenticated updates to tenants.invite_code while allowing regenerate_invite_code and name updates', async () => {
      const { t1, t2, admin1 } = await setupTwoTenants()
      await client.query('RESET ROLE')
      const t1InitialCode = `t1init${randomUUID().slice(0, 6)}`
      const t2InitialCode = `t2init${randomUUID().slice(0, 6)}`
      await client.query(`UPDATE public.tenants SET invite_code = $1 WHERE id = $2`, [t1InitialCode, t1])
      await client.query(`UPDATE public.tenants SET invite_code = $1 WHERE id = $2`, [t2InitialCode, t2])

      await client.query('BEGIN')
      try {
        // Direct anon update is silently filtered by RLS (0 rows affected).
        await setAnon(client)
        const anonResult = await client.query(
          `UPDATE public.tenants SET invite_code = 'anonhack1234' WHERE id = $1`,
          [t1],
        )
        expect(anonResult.rowCount).toBe(0)

        await client.query('RESET ROLE')
        const afterAnon = (await client.query(`SELECT invite_code FROM public.tenants WHERE id = $1`, [t1])).rows[0]
        expect(afterAnon.invite_code).toBe(t1InitialCode)

        // Direct authenticated admin invite_code update (non-null and null) must be rejected by the trigger.
        await setAuthUser(client, admin1)
        await expectRejects(client, `UPDATE public.tenants SET invite_code = 'adminhack123' WHERE id = $1`, [t1])
        await expectRejects(client, `UPDATE public.tenants SET invite_code = NULL WHERE id = $1`, [t1])

        await client.query('RESET ROLE')
        const afterAdminAttempt = (await client.query(`SELECT invite_code FROM public.tenants WHERE id = $1`, [t1])).rows[0]
        expect(afterAdminAttempt.invite_code).toBe(t1InitialCode)

        // Updating another column (name) must still succeed.
        await setAuthUser(client, admin1)
        await client.query(`UPDATE public.tenants SET name = 'Renamed Tenant' WHERE id = $1`, [t1])

        // SECURITY DEFINER regenerate_invite_code() must still succeed.
        const rotatedCode = (await client.query(`SELECT public.regenerate_invite_code() AS code`)).rows[0].code as string
        expect(rotatedCode).toMatch(/^[0-9a-f]{12}$/)
        expect(rotatedCode).not.toBe(t1InitialCode)

        // Verify tenant 1 updated properly and tenant 2 remained unchanged.
        await client.query('RESET ROLE')
        const t1Row = (await client.query(`SELECT name, invite_code FROM public.tenants WHERE id = $1`, [t1])).rows[0]
        const t2Row = (await client.query(`SELECT invite_code FROM public.tenants WHERE id = $1`, [t2])).rows[0]
        expect(t1Row.name).toBe('Renamed Tenant')
        expect(t1Row.invite_code).toBe(rotatedCode)
        expect(t2Row.invite_code).toBe(t2InitialCode)
      } finally {
        await client.query('ROLLBACK')
      }
    })
  })
}
