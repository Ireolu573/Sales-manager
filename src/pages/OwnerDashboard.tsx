import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Building2, CreditCard, LogOut, RefreshCw, ShoppingBag, Users } from 'lucide-react'
import { useAuth } from '@/hooks/useAuth'
import { clearTenantQueryCache } from '@/App'
import { supabase } from '@/integrations/supabase/client'
import AgriLedgerLogo from '@/components/brand/AgriLedgerLogo'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

type Tenant = {
  id: string
  name: string
  created_at: string | null
  onboarding_complete: boolean
  user_count: number
  revenue: number
}

type OwnerSummary = {
  total_tenants: number
  active_tenants: number
  total_users: number
  total_sales: number
  total_revenue: number
  revenue_last_30_days: number
  outstanding_credit: number
  recent_tenants: Tenant[]
}

const money = (value: number) => `₦${Number(value || 0).toLocaleString('en-NG', { maximumFractionDigits: 0 })}`

export default function OwnerDashboard() {
  const { user, loading } = useAuth()
  const navigate = useNavigate()
  const [summary, setSummary] = useState<OwnerSummary | null>(null)
  const [error, setError] = useState('')
  const [refreshing, setRefreshing] = useState(false)

  const loadSummary = async () => {
    setRefreshing(true)
    setError('')
    const { data, error: rpcError } = await supabase.rpc('get_owner_dashboard_summary' as never)
    if (rpcError) setError(rpcError.message)
    else setSummary(data as OwnerSummary)
    setRefreshing(false)
  }

  useEffect(() => {
    if (!loading && !user) navigate('/login', { replace: true })
    if (user) void loadSummary()
  }, [loading, user])

  const signOut = async () => {
    clearTenantQueryCache()
    await supabase.auth.signOut()
    navigate('/login', { replace: true })
  }

  if (loading || (user && !summary && !error)) {
    return <div className="min-h-screen grid place-items-center bg-slate-50"><div className="h-8 w-8 animate-spin rounded-full border-4 border-emerald-100 border-t-emerald-600" /></div>
  }

  if (error) {
    return (
      <main className="min-h-screen bg-slate-50 p-6 grid place-items-center">
        <Card className="max-w-md"><CardContent className="p-7 space-y-4 text-center">
          <AgriLedgerLogo size={48} />
          <h1 className="text-xl font-bold">Owner access required</h1>
          <p className="text-sm text-muted-foreground">{error}</p>
          <Button onClick={() => navigate('/app')}>Open my shop</Button>
        </CardContent></Card>
      </main>
    )
  }

  if (!summary) return null

  const cards = [
    { label: 'Registered shops', value: summary.total_tenants, detail: `${summary.active_tenants} onboarded`, icon: Building2 },
    { label: 'Users', value: summary.total_users, detail: 'Across all shops', icon: Users },
    { label: 'All-time revenue', value: money(summary.total_revenue), detail: `${summary.total_sales.toLocaleString()} sales`, icon: ShoppingBag },
    { label: 'Outstanding credit', value: money(summary.outstanding_credit), detail: 'Across all shops', icon: CreditCard },
  ]

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-5 py-4 sm:px-8">
          <div className="flex items-center gap-3"><AgriLedgerLogo size={38} /><div><p className="font-bold">AgriLedger</p><p className="text-xs text-emerald-700">Owner console</p></div></div>
          <div className="flex items-center gap-2"><Button variant="outline" size="sm" onClick={() => void loadSummary()} disabled={refreshing}><RefreshCw className={`mr-2 h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />Refresh</Button><Button variant="ghost" size="sm" onClick={signOut}><LogOut className="mr-2 h-4 w-4" />Sign out</Button></div>
        </div>
      </header>
      <section className="mx-auto max-w-7xl px-5 py-8 sm:px-8">
        <div className="mb-8"><p className="text-sm font-semibold uppercase tracking-widest text-emerald-700">Platform health</p><h1 className="mt-1 text-3xl font-bold tracking-tight">Good to see you, {user?.email?.split('@')[0] || 'owner'}.</h1><p className="mt-2 text-sm text-slate-600">A private overview of AgriLedger across every registered shop.</p></div>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{cards.map(({ label, value, detail, icon: Icon }) => <Card key={label}><CardContent className="p-5"><div className="flex items-start justify-between"><p className="text-sm font-medium text-slate-600">{label}</p><Icon className="h-5 w-5 text-emerald-600" /></div><p className="mt-3 text-2xl font-bold tabular-nums">{value}</p><p className="mt-1 text-xs text-slate-500">{detail}</p></CardContent></Card>)}</div>
        <div className="mt-5 grid gap-4 md:grid-cols-2"><Card><CardContent className="p-5"><p className="text-sm font-medium text-slate-600">Revenue in the last 30 days</p><p className="mt-2 text-3xl font-bold text-emerald-700">{money(summary.revenue_last_30_days)}</p></CardContent></Card><Card><CardContent className="p-5"><p className="text-sm font-medium text-slate-600">Onboarding completion</p><p className="mt-2 text-3xl font-bold">{summary.total_tenants ? Math.round((summary.active_tenants / summary.total_tenants) * 100) : 0}%</p><p className="mt-1 text-xs text-slate-500">{summary.active_tenants} of {summary.total_tenants} shops completed setup</p></CardContent></Card></div>
        <Card className="mt-6"><CardContent className="p-0"><div className="border-b border-slate-200 px-5 py-4"><h2 className="font-semibold">Newest shops</h2><p className="mt-1 text-sm text-slate-500">Recent registrations and their early activity.</p></div><Table><TableHeader><TableRow><TableHead>Shop</TableHead><TableHead>Joined</TableHead><TableHead>Setup</TableHead><TableHead className="text-right">Users</TableHead><TableHead className="text-right">Revenue</TableHead></TableRow></TableHeader><TableBody>{summary.recent_tenants.map(tenant => <TableRow key={tenant.id}><TableCell className="font-medium">{tenant.name}</TableCell><TableCell>{tenant.created_at ? new Date(tenant.created_at).toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'}</TableCell><TableCell><span className={`rounded-full px-2 py-1 text-xs font-medium ${tenant.onboarding_complete ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>{tenant.onboarding_complete ? 'Complete' : 'In progress'}</span></TableCell><TableCell className="text-right tabular-nums">{Number(tenant.user_count).toLocaleString()}</TableCell><TableCell className="text-right font-medium tabular-nums">{money(tenant.revenue)}</TableCell></TableRow>)}{summary.recent_tenants.length === 0 && <TableRow><TableCell colSpan={5} className="py-10 text-center text-slate-500">No shops have registered yet.</TableCell></TableRow>}</TableBody></Table></CardContent></Card>
      </section>
    </main>
  )
}
