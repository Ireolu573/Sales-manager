import { describe, it, expect, vi } from 'vitest'

// Mock supabase client as other tests do
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    auth: {
      getUser: vi.fn(async () => ({ data: { user: { id: 'mock-user-1' } }, error: null })),
    },
    from: vi.fn(() => ({
      select: vi.fn(() => ({
        eq: vi.fn(() => ({
          maybeSingle: vi.fn(async () => ({ data: { tenant_id: 'tenant-1' }, error: null })),
        })),
      })),
    })),
    rpc: vi.fn(async () => ({ data: [], error: null })),
  },
}))

const { SalesService } = await import('@/services/sales.service')
const { supabase } = await import('@/integrations/supabase/client')

describe('SalesService RPC integration (unit-level, mocked)', () => {
  it('forwards recordTransaction payload to RPC and returns RPC data', async () => {
    const rpcSpy = vi.spyOn(supabase, 'rpc').mockResolvedValueOnce({ data: [{ id: 'sale-1', transaction_id: 'TXN-abc', total_amount: '1000' }], error: null } as any)

    const payload = {
      items: [
        { product_id: 'prod-1', product_unit_id: 'unit-1', quantity: 2, unit_price: 500 },
      ],
      sale_date: '2026-09-01',
      payment_method: 'cash',
      customer_name: 'Alice',
    }

    const result = await SalesService.recordTransaction(payload as any, 'tenant-1')

    expect(rpcSpy).toHaveBeenCalled()
    const calledWith = rpcSpy.mock.calls[0]?.[1] as { p_tenant_id: string; p_items: unknown } | undefined
    expect(calledWith?.p_tenant_id).toBe('tenant-1')
    expect(calledWith?.p_items).toEqual(payload.items)
    expect(Array.isArray(result)).toBe(true)
    expect(result[0].id).toBe('sale-1')
  })

  it('propagates RPC errors as thrown exceptions', async () => {
    const rpcSpy = vi.spyOn(supabase, 'rpc').mockResolvedValueOnce({ data: null, error: { message: 'rpc failure' } } as any)

    const payload = {
      items: [ { product_id: 'prod-1', product_unit_id: 'unit-1', quantity: 1, unit_price: 100 } ],
      sale_date: '2026-09-01',
      payment_method: 'cash',
    }

    await expect(SalesService.recordTransaction(payload as any, 'tenant-1')).rejects.toThrow(/rpc failure/)
    expect(rpcSpy).toHaveBeenCalled()
  })
})
