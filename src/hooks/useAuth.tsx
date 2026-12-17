import { useState, useEffect, createContext, useContext, type ReactNode } from 'react'
import { supabase } from '@/integrations/supabase/client'
import { Capacitor } from '@capacitor/core'
import { App } from '@capacitor/app'
import { Browser } from '@capacitor/browser'
import type { User } from '@supabase/supabase-js'
import { Permissions, CompanySettings, DEFAULT_PERMS, ADMIN_PERMS, DEFAULT_COMPANY } from '@/lib/types'
import { parseNativeAuthCallback } from '@/lib/auth-redirects'

interface AuthContextType {
  user: User | null
  isPasswordRecovery: boolean
  clearPasswordRecovery: () => void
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

const PASSWORD_RECOVERY_STORAGE_KEY = 'agriledger-password-recovery'
const PASSWORD_RECOVERY_TTL_MS = 30 * 60 * 1000
const OFFLINE_PROFILE_PREFIX = 'agriledger-offline-profile-'

function readRecoveryFlag(): boolean {
  if (typeof window === 'undefined') return false
  try {
    const raw = window.localStorage.getItem(PASSWORD_RECOVERY_STORAGE_KEY)
    if (!raw) return false
    if (raw === 'true') return true
    const timestamp = Number(raw)
    if (!Number.isFinite(timestamp) || Date.now() - timestamp > PASSWORD_RECOVERY_TTL_MS) {
      window.localStorage.removeItem(PASSWORD_RECOVERY_STORAGE_KEY)
      return false
    }
    return true
  } catch {
    return false
  }
}

function writeRecoveryFlag() {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(PASSWORD_RECOVERY_STORAGE_KEY, String(Date.now()))
  } catch {
    // Ignore storage errors
  }
}

function clearRecoveryFlag() {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(PASSWORD_RECOVERY_STORAGE_KEY)
  } catch {
    // Ignore storage errors
  }
}

interface CachedProfileSnapshot {
  tenantId: string | null
  isAdmin: boolean
  permissions: Permissions
  company: CompanySettings
}

function readOfflineProfile(userId: string): CachedProfileSnapshot | null {
  try {
    const raw = window.localStorage.getItem(`${OFFLINE_PROFILE_PREFIX}${userId}`)
    if (!raw) return null
    return JSON.parse(raw) as CachedProfileSnapshot
  } catch {
    return null
  }
}

function writeOfflineProfile(userId: string, snapshot: CachedProfileSnapshot) {
  try {
    window.localStorage.setItem(`${OFFLINE_PROFILE_PREFIX}${userId}`, JSON.stringify(snapshot))
  } catch {
    // Ignore storage quota errors
  }
}

function clearOfflineProfiles() {
  try {
    const keysToRemove: string[] = []
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i)
      if (key && key.startsWith(OFFLINE_PROFILE_PREFIX)) {
        keysToRemove.push(key)
      }
    }
    keysToRemove.forEach((key) => window.localStorage.removeItem(key))
  } catch {
    // Ignore storage errors
  }
}

