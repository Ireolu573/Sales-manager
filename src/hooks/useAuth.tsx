import { useState, useEffect, createContext, useContext, type ReactNode } from 'react'
import { supabase } from '@/integrations/supabase/client'
import { Capacitor } from '@capacitor/core'
import { App } from '@capacitor/app'
import type { User } from '@supabase/supabase-js'
import { Permissions, CompanySettings, DEFAULT_PERMS, ADMIN_PERMS, DEFAULT_COMPANY } from '@/lib/types'

interface AuthContextType {
  user: User | null
  isAdmin: boolean
  loading: boolean
  permissions: Permissions
  company: CompanySettings
  tenantId: string | null
  showBusinessRegistration: boolean
  setShowBusinessRegistration: (v: boolean) => void
  refreshProfile: () => void
  setCompany: (c: CompanySettings) => void
}

const AuthContext = createContext<AuthContextType | null>(null)

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within AuthProvider')
  return ctx
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [isAdmin, setIsAdmin] = useState(false)
  const [loading, setLoading] = useState(true)
  const [permissions, setPermissions] = useState<Permissions>(DEFAULT_PERMS)
  const [company, setCompany] = useState<CompanySettings>(DEFAULT_COMPANY)
  const [tenantId, setTenantId] = useState<string | null>(null)
  const [showBusinessRegistration, setShowBusinessRegistration] = useState(false)

  const fetchProfile = async (userId: string) => {
    try {
      const { data: profileData, error: profileError } = await supabase
        .from('profiles')
        .select('id, is_admin, permissions, tenant_id, email')
        .eq('id', userId)
        .single()

      if (profileError) {
        if (profileError.code === 'PGRST116') {
          setTenantId(null)
          setIsAdmin(false)
          setPermissions(DEFAULT_PERMS)
          setShowBusinessRegistration(true)
          setLoading(false)
          return
        }
        throw profileError
      }

      const admin = profileData?.is_admin ?? false
      const tID = profileData?.tenant_id

      setTenantId(tID)
      setIsAdmin(admin)
      setPermissions(admin ? ADMIN_PERMS : (profileData?.permissions as unknown as Permissions) || DEFAULT_PERMS)

      if (!tID) {
        setShowBusinessRegistration(true)
        setLoading(false)
        return
      }

      const { data: companyData } = await supabase
        .from('company_settings')
        .select('*')
        .eq('tenant_id', tID)
        .maybeSingle()

      if (companyData) {
        setCompany(companyData as unknown as CompanySettings)
        // Admin created the tenant but never finished onboarding — resume the wizard.
        if (admin && (companyData as unknown as CompanySettings).onboarding_complete === false) {
          setShowBusinessRegistration(true)
        }
      }
    } catch (err) {
      console.error('Error fetching profile:', err)
    } finally {
      setLoading(false)
    }
  }

  const clearLocalSession = async () => {
    try {
      await supabase.auth.signOut({ scope: 'local' })
    } catch (err) {
      console.error('Unable to clear local auth session:', err)
    }
  }

  const isRetryableAuthError = (error: { name?: string; status?: number }) => {
    const status = Number(error.status ?? 0)
    return error.name === 'AuthRetryableFetchError' || status === 0 || status >= 500
  }

  const resetSignedOutState = () => {
    setUser(null)
    setIsAdmin(false)
    setTenantId(null)
    setPermissions(DEFAULT_PERMS)
    setShowBusinessRegistration(false)
    setLoading(false)
  }

  useEffect(() => {
    let cancelled = false
    let authEpoch = 0

    // Drive auth from onAuthStateChange only. Pairing it with getSession() plus
    // a /login signOut() raced INITIAL_SESSION against SIGNED_OUT and could
    // restore a stale user, hang on loading, or wipe a brand-new sign-in.
    // Defer other auth methods: calling them inside this callback can deadlock.
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (cancelled) return
      const epoch = ++authEpoch

      if (!session?.user) {
        resetSignedOutState()
        return
      }

      setUser(session.user)

      const loadProfile = () => {
        void fetchProfile(session.user.id)
      }

      if (event === 'INITIAL_SESSION' && typeof navigator !== 'undefined' && navigator.onLine) {
        window.setTimeout(() => {
          void (async () => {
            const { error } = await supabase.auth.getUser()
            if (cancelled || epoch !== authEpoch) return
            if (error && !isRetryableAuthError(error)) {
              await clearLocalSession()
              if (!cancelled && epoch === authEpoch) resetSignedOutState()
              return
            }
            loadProfile()
          })()
        }, 0)
        return
      }

      loadProfile()
    })

    // Handle deep link redirect on Android/iOS
    // When Google OAuth redirects back to com.stepan.salesmanager://login-callback
    // Capacitor catches it and fires this event with the full URL
    if (Capacitor.isNativePlatform()) {
      App.addListener('appUrlOpen', async ({ url }) => {
        // The URL will look like:
        // com.stepan.salesmanager://login-callback#access_token=...&refresh_token=...
        if (url.includes('login-callback')) {
          // Extract the fragment (everything after #)
          const fragment = url.split('#')[1]
          if (fragment) {
            // Parse the tokens from the URL fragment
            const params = new URLSearchParams(fragment)
            const accessToken = params.get('access_token')
            const refreshToken = params.get('refresh_token')

            if (accessToken && refreshToken) {
              // Set the session manually using the tokens from the deep link
              const { data, error } = await supabase.auth.setSession({
                access_token: accessToken,
                refresh_token: refreshToken,
              })
              if (!error && data.user) {
                setUser(data.user)
                fetchProfile(data.user.id)
              }
            }
          }
        }
      })
    }

    return () => {
      cancelled = true
      subscription.unsubscribe()
    }
  }, [])

  const refreshProfile = () => {
    if (user) fetchProfile(user.id)
  }

  return (
    <AuthContext.Provider value={{
      user, isAdmin, loading, permissions, company, tenantId,
      showBusinessRegistration, setShowBusinessRegistration,
      refreshProfile, setCompany
    }}>
      {children}
    </AuthContext.Provider>
  )
}