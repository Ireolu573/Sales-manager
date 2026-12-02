import { describe, it, expect, beforeAll, afterAll } from 'vitest'

let DATABASE_URL = process.env.DATABASE_URL || process.env.TEST_DATABASE_URL || ''

// Skip DB tests when no DATABASE_URL is provided
if (!DATABASE_URL) {
  describe.skip('Database-level accounting SQL simulations (skipped, DATABASE_URL not set)', () => {
    it('skipped', () => {})
  })
} else {
  // Lazy import of pg to avoid requiring it when tests are skipped
  const { Client } = await import('pg')

  describe('Database-level accounting SQL simulations', () => {
    let client: any
    beforeAll(async () => {
      client = new Client({ connectionString: DATABASE_URL })
      await client.connect()
    })

    it('reproduces perpetual weighted-average COGS formula (basic case)', async () => {
      // Simulate available totals and a requested base quantity
      // available_base = 100, available_cost = 50000 (unit cost = 500), requested_base = 20 -> expected cogs = 20 * 500 = 10000.00
      const sql = `
        SELECT ROUND((v.requested_base * (v.available_cost / NULLIF(v.available_base,0)))::numeric, 2) AS cogs
        FROM (VALUES (100::numeric, 50000::numeric, 20::numeric)) AS v(available_base, available_cost, requested_base);
      `
      const res = await client.query(sql)
      expect(res.rows[0].cogs).toBe('10000.00')
    })

    it('handles zero available_base by returning NULL/0 safely', async () => {
      // When available_base = 0, SQL expression with NULLIF yields NULL; application code guards to set unit_cost to 0 — emulate that logic here
      const sql = `
        SELECT CASE WHEN v.available_base > 0 THEN ROUND((v.requested_base * (v.available_cost / v.available_base))::numeric, 2) ELSE 0 END AS cogs
        FROM (VALUES (0::numeric, 0::numeric, 5::numeric)) AS v(available_base, available_cost, requested_base);
      `
      const res = await client.query(sql)
      // numeric returned as string or number depending on driver; compare loosely
      expect(String(res.rows[0].cogs)).toBe('0')
    })

    afterAll(async () => {
      if (client) await client.end()
    })
  })
}
