import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fetchAllCreditPaymentsKeyset, fetchAllSalesKeyset, getLocalDateString } from '@/lib/sales-pagination'

type MockRow = {
  id: string
  tenant_id: string
  user_id: string
  sale_date: string
  created_at: string
  total_amount: number
  payment_method: string
}

const { mockFrom } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
}))

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: mockFrom,
  },
}))

function makeSales(count: number, overrides: Partial<MockRow> = {}): MockRow[] {
  const baseTime = Date.UTC(2026, 7, 1, 0, 0, 0)
  return Array.from({ length: count }, (_, i) => {
    const idx = count - i
    const createdAt = new Date(baseTime + idx * 1000).toISOString()
    const day = String(((idx - 1) % 28) + 1).padStart(2, '0')
    return {
      id: `sale-${String(idx).padStart(4, '0')}`,
      tenant_id: 'tenant-1',
      user_id: 'user-1',
      sale_date: `2026-08-${day}`,
      created_at: createdAt,
      total_amount: 100,
      payment_method: 'cash',
      ...overrides,
    }
  })
}

function createQueryBuilder(dataset: MockRow[], failOnCall?: number) {
  let callCount = 0

  return () => {
    callCount += 1
    const currentCall = callCount
    const filters: {
      tenant_id?: string
      user_id?: string
      payment_method?: string
      saleDateFrom?: string
      saleDateTo?: string
      orClause?: string
      limitVal?: number
    } = {}

    const builder: any = {
      select: () => builder,
      eq: (col: string, val: string) => {
        if (col === 'tenant_id') filters.tenant_id = val
        if (col === 'user_id') filters.user_id = val
        if (col === 'payment_method') filters.payment_method = val
        return builder
      },
      gte: (col: string, val: string) => {
        if (col === 'sale_date') filters.saleDateFrom = val
        return builder
      },
      lte: (col: string, val: string) => {
        if (col === 'sale_date') filters.saleDateTo = val
        return builder
      },
      order: () => builder,
      or: (clause: string) => {
        filters.orClause = clause
        return builder
      },
      limit: async (val: number) => {
        filters.limitVal = val
        if (failOnCall && currentCall === failOnCall) {
          return { data: null, error: { message: 'Network timeout on page 2' } }
        }

        let result = dataset.filter(r => {
          if (filters.tenant_id && r.tenant_id !== filters.tenant_id) return false
          if (filters.user_id && r.user_id !== filters.user_id) return false
          if (filters.payment_method && r.payment_method !== filters.payment_method) return false
          if (filters.saleDateFrom && r.sale_date < filters.saleDateFrom) return false
          if (filters.saleDateTo && r.sale_date > filters.saleDateTo) return false
          return true
        })

        if (filters.orClause) {
          const match = filters.orClause.match(/created_at\.lt\.([^,]+),and\(created_at\.eq\.[^,]+,id\.lt\.([^)]+)\)/)
          if (match) {
            const [, cursorCreatedAt, cursorId] = match
            result = result.filter(
              r => r.created_at < cursorCreatedAt || (r.created_at === cursorCreatedAt && r.id < cursorId),
            )
          }
        }

        return { data: result.slice(0, val), error: null }
      },
    }

    return builder
  }
}