const AuthContext = createContext<AuthContextType | null>(null)

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within AuthProvider')
  return ctx
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [isPasswordRecovery, setIsPasswordRecovery] = useState(() => readRecoveryFlag())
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
        const nextCompany = companyData as unknown as CompanySettings
        setCompany(nextCompany)
        writeOfflineProfile(userId, {
          tenantId: tID,
          isAdmin: admin,
          permissions: admin ? ADMIN_PERMS : (profileData?.permissions as unknown as Permissions) || DEFAULT_PERMS,
          company: nextCompany,
        })
        // Admin created the tenant but never finished onboarding — resume the wizard.
        if (admin && nextCompany.onboarding_complete === false) {
          setShowBusinessRegistration(true)
        }
      } else {
        writeOfflineProfile(userId, {
          tenantId: tID,
          isAdmin: admin,
          permissions: admin ? ADMIN_PERMS : (profileData?.permissions as unknown as Permissions) || DEFAULT_PERMS,
          company: DEFAULT_COMPANY,
        })
      }
    } catch (err) {
      console.error('Error fetching profile:', err)
      const isOffline = typeof navigator !== 'undefined' && !navigator.onLine
      const errObj = (err && typeof err === 'object') ? (err as { name?: string; status?: number; message?: string }) : {}
      const isNetworkFailure =
        isOffline ||
        isRetryableAuthError(errObj) ||
        err instanceof TypeError ||
        /fetch|network|timeout/i.test(errObj.message || '')
      if (isNetworkFailure) {
        const cached = readOfflineProfile(userId)
        if (cached) {
          setTenantId(cached.tenantId)
          setIsAdmin(cached.isAdmin)
          setPermissions(cached.permissions)
          setCompany(cached.company)
        }
      }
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
    setCompany(DEFAULT_COMPANY)
    setShowBusinessRegistration(false)
    clearOfflineProfiles()
    setLoading(false)
  }

  useEffect(() => {
    let cancelled = false
    let authEpoch = 0
    let removeAppUrlListener: (() => void) | undefined

    // Drive auth from onAuthStateChange only. Pairing it with getSession() plus
    // a /login signOut() raced INITIAL_SESSION against SIGNED_OUT and could
    // restore a stale user, hang on loading, or wipe a brand-new sign-in.
    // Defer other auth methods: calling them inside this callback can deadlock.
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (cancelled) return
      const epoch = ++authEpoch

      const isResetPath = typeof window !== 'undefined' && window.location.pathname === '/reset-password'
      const searchParams = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null
      const hashParams = typeof window !== 'undefined' ? new URLSearchParams(window.location.hash.slice(1)) : null
      const hasRecoveryUrlParams = Boolean(
        searchParams?.has('code') ||
        searchParams?.get('type') === 'recovery' ||
        hashParams?.get('type') === 'recovery'
      )
      const hasRecoveryFlag = readRecoveryFlag()

      if (event === 'PASSWORD_RECOVERY') {
        setIsPasswordRecovery(true)
        writeRecoveryFlag()
        window.history.replaceState({}, '', '/reset-password')
        window.dispatchEvent(new PopStateEvent('popstate'))
      } else if (event === 'SIGNED_IN' && ((isResetPath && hasRecoveryUrlParams) || hasRecoveryFlag)) {
        setIsPasswordRecovery(true)
        writeRecoveryFlag()
      } else if (event === 'SIGNED_OUT') {
        setIsPasswordRecovery(false)
        clearRecoveryFlag()
      }

      if (!session?.user) {
        const isPendingRecoveryUrl = event === 'INITIAL_SESSION' && isResetPath && hasRecoveryUrlParams
        if (!isPendingRecoveryUrl) {
          setIsPasswordRecovery(false)
          clearRecoveryFlag()
        }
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

    // Handle OAuth and password-recovery links on Android/iOS (both warm-start and cold-start).
    if (Capacitor.isNativePlatform()) {
      const processedUrls = new Set<string>()
      const handleNativeCallbackUrl = async (url: string) => {
        if (processedUrls.has(url)) return
        processedUrls.add(url)
        const callback = parseNativeAuthCallback(url)
        if (!callback) return
        let authError: { message: string } | null = callback.error ? { message: callback.error } : null

        if (!authError) {
          if (callback.code) {
            const result = await supabase.auth.exchangeCodeForSession(callback.code)
            authError = result.error
          } else {
            if (callback.accessToken && callback.refreshToken) {
              const result = await supabase.auth.setSession({ access_token: callback.accessToken, refresh_token: callback.refreshToken })
              authError = result.error
            } else {
              authError = { message: 'The authentication link is incomplete or expired.' }
            }
          }
        }

        if (authError) {
          window.history.replaceState({}, '', `${callback.destination}?authError=${encodeURIComponent(authError.message)}`)
        } else if (callback.destination === '/reset-password') {
          setIsPasswordRecovery(true)
          writeRecoveryFlag()
          window.history.replaceState({}, '', callback.destination)
        } else {
          window.history.replaceState({}, '', '/app')
        }
        window.dispatchEvent(new PopStateEvent('popstate'))
        await Browser.close().catch(() => undefined)
      }

      void App.getLaunchUrl().then(launch => {
        if (!cancelled && launch?.url) {
          void handleNativeCallbackUrl(launch.url)
        }
      }).catch(() => undefined)

      void App.addListener('appUrlOpen', async ({ url }) => {
        if (!cancelled) {
          await handleNativeCallbackUrl(url)
        }
      }).then(listener => {
        if (cancelled) void listener.remove()
        else removeAppUrlListener = () => { void listener.remove() }
      })
    }

    const handleStorage = (event: StorageEvent) => {
      if (event.key === PASSWORD_RECOVERY_STORAGE_KEY || event.key === null) {
        setIsPasswordRecovery(readRecoveryFlag())
      }
    }
    window.addEventListener('storage', handleStorage)

    return () => {
      cancelled = true
      subscription.unsubscribe()
      removeAppUrlListener?.()
      window.removeEventListener('storage', handleStorage)
    }
  }, [])

  const refreshProfile = () => {
    if (user) fetchProfile(user.id)
  }

  return (
    <AuthContext.Provider value={{
      user, isPasswordRecovery, clearPasswordRecovery: () => {
        setIsPasswordRecovery(false)
        clearRecoveryFlag()
      },
      isAdmin, loading, permissions, company, tenantId,
      showBusinessRegistration, setShowBusinessRegistration,
      refreshProfile, setCompany
    }}>
      {children}
    </AuthContext.Provider>
  )
}
