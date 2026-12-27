/**
 * TodaySummaryCard.tsx
 * Shown at the top of the Record tab.
 * Gives salespeople instant context: today's running total, count, top item.
 * Fetches from React Query cache (sales query) — no extra network call.
 */
import { useMemo } from 'react'
import { TrendingUp, ShoppingCart, Package, Zap, Trophy } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/integrations/supabase/client'
import { fetchAllSalesKeyset, getLocalDateString } from '@/lib/sales-pagination'
import type { Sale } from '@/lib/types'

interface Props {
  userId: string
  tenantId: string
  isAdmin: boolean
}

export default function TodaySummaryCard({ userId, tenantId, isAdmin }: Props): import("react/jsx-runtime").JSX.Element {
  const today = getLocalDateString()

  const { data: todaySales = [], isLoading, isError, error, refetch } = useQuery<Sale[]>({
    queryKey: ['today-sales', tenantId, userId, isAdmin, today],
    queryFn: () => fetchAllSalesKeyset<Sale>({
      tenantId,
      userId: isAdmin ? undefined : userId,
      saleDateFrom: today,
      saleDateTo: today,
    }),
    enabled: !!tenantId,
  })

  const totalRevenue = todaySales.reduce((s, r) => s + Number(r.total_amount), 0)
  const totalCount = todaySales.length
  const totalQty = todaySales.reduce((s, r) => s + Number(r.quantity), 0)

  // Top item today by revenue
  const byItem: Record<string, number> = {}
  todaySales.forEach(s => { byItem[s.item_name] = (byItem[s.item_name] || 0) + Number(s.total_amount) })
  const topItem = Object.entries(byItem).sort((a, b) => b[1] - a[1])[0]

  const dayName = new Date().toLocaleDateString('en-NG', { weekday: 'long' })

  if (isError) {
    return (
      <div className="rounded-xl border border-destructive/40 bg-destructive/5 p-4 flex items-center justify-between gap-3">
        <p className="text-xs font-medium text-destructive">
          {(error as Error)?.message || 'Failed to load today summary.'}
        </p>
        <button
          type="button"
          onClick={() => refetch()}
          className="text-xs font-medium underline underline-offset-2 text-destructive"
        >
          Retry
        </button>
      </div>
    )
  }

  if (isLoading) {
    return (
      <div className="rounded-xl border border-border/50 bg-primary/5 p-4 animate-pulse">
        <div className="h-4 bg-primary/10 rounded w-32 mb-3" />
        <div className="grid grid-cols-3 gap-3">
          {[1,2,3].map(i => <div key={i} className="h-12 bg-primary/10 rounded-xl" />)}
        </div>
      </div>
    )
  }

  return (
    <div className="rounded-xl border border-primary/20 bg-primary/5 p-3 sm:p-4">
      <div className="flex items-center gap-2 mb-2.5">
        <Zap className="w-4 h-4 text-primary" />
        <span className="text-xs sm:text-sm font-semibold text-primary leading-tight">
          {totalCount === 0 ? `Good ${getTimeOfDay()}! Let's start recording` : `${dayName}'s progress`}
        </span>
      </div>

      {totalCount === 0 ? (
        <p className="text-[11px] text-muted-foreground leading-relaxed">No sales recorded today yet </p>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-2 mb-2.5">
            <div className="bg-card rounded-lg p-2 text-center border border-border/50">
              <TrendingUp className="w-3.5 h-3.5 text-primary mx-auto mb-1" />
              <p className="text-[10px] text-muted-foreground leading-tight">Revenue</p>
              <p className="text-xs font-bold text-foreground tabular-nums">
                ₦{totalRevenue >= 1000 ? `${(totalRevenue/1000).toFixed(1)}k` : totalRevenue.toLocaleString()}
              </p>
            </div>
            <div className="bg-card rounded-lg p-2 text-center border border-border/50">
              <ShoppingCart className="w-3.5 h-3.5 text-primary mx-auto mb-1" />
              <p className="text-[10px] text-muted-foreground leading-tight">Sales</p>
              <p className="text-xs font-bold text-foreground tabular-nums">{totalCount}</p>
            </div>
            <div className="bg-card rounded-lg p-2 text-center border border-border/50">
              <Package className="w-3.5 h-3.5 text-primary mx-auto mb-1" />
              <p className="text-[10px] text-muted-foreground leading-tight">Items</p>
              <p className="text-xs font-bold text-foreground tabular-nums">{totalQty}</p>
            </div>
          </div>

          {topItem && (
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-[10px] text-muted-foreground inline-flex items-center gap-1 shrink-0">
                <Trophy className="w-3 h-3" />Top today:
              </span>
              <span className="text-[10px] font-semibold text-foreground truncate">{topItem[0]}</span>
              <span className="text-[10px] text-primary font-bold ml-auto shrink-0">
                ₦{topItem[1].toLocaleString()}
              </span>
            </div>
          )}
        </>
      )}
    </div>
  )
}

function getTimeOfDay(): string {
  const h = new Date().getHours()
  if (h < 12) return 'morning'
  if (h < 17) return 'afternoon'
  return 'evening'
}
