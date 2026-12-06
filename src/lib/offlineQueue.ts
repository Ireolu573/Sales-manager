/**
 * offlineQueue.ts
 * Offline sale queue: saves sales to localStorage when offline,
 * flushes them to Supabase when the connection is restored.
 */

import { insertSale } from '@/lib/tenant-queries'
import { SalesService, type RecordSaleTransactionDTO } from '@/services/sales.service'
import { generateUUID } from '@/lib/utils'

export interface QueuedSale {
  id: string
  transactionId?: string
  saleData: Record<string, unknown>
  tenantId: string
  userId: string
  queuedAt: string
  legacyUnverified?: boolean
}

const QUEUE_KEY = 'offline_sale_queue'
let isFlushing = false

export function isLegacyEntry(item: Partial<QueuedSale>): boolean {
  return (
    item.legacyUnverified === true ||
    typeof item.userId !== 'string' ||
    item.userId.trim() === '' ||
    typeof item.tenantId !== 'string' ||
    item.tenantId.trim() === ''
  )
}

export function getQueue(): QueuedSale[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]')
    if (!Array.isArray(parsed)) return []
    return parsed.map((item) =>
      isLegacyEntry(item) ? { ...item, legacyUnverified: true } : item
    )
  } catch {
    return []
  }
}

function saveQueue(queue: QueuedSale[]): void {
  localStorage.setItem(QUEUE_KEY, JSON.stringify(queue))
}

export function enqueueSale(
  saleData: Record<string, unknown>,
  tenantId: string,
  userId: string
): void {
  if (!tenantId || !userId) {
    throw new Error('Authenticated user and tenant are required to queue an offline sale.')
  }
  const tx = saleData.__transaction as RecordSaleTransactionDTO | undefined
  const transactionId = tx?.transaction_id || generateUUID()
  const queue = getQueue()
  queue.push({
    id: generateUUID(),
    transactionId,
    saleData,
    tenantId,
    userId,
    queuedAt: new Date().toISOString(),
  })
  saveQueue(queue)
}

export function getQueueLength(
  currentUserId?: string | null,
  currentTenantId?: string | null
): number {
  const queue = getQueue()
  if (currentUserId && currentTenantId) {
    return queue.filter(
      (item) =>
        !isLegacyEntry(item) &&
        item.userId === currentUserId &&
        item.tenantId === currentTenantId
    ).length
  }
  return queue.length
}

/**
 * Flush queued sales belonging to the current user and tenant to Supabase.
 * Preserves entries from other users, other tenants, and legacy unverified entries.
 * Returns the number of successfully synced sales.
 */
export async function flushQueue(
  currentUserId: string | null | undefined,
  currentTenantId: string | null | undefined,
  onProgress?: (synced: number, total: number) => void
): Promise<number> {
  if (!currentUserId || !currentTenantId) return 0
  if (isFlushing) return 0

  isFlushing = true
  try {
    const queue = getQueue()
    if (queue.length === 0) return 0

    const totalEligible = queue.filter(
      (item) =>
        !isLegacyEntry(item) &&
        item.userId === currentUserId &&
        item.tenantId === currentTenantId
    ).length

    let synced = 0
    const remaining: QueuedSale[] = []

    for (const item of queue) {
      if (isLegacyEntry(item)) {
        remaining.push({ ...item, legacyUnverified: true })
        continue
      }

      if (item.userId !== currentUserId || item.tenantId !== currentTenantId) {
        remaining.push(item)
        continue
      }

      try {
        if ('__transaction' in item.saleData) {
          await SalesService.recordTransaction(
            item.saleData.__transaction as RecordSaleTransactionDTO,
            item.tenantId
          )
        } else {
          throw new Error('Direct sales table writes are disabled. Use the secure record_sales_transaction RPC instead.')
        }
        synced++
        onProgress?.(synced, totalEligible)
      } catch {
        remaining.push(item)
      }
    }

    saveQueue(remaining)
    return synced
  } finally {
    isFlushing = false
  }
}
