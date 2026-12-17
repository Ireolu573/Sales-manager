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
      } finally {
        await client.end()
      }
    })

    async function setAuthUser(db: InstanceType<typeof Client>, userId: string) {
      await db.query('SET LOCAL ROLE authenticated')
      await db.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [userId])
      await db.query(`SELECT set_config('request.jwt.claim.role', 'authenticated', true)`)
    }

    async function setupTwoTenants() {
      await client.query('RESET ROLE')
      const t1 = (await client.query('INSERT INTO public.tenants(name) VALUES($1) RETURNING id', [`perm-t1-${randomUUID()}`])).rows[0].id as string
      const t2 = (await client.query('INSERT INTO public.tenants(name) VALUES($1) RETURNING id', [`perm-t2-${randomUUID()}`])).rows[0].id as string
      createdTenantIds.push(t1, t2)

      const admin1 = (await client.query(
        'INSERT INTO public.profiles(id, email, is_admin, tenant_id) VALUES (gen_random_uuid(), $1, true, $2) RETURNING id',
        [`admin1-${randomUUID()}@test.local`, t1],
      )).rows[0].id as string
      const admin1b = (await client.query(
        'INSERT INTO public.profiles(id, email, is_admin, tenant_id) VALUES (gen_random_uuid(), $1, true, $2) RETURNING id',
        [`admin1b-${randomUUID()}@test.local`, t1],
      )).rows[0].id as string
      const staff1 = (await client.query(
        'INSERT INTO public.profiles(id, email, is_admin, tenant_id) VALUES (gen_random_uuid(), $1, false, $2) RETURNING id',
        [`staff1-${randomUUID()}@test.local`, t1],
      )).rows[0].id as string
      const staff2 = (await client.query(
        'INSERT INTO public.profiles(id, email, is_admin, tenant_id) VALUES (gen_random_uuid(), $1, false, $2) RETURNING id',
        [`staff2-${randomUUID()}@test.local`, t2],
      )).rows[0].id as string
      createdUserIds.push(admin1, admin1b, staff1, staff2)

      return { t1, t2, admin1, admin1b, staff1, staff2 }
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
        await expect(
          client.query(`SELECT public.update_staff_permissions($1, $2::jsonb)`, [staff1, JSON.stringify({ can_add_stock: 'yes' })]),
        ).rejects.toThrow()
      } finally {
        await client.query('ROLLBACK')
      }
    })

    it('preserves omitted keys and repairs malformed existing permissions', async () => {
      const { admin1, staff1 } = await setupTwoTenants()
      await client.query('RESET ROLE')
      await client.query(`UPDATE public.profiles SET permissions = '{"can_record_sales": "bad"}'::jsonb WHERE id = $1`, [staff1])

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

    async function expectRejects(db: InstanceType<typeof Client>, sql: string, params: unknown[]) {
      await db.query('SAVEPOINT sp')
      await expect(db.query(sql, params)).rejects.toThrow()
      await db.query('ROLLBACK TO SAVEPOINT sp')
    }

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
  })
}