describe('fetchAllSalesKeyset', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('fetches more than 300 and more than 1,000 sales across multiple pages with accurate totals', async () => {
    const dataset = makeSales(1250)
    mockFrom.mockImplementation(createQueryBuilder(dataset))

    const rows = await fetchAllSalesKeyset<MockRow>({
      tenantId: 'tenant-1',
      pageSize: 500,
    })

    expect(rows).toHaveLength(1250)
    const total = rows.reduce((sum, r) => sum + r.total_amount, 0)
    expect(total).toBe(125000)
    expect(mockFrom).toHaveBeenCalledTimes(3)
  })

  it('handles empty datasets cleanly', async () => {
    mockFrom.mockImplementation(createQueryBuilder([]))

    const rows = await fetchAllSalesKeyset<MockRow>({
      tenantId: 'tenant-1',
      pageSize: 500,
    })

    expect(rows).toEqual([])
    expect(mockFrom).toHaveBeenCalledTimes(1)
  })

  it('enforces tenant and user isolation', async () => {
    const dataset = [
      ...makeSales(3, { tenant_id: 'tenant-1', user_id: 'user-1' }),
      ...makeSales(2, { tenant_id: 'tenant-1', user_id: 'user-2', id: 'other-user-1' }),
      ...makeSales(4, { tenant_id: 'tenant-2', user_id: 'user-1', id: 'other-tenant-1' }),
    ]
    mockFrom.mockImplementation(createQueryBuilder(dataset))

    const rows = await fetchAllSalesKeyset<MockRow>({
      tenantId: 'tenant-1',
      userId: 'user-1',
    })

    expect(rows).toHaveLength(3)
    expect(rows.every(r => r.tenant_id === 'tenant-1' && r.user_id === 'user-1')).toBe(true)
  })

  it('applies server-side date-range filtering before pagination', async () => {
    const dataset = makeSales(30)
    mockFrom.mockImplementation(createQueryBuilder(dataset))

    const rows = await fetchAllSalesKeyset<MockRow>({
      tenantId: 'tenant-1',
      saleDateFrom: '2026-08-10',
      saleDateTo: '2026-08-15',
      pageSize: 3,
    })

    expect(rows.length).toBeGreaterThan(0)
    expect(rows.every(r => r.sale_date >= '2026-08-10' && r.sale_date <= '2026-08-15')).toBe(true)
  })

  it('deduplicates overlapping rows across page boundaries', async () => {
    const page1 = makeSales(3)
    const duplicateRow = page1[2]
    const page2 = [duplicateRow, { ...makeSales(1)[0], id: 'extra-0' }]

    let callNum = 0
    mockFrom.mockImplementation(() => {
      callNum += 1
      const builder: any = {
        select: () => builder,
        eq: () => builder,
        order: () => builder,
        or: () => builder,
        limit: async () => ({
          data: callNum === 1 ? page1 : callNum === 2 ? page2 : [],
          error: null,
        }),
      }
      return builder
    })

    const rows = await fetchAllSalesKeyset<MockRow>({
      tenantId: 'tenant-1',
      pageSize: 3,
    })

    const ids = rows.map(r => r.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(rows).toHaveLength(4)
  })

  it('throws immediately when a page request fails', async () => {
    const dataset = makeSales(600)
    mockFrom.mockImplementation(createQueryBuilder(dataset, 2))

    await expect(
      fetchAllSalesKeyset<MockRow>({
        tenantId: 'tenant-1',
        pageSize: 500,
      }),
    ).rejects.toThrow('Network timeout on page 2')
  })
})

describe('fetchAllCreditPaymentsKeyset', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('paginates more than 1,000 credit payments and computes accurate outstanding balances', async () => {
    const baseTime = Date.UTC(2026, 7, 1, 0, 0, 0)
    const payments = Array.from({ length: 1100 }, (_, i) => {
      const idx = 1100 - i
      return {
        id: `pay-${String(idx).padStart(4, '0')}`,
        tenant_id: 'tenant-1',
        sale_id: `sale-${(idx % 10) + 1}`,
        amount: 50,
        received_at: new Date(baseTime + idx * 1000).toISOString(),
      }
    })

    mockFrom.mockImplementation(() => {
      let orClause = ''
      const builder: any = {
        select: () => builder,
        eq: () => builder,
        order: () => builder,
        or: (clause: string) => {
          orClause = clause
          return builder
        },
        limit: async (val: number) => {
          let result = payments
          if (orClause) {
            const match = orClause.match(/received_at\.lt\.([^,]+),and\(received_at\.eq\.[^,]+,id\.lt\.([^)]+)\)/)
            if (match) {
              const [, cursorReceivedAt, cursorId] = match
              result = result.filter(
                r => r.received_at < cursorReceivedAt || (r.received_at === cursorReceivedAt && r.id < cursorId),
              )
            }
          }
          return { data: result.slice(0, val), error: null }
        },
      }
      return builder
    })

    const rows = await fetchAllCreditPaymentsKeyset<{ id: string; sale_id: string; amount: number; received_at: string }>({
      tenantId: 'tenant-1',
      pageSize: 500,
    })

    expect(rows).toHaveLength(1100)
    const totalPaid = rows.reduce((sum, r) => sum + Number(r.amount), 0)
    expect(totalPaid).toBe(55000)
  })

  it('throws immediately when a credit payments page fails', async () => {
    mockFrom.mockImplementation(() => {
      const builder: any = {
        select: () => builder,
        eq: () => builder,
        order: () => builder,
        or: () => builder,
        limit: async () => ({
          data: null,
          error: { message: 'Credit payments query failed' },
        }),
      }
      return builder
    })

    await expect(
      fetchAllCreditPaymentsKeyset({ tenantId: 'tenant-1' }),
    ).rejects.toThrow('Credit payments query failed')
  })
})

describe('getLocalDateString', () => {
  it('formats the device local calendar date as YYYY-MM-DD', () => {
    const localDate = new Date(2026, 7, 5, 0, 30, 0)
    expect(getLocalDateString(localDate)).toBe('2026-08-05')
  })

  it('pads single-digit months and days', () => {
    const localDate = new Date(2026, 0, 9, 23, 59, 59)
    expect(getLocalDateString(localDate)).toBe('2026-01-09')
  })

  it('uses local calendar components rather than UTC date', () => {
    const fakeDate = {
      getFullYear: () => 2026,
      getMonth: () => 11,
      getDate: () => 6,
      toISOString: () => '2026-12-05T23:30:00.000Z',
    } as unknown as Date
    expect(getLocalDateString(fakeDate)).toBe('2026-12-06')
  })
})
