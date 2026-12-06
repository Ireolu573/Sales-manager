// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { enqueueSale, flushQueue, getQueue, getQueueLength, isLegacyEntry } from '@/lib/offlineQueue'
import { SalesService } from '@/services/sales.service'

vi.mock('@/services/sales.service', () => ({
  SalesService: {
    recordTransaction: vi.fn(),
  },
}))

const QUEUE_KEY = 'offline_sale_queue'

function makeTransactionPayload(transactionId = 'tx-1') {
  return {
    __transaction: {
      items: [
        {
          product_id: 'prod-1',
          product_unit_id: 'unit-1',
          quantity: 2,
          unit_price: 500,
        },
      ],
      sale_date: '2026-12-06',
      payment_method: 'cash',
      transaction_id: transactionId,
    },
  }
}

describe('offlineQueue user and tenant isolation', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.clearAllMocks()
  })

  it('requires authenticated userId and tenantId when enqueuing', () => {
    expect(() => enqueueSale(makeTransactionPayload(), '', 'user-a')).toThrow()
    expect(() => enqueueSale(makeTransactionPayload(), 'tenant-1', '')).toThrow()
  })

  it('stores ownership metadata and transactionId on enqueue', () => {
    enqueueSale(makeTransactionPayload('tx-100'), 'tenant-1', 'user-a')
    const queue = getQueue()
    expect(queue).toHaveLength(1)
    expect(queue[0].userId).toBe('user-a')
    expect(queue[0].tenantId).toBe('tenant-1')
    expect(queue[0].transactionId).toBe('tx-100')
    expect(queue[0].id).toBeTruthy()
    expect(queue[0].queuedAt).toBeTruthy()
  })

  it('prevents User B in the same tenant from syncing User A sale and preserves it for User A', async () => {
    const recordMock = vi.mocked(SalesService.recordTransaction)
    recordMock.mockResolvedValue([] as never)

    // 1. User A queues a sale
    enqueueSale(makeTransactionPayload('tx-user-a'), 'tenant-1', 'user-a')
    expect(getQueueLength('user-a', 'tenant-1')).toBe(1)

    // 2. User A logs out, User B logs in on the same device and tenant
    expect(getQueueLength('user-b', 'tenant-1')).toBe(0)
    const syncedByB = await flushQueue('user-b', 'tenant-1')

    // 3 & 4. User B cannot synchronize User A's transaction
    expect(syncedByB).toBe(0)
    expect(recordMock).not.toHaveBeenCalled()

    // 5. User A's transaction remains preserved
    expect(getQueue()).toHaveLength(1)
    expect(getQueue()[0].userId).toBe('user-a')

    // 6. User A logs back in and synchronizes
    const syncedByA = await flushQueue('user-a', 'tenant-1')
    expect(syncedByA).toBe(1)
    expect(recordMock).toHaveBeenCalledTimes(1)
    expect(getQueue()).toHaveLength(0)
  })

  it('does not synchronize transactions from another tenant', async () => {
    const recordMock = vi.mocked(SalesService.recordTransaction)
    recordMock.mockResolvedValue([] as never)

    enqueueSale(makeTransactionPayload('tx-t1'), 'tenant-1', 'user-a')
    const synced = await flushQueue('user-a', 'tenant-2')

    expect(synced).toBe(0)
    expect(recordMock).not.toHaveBeenCalled()
    expect(getQueue()).toHaveLength(1)
  })

  it('preserves legacy entries without ownership metadata and never auto-submits them', async () => {
    const recordMock = vi.mocked(SalesService.recordTransaction)
    recordMock.mockResolvedValue([] as never)

    const legacyItem = {
      id: 'legacy-1',
      saleData: makeTransactionPayload('tx-legacy'),
      queuedAt: '2026-01-01T00:00:00.000Z',
    }
    localStorage.setItem(QUEUE_KEY, JSON.stringify([legacyItem]))

    const synced = await flushQueue('user-a', 'tenant-1')
    expect(synced).toBe(0)
    expect(recordMock).not.toHaveBeenCalled()

    const queue = getQueue()
    expect(queue).toHaveLength(1)
    expect(isLegacyEntry(queue[0])).toBe(true)
    expect(queue[0].legacyUnverified).toBe(true)
    expect(queue[0].saleData).toEqual(legacyItem.saleData)
    expect(queue[0].userId).toBeUndefined()
  })

  it('prevents concurrent flushQueue calls from processing the same item twice', async () => {
    const recordMock = vi.mocked(SalesService.recordTransaction)
    let resolveTx!: (value: never) => void
    recordMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveTx = resolve as (value: never) => void
        })
    )

    enqueueSale(makeTransactionPayload('tx-concurrent'), 'tenant-1', 'user-a')

    const p1 = flushQueue('user-a', 'tenant-1')
    const p2 = flushQueue('user-a', 'tenant-1')

    resolveTx([] as never)
    const [res1, res2] = await Promise.all([p1, p2])

    expect(res1 + res2).toBe(1)
    expect(recordMock).toHaveBeenCalledTimes(1)
    expect(getQueue()).toHaveLength(0)
  })

  it('keeps failed transactions in the queue, removes only confirmed ones, and releases the lock', async () => {
    const recordMock = vi.mocked(SalesService.recordTransaction)
    recordMock
      .mockRejectedValueOnce(new Error('Network error'))
      .mockResolvedValueOnce([] as never)

    enqueueSale(makeTransactionPayload('tx-fail'), 'tenant-1', 'user-a')
    enqueueSale(makeTransactionPayload('tx-ok'), 'tenant-1', 'user-a')

    const syncedFirst = await flushQueue('user-a', 'tenant-1')
    expect(syncedFirst).toBe(1)

    const remaining = getQueue()
    expect(remaining).toHaveLength(1)
    expect(remaining[0].transactionId).toBe('tx-fail')

    // Lock must be released after error so a subsequent flushQueue can run
    recordMock.mockResolvedValueOnce([] as never)
    const syncedSecond = await flushQueue('user-a', 'tenant-1')
    expect(syncedSecond).toBe(1)
    expect(getQueue()).toHaveLength(0)
  })
})
