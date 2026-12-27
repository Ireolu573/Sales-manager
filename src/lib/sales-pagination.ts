import { supabase } from '@/integrations/supabase/client'
import type { Sale } from '@/lib/types'

/**
 * Returns YYYY-MM-DD in the device's local calendar date and timezone.
 */
export function getLocalDateString(date: Date = new Date()): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export interface SalesKeysetOptions {
  tenantId: string
  userId?: string
  select?: string
  paymentMethod?: string
  saleDateFrom?: string
  saleDateTo?: string
  createdAtFrom?: string
  createdAtTo?: string
  pageSize?: number
}

const DEFAULT_PAGE_SIZE = 1000

/**
 * Fetches all matching sales using keyset pagination ordered by
 * (created_at DESC, id DESC) so concurrent inserts or deletes do not
 * shift page boundaries. Throws immediately if any page fails.
 */
export async function fetchAllSalesKeyset<T = Sale>(
  options: SalesKeysetOptions,
): Promise<T[]> {
  const {
    tenantId,
    userId,
    select = '*',
    paymentMethod,
    saleDateFrom,
    saleDateTo,
    createdAtFrom,
    createdAtTo,
    pageSize = DEFAULT_PAGE_SIZE,
  } = options

  const rows: T[] = []
  const seenIds = new Set<string>()
  let cursor: { created_at: string; id: string } | null = null

  while (true) {
    let query = supabase
      .from('sales')
      .select(select)
      .eq('tenant_id', tenantId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })

    if (userId) {
      query = query.eq('user_id', userId)
    }
    if (paymentMethod) {
      query = query.eq('payment_method', paymentMethod)
    }
    if (saleDateFrom) {
      query = query.gte('sale_date', saleDateFrom)
    }
    if (saleDateTo) {
      query = query.lte('sale_date', saleDateTo)
    }
    if (createdAtFrom) {
      query = query.gte('created_at', createdAtFrom)
    }
    if (createdAtTo) {
      query = query.lte('created_at', createdAtTo)
    }
    if (cursor) {
      query = query.or(
        `created_at.lt.${cursor.created_at},and(created_at.eq.${cursor.created_at},id.lt.${cursor.id})`,
      )
    }

    const { data, error } = await query.limit(pageSize)
    if (error) {
      throw new Error(error.message || 'Failed to load sales records')
    }

    const page = (data || []) as unknown as Array<T & { id?: string; created_at?: string }>
    for (const row of page) {
      if (row.id) {
        if (seenIds.has(row.id)) continue
        seenIds.add(row.id)
      }
      rows.push(row)
    }

    if (page.length < pageSize) {
      break
    }

    const last = page[page.length - 1]
    if (!last?.created_at || !last?.id) {
      break
    }
    cursor = { created_at: last.created_at, id: last.id }
  }

  return rows
}

export interface CreditPaymentsKeysetOptions {
  tenantId: string
  select?: string
  pageSize?: number
}

/**
 * Fetches all matching credit_payments for a tenant using keyset pagination
 * ordered by (received_at DESC, id DESC). Throws immediately on any page error.
 */
export async function fetchAllCreditPaymentsKeyset<T = Record<string, unknown>>(
  options: CreditPaymentsKeysetOptions,
): Promise<T[]> {
  const {
    tenantId,
    select = 'id, sale_id, amount, received_at, payment_method, note',
    pageSize = DEFAULT_PAGE_SIZE,
  } = options

  const rows: T[] = []
  const seenIds = new Set<string>()
  let cursor: { received_at: string; id: string } | null = null

  while (true) {
    let query = (supabase as any)
      .from('credit_payments')
      .select(select)
      .eq('tenant_id', tenantId)
      .order('received_at', { ascending: false })
      .order('id', { ascending: false })

    if (cursor) {
      query = query.or(
        `received_at.lt.${cursor.received_at},and(received_at.eq.${cursor.received_at},id.lt.${cursor.id})`,
      )
    }

    const { data, error } = await query.limit(pageSize)
    if (error) {
      throw new Error(error.message || 'Failed to load credit payments')
    }

    const page = (data || []) as unknown as Array<T & { id?: string; received_at?: string }>
    for (const row of page) {
      if (row.id) {
        if (seenIds.has(row.id)) continue
        seenIds.add(row.id)
      }
      rows.push(row)
    }

    if (page.length < pageSize) {
      break
    }

    const last = page[page.length - 1]
    if (!last?.received_at || !last?.id) {
      break
    }
    cursor = { received_at: last.received_at, id: last.id }
  }

  return rows
}
