export type Tab = 'dashboard' | 'record' | 'history' | 'stock' | 'credit' | 'analytics' | 'leaderboard' | 'settings'
export type PaymentMethod = 'cash' | 'transfer' | 'credit' | 'pos'

export type Permissions = {
  can_record_sales: boolean
  can_view_history: boolean
  can_view_stock: boolean
  can_add_stock: boolean
  can_view_analytics: boolean
  can_manage_credit: boolean
}

export interface CompanySettings {
  admin_id: string
  company_name: string
  app_name: string
  brand_color: string
  logo_emoji: string
  onboarding_step?: number
  onboarding_complete?: boolean
  business_category?: string | null
}

export interface ProductUnit {
  id: string
  unit_label: string
  unit_price: number | null
  /** Number of the product's smallest stock units represented by this sale/purchase unit. */
  base_unit_quantity: number
}

export interface Product {
  id: string
  name: string
  product_units: ProductUnit[]
  is_active?: boolean | null
}

export interface Sale {
  id: string
  product_id?: string | null
  item_name: string
  unit_label: string
  quantity: number
  unit_price: number
  total_amount: number
  base_quantity?: number | null
  cogs_amount?: number | null
  inventory_override?: boolean | null
  override_reason?: string | null
  sale_date: string
  payment_method: string
  customer_name: string | null
  paid_at: string | null
  paid_via?: string | null
  notes: string | null
  user_id?: string
  tenant_id?: string
  created_at?: string
}

export interface StockRecord {
  id: string
  product_id?: string | null
  item_name: string
  unit_label?: string | null
  quantity: number
  cost_price: number
  total_cost: number
  base_quantity?: number | null
  base_cost?: number | null
  stock_date: string
  user_id?: string
  tenant_id?: string
  notes?: string
}

export const DEFAULT_PERMS: Permissions = {
  can_record_sales: true,
  can_view_history: true,
  can_view_stock: false,
  can_add_stock: false,
  can_view_analytics: false,
  can_manage_credit: false,
}

export const ADMIN_PERMS: Permissions = {
  can_record_sales: true,
  can_view_history: true,
  can_view_stock: true,
  can_add_stock: true,
  can_view_analytics: true,
  can_manage_credit: true,
}

/**
 * Normalizes a raw permissions payload into a complete Permissions object.
 * Administrators always resolve to ADMIN_PERMS.
 */
export function resolvePermissions(rawPermissions: unknown, isAdmin: boolean): Permissions {
  if (isAdmin) {
    return { ...ADMIN_PERMS }
  }

  if (!rawPermissions || typeof rawPermissions !== 'object' || Array.isArray(rawPermissions)) {
    return { ...DEFAULT_PERMS }
  }

  const raw = rawPermissions as Record<string, unknown>

  return {
    can_record_sales: typeof raw.can_record_sales === 'boolean' ? raw.can_record_sales : DEFAULT_PERMS.can_record_sales,
    can_view_history: typeof raw.can_view_history === 'boolean' ? raw.can_view_history : DEFAULT_PERMS.can_view_history,
    can_view_stock: typeof raw.can_view_stock === 'boolean' ? raw.can_view_stock : DEFAULT_PERMS.can_view_stock,
    can_add_stock: typeof raw.can_add_stock === 'boolean' ? raw.can_add_stock : DEFAULT_PERMS.can_add_stock,
    can_view_analytics: typeof raw.can_view_analytics === 'boolean' ? raw.can_view_analytics : DEFAULT_PERMS.can_view_analytics,
    can_manage_credit: typeof raw.can_manage_credit === 'boolean' ? raw.can_manage_credit : DEFAULT_PERMS.can_manage_credit,
  }
}

export const DEFAULT_COMPANY: CompanySettings = {
  admin_id: '',
  company_name: 'My Business',
  app_name: 'AgriLedger',
  brand_color: '#16A34A',
  logo_emoji: '🌱',
  onboarding_step: 1,
  onboarding_complete: false,
  business_category: null,
}
