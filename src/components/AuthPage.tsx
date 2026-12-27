import AgriLedgerLogo from '@/components/brand/AgriLedgerLogo'
import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { supabase } from '@/integrations/supabase/client'
import { Capacitor } from '@capacitor/core'
import { Browser } from '@capacitor/browser'
import { getAuthRedirectUrl } from '@/lib/auth-redirects'
import { useAuth } from '@/hooks/useAuth'
import type { CompanySettings } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { InputOTP, InputOTPGroup, InputOTPSlot } from '@/components/ui/input-otp'
import { Label } from '@/components/ui/label'
import { ArrowLeft, CheckCircle2, Eye, EyeOff, Leaf, LockKeyhole, Mail, PackageCheck, ShieldCheck, TrendingUp, Wallet } from 'lucide-react'

interface Props { company: CompanySettings }

export default function AuthPage({ company }: Props) {
  const navigate = useNavigate()
  const location = useLocation()
  const { isPasswordRecovery, clearPasswordRecovery, loading: authLoading } = useAuth()
  const [recoveryReady, setRecoveryReady] = useState(location.pathname !== '/reset-password')
  const [canUpdatePassword, setCanUpdatePassword] = useState(false)
  const [resetCompleted, setResetCompleted] = useState(false)
  const [mode, setMode] = useState<'login' | 'signup' | 'forgot' | 'reset' | 'verify'>(() => {
    if (window.location.pathname === '/reset-password') return 'reset'
    return window.location.pathname === '/register' ? 'signup' : 'login'
  })
  const [email, setEmail] = useState('')
  const [pendingEmail, setPendingEmail] = useState('')
  const [otpCode, setOtpCode] = useState('')
  const [resendCooldown, setResendCooldown] = useState(0)
  const [resending, setResending] = useState(false)
  const [needsVerification, setNeedsVerification] = useState(false)
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [loading, setLoading] = useState(false)
  const [googleLoading, setGoogleLoading] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  useEffect(() => {
    if (location.pathname !== '/reset-password') {
      setRecoveryReady(true)
      setResetCompleted(false)
      return
    }
    if (resetCompleted) {
      setRecoveryReady(true)
      return
    }

    setMode('reset')
    setRecoveryReady(false)
    if (authLoading) return
    const query = new URLSearchParams(location.search)
    const fragment = new URLSearchParams(window.location.hash.slice(1))
    const callbackError = query.get('authError') || query.get('error_description') || fragment.get('error_description') || (fragment.get('error') ? 'This password reset link is invalid or expired.' : null)
    if (callbackError) setError(callbackError.replace(/\+/g, ' '))

    let active = true
    void supabase.auth.getSession().then(({ data, error: sessionError }) => {
      if (!active) return
      setRecoveryReady(true)
      const validRecovery = Boolean(data.session) && isPasswordRecovery
      setCanUpdatePassword(validRecovery)
      if (sessionError) setError(sessionError.message)
      else if (validRecovery && !callbackError) setError('')
      else if (!validRecovery && !callbackError) setError('This password reset link is invalid or expired. Request a new one.')
    }).catch(() => {
      if (!active) return
      setRecoveryReady(true)
      setCanUpdatePassword(false)
      setError('We could not verify this reset link. Request a new one and try again.')
    })

    return () => { active = false }
  }, [location.pathname, location.search, location.hash, isPasswordRecovery, resetCompleted, authLoading])

  const clearFeedback = () => { setError(''); setMessage(''); setNeedsVerification(false) }

  useEffect(() => {
    if (location.pathname === '/reset-password') return
    const query = new URLSearchParams(location.search)
    const fragment = new URLSearchParams(window.location.hash.slice(1))
    const callbackError = query.get('authError') || query.get('error_description') || fragment.get('error_description') || (fragment.get('error') ? 'This verification link is invalid or expired.' : null)
    if (callbackError) setError(callbackError.replace(/\+/g, ' '))
  }, [location.pathname, location.search, location.hash])

  useEffect(() => {
    if (resendCooldown <= 0) return
    const timer = window.setInterval(() => {
      setResendCooldown((seconds) => (seconds <= 1 ? 0 : seconds - 1))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [resendCooldown])

  const switchMode = (next: typeof mode) => {
    clearFeedback()
    setPassword('')
    setConfirmPassword('')
    setOtpCode('')
    setShowPassword(false)
    setMode(next)
  }

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    clearFeedback()

    if (mode === 'signup' && password.length < 8) {
      setError('Password must be at least 8 characters.')
      return
    }

    setLoading(true)
    try {
      if (mode === 'login') {
        const { error: authError } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
        if (authError) {
          if (/email not confirmed/i.test(authError.message || '')) {
            setNeedsVerification(true)
            setError('Your email is not verified yet. Enter your 6-digit code or resend the verification email.')
            return
          }
          throw authError
        }
        navigate('/app', { replace: true })
      } else {
        const trimmedEmail = email.trim()
        const { data, error: authError } = await supabase.auth.signUp({
          email: trimmedEmail,
          password,
          options: { emailRedirectTo: getAuthRedirectUrl('/app', Capacitor.isNativePlatform(), window.location.origin) },
        })
        if (authError) throw authError
        if (data.user && !data.session) {
          setPendingEmail(trimmedEmail)
          setPassword('')
          setOtpCode('')
          setResendCooldown(60)
          setMessage('Account created. Enter the 6-digit code from your email or click the confirmation link.')
          setMode('verify')
        } else if (data.session) {
          navigate('/app', { replace: true })
        }
      }
    } catch (authError: any) {
      setError(authError.message || 'We could not complete that request.')
    } finally {
      setLoading(false)
    }
  }

  const handleVerifyOtp = async (event: React.FormEvent) => {
    event.preventDefault()
    clearFeedback()
    const targetEmail = (pendingEmail || email).trim()
    if (!targetEmail) {
      setError('Enter your email address to verify your account.')
      return
    }
    if (otpCode.trim().length !== 6) {
      setError('Enter the 6-digit verification code from your email.')
      return
    }
    setLoading(true)
    try {
      const { data, error: authError } = await supabase.auth.verifyOtp({
        email: targetEmail,
        token: otpCode.trim(),
        type: 'signup',
      })
      if (authError) {
        const msg = authError.message || ''
        if (/expired|invalid|already|token/i.test(msg)) {
          setError('That verification code is invalid, expired, or already used. Request a new code and try again.')
        } else {
          setError(msg || 'We could not verify that code.')
        }
        return
      }
      if (data.session) {
        navigate('/app', { replace: true })
      } else {
        setMessage('Email verified. You can now log in.')
        setMode('login')
      }
    } catch (authError: any) {
      setError(authError.message || 'We could not verify that code.')
    } finally {
      setLoading(false)
    }
  }

  const handleResendVerification = async () => {
    if (resending || resendCooldown > 0) return
    clearFeedback()
    const targetEmail = (pendingEmail || email).trim()
    if (!targetEmail) {
      setError('Enter your email address first.')
      return
    }
    setResending(true)
    try {
      const { error: authError } = await supabase.auth.resend({
        type: 'signup',
        email: targetEmail,
        options: { emailRedirectTo: getAuthRedirectUrl('/app', Capacitor.isNativePlatform(), window.location.origin) },
      })
      if (authError) {
        const status = Number((authError as { status?: number }).status ?? 0)
        if (status === 429 || /rate limit|too many|email_sent|seconds/i.test(authError.message || '')) {
          setError('Too many verification emails requested. Wait a moment before trying again.')
        } else {
          setError(authError.message || 'We could not resend the verification email.')
        }
        return
      }
      setResendCooldown(60)
      setMessage('A new verification email has been sent. Check your inbox.')
    } catch (authError: any) {
      setError(authError.message || 'We could not resend the verification email.')
    } finally {
      setResending(false)
    }
  }

  const handleForgotPassword = async (event: React.FormEvent) => {
    event.preventDefault()
    clearFeedback()
    if (!email.trim()) { setError('Enter your email address.'); return }
    setLoading(true)
    try {
      const recoveryRedirect = getAuthRedirectUrl(
  '/reset-password',
  Capacitor.isNativePlatform(),
  window.location.origin
)

      const { error: authError } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: recoveryRedirect,
      })
      if (authError) throw authError
      setMessage('Reset instructions have been sent. Check your email to continue.')
    } catch (authError: any) {
      setError(authError.message || 'We could not send the reset email.')
    } finally {
      setLoading(false)
    }
  }

  const handlePasswordReset = async (event: React.FormEvent) => {
    event.preventDefault()
    clearFeedback()
    if (password.length < 8) { setError('Password must be at least 8 characters.'); return }
    if (password !== confirmPassword) { setError('Passwords do not match.'); return }
    if (!canUpdatePassword) { setError('This password reset link is invalid or expired. Request a new one.'); return }
    setLoading(true)
    try {
      const { error: authError } = await supabase.auth.updateUser({ password })
      if (authError) throw authError
      setResetCompleted(true)
      setCanUpdatePassword(false)
      clearPasswordRecovery()
      setMessage('Password updated successfully. Redirecting to your workspace...')
      setPassword('')
      setConfirmPassword('')
      window.setTimeout(() => navigate('/app', { replace: true }), 900)
    } catch (authError: any) {
      setError(authError.message || 'We could not update your password.')
    } finally {
      setLoading(false)
    }
  }

  const handleGoogle = async () => {
    clearFeedback()
    setGoogleLoading(true)
    let openedOAuth = false
    try {
      const { data, error: authError } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: getAuthRedirectUrl('/app', Capacitor.isNativePlatform(), window.location.origin),
          skipBrowserRedirect: Capacitor.isNativePlatform(),
        },
      })
      if (authError) throw authError
      if (Capacitor.isNativePlatform() && data?.url) {
        const listener = await Browser.addListener('browserFinished', () => {
          setGoogleLoading(false)
          void listener?.remove()
        }).catch(() => null)
        await Browser.open({ url: data.url })
        openedOAuth = true
      }
    } catch (authError: any) {
      if (Capacitor.isNativePlatform()) {
        window.history.replaceState({}, '', `/login?authError=${encodeURIComponent(authError.message || 'Google sign-in could not be started.')}`)
        window.dispatchEvent(new PopStateEvent('popstate'))
      } else {
        setError(authError.message || 'Google sign-in could not be started.')
      }
    } finally {
      if (!openedOAuth) setGoogleLoading(false)
    }
  }

  const feedback = (
    <div className="space-y-3">
      {error && <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700" role="alert">{error}</div>}
      {message && <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-700" role="status"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0"/><span>{message}</span></div>}
    </div>
  )

  const title = mode === 'forgot'
    ? 'Forgot your password?'
    : mode === 'reset'
      ? 'Create a new password'
      : mode === 'verify'
        ? 'Verify your email'
        : mode === 'signup'
          ? 'Create your account'
          : 'Welcome back'
  const subtitle = mode === 'forgot'
    ? 'Enter your email and we will send you a secure reset link.'
    : mode === 'reset'
      ? 'Choose a strong password for your AgriLedger account.'
      : mode === 'verify'
        ? `Enter the 6-digit code sent to ${pendingEmail || email || 'your email'} or open the confirmation link.`
        : mode === 'signup'
          ? 'Start managing sales, stock and customer credit.'
          : 'Log in to manage your business.'

  return (
    <div className="min-h-[100dvh] bg-[#F4F7FB] lg:grid lg:grid-cols-[minmax(440px,44%)_minmax(0,56%)]">
      <aside className="relative hidden overflow-hidden bg-gradient-to-br from-[#0B1328] via-[#111C3A] to-[#0F2337] px-12 py-10 text-white lg:flex lg:flex-col lg:justify-between">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-24 -top-24 h-80 w-80 rounded-full bg-emerald-400/15 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-28 -left-20 h-96 w-96 rounded-full bg-sky-400/10 blur-3xl"
        />
        <div className="relative z-10 flex items-center gap-3">
          <AgriLedgerLogo size={42} />
          <div className="flex flex-col">
            <span className="text-xl font-bold tracking-tight leading-none">AgriLedger</span>
            <span className="mt-1 text-[11px] font-medium uppercase tracking-[0.14em] text-emerald-300/90">Business Ledger</span>
          </div>
        </div>

        <div className="relative z-10 max-w-[490px]">
          <div className="mb-6 inline-flex items-center gap-2 rounded-full border border-emerald-400/25 bg-emerald-400/10 px-3.5 py-1.5 text-xs font-semibold text-emerald-200">
            <Leaf className="h-3.5 w-3.5" />
            Built for agro-dealers &amp; farm shops
          </div>
          <h1 className="text-[40px] font-bold leading-[1.12] tracking-tight text-white">
            Know your stock.
            <br />
            Know who owes you.
            <br />
            <span className="text-emerald-300">Know your profit.</span>
          </h1>
          <p className="mt-5 max-w-md text-[15px] leading-6 text-slate-300">
            One simple workspace for daily sales, live inventory, and customer credit tracking.
          </p>
          <div className="mt-8 grid grid-cols-3 gap-3">
            {[
              { label: 'Sales', detail: 'Fast checkout', icon: TrendingUp },
              { label: 'Inventory', detail: 'Live stock', icon: PackageCheck },
              { label: 'Credit', detail: 'Clear balances', icon: Wallet },
            ].map(({ label, detail, icon: Icon }) => (
              <div
                key={label}
                className="rounded-xl border border-white/10 bg-white/[0.06] p-3.5 backdrop-blur-sm transition-colors hover:bg-white/[0.1]"
              >
                <div className="mb-2 flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-400/15 text-emerald-300">
                  <Icon className="h-4 w-4" />
                </div>
                <p className="text-sm font-semibold text-white">{label}</p>
                <p className="mt-0.5 text-xs text-slate-300/80">{detail}</p>
              </div>
            ))}
          </div>
        </div>

        <div className="relative z-10 flex items-center justify-between gap-4 border-t border-white/10 pt-5 text-xs text-slate-400">
          <span>© 2026 AgriLedger</span>
          <span className="inline-flex items-center gap-1.5 text-slate-300/90">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-300" />
            Tenant-isolated access
          </span>
        </div>
      </aside>

      <main className="flex min-h-[100dvh] items-center justify-center px-5 py-8 sm:px-8 lg:px-12">
        <div className="w-full max-w-[440px]">
          <div className="mb-6 text-center lg:text-left">
            <div className="mb-5 flex flex-col items-center gap-2 lg:hidden">
              <AgriLedgerLogo size={54} />
              <span className="text-base font-bold tracking-tight text-[#111C3A]">AgriLedger</span>
            </div>
            {mode === 'forgot' || mode === 'reset' || mode === 'verify' ? (
              <button
                type="button"
                onClick={async () => {
                  if (mode === 'reset' && isPasswordRecovery) {
                    await supabase.auth.signOut({ scope: 'local' }).catch(() => undefined)
                    clearPasswordRecovery()
                  }
                  switchMode('login')
                  navigate('/login', { replace: true })
                }}
                className="mb-4 inline-flex h-11 items-center gap-2 rounded-lg px-2 text-sm font-semibold text-slate-600 transition-colors hover:bg-slate-200/60 hover:text-[#111C3A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111C3A]/30"
              >
                <ArrowLeft className="h-4 w-4" /> Back to login
              </button>
            ) : null}
            <h2 className="text-[28px] font-bold leading-tight tracking-tight text-[#111C3A]">{title}</h2>
            <p className="mt-2 text-sm leading-6 text-slate-500">{subtitle}</p>
          </div>

          <section className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-[0_20px_50px_rgba(15,23,42,0.08)] sm:p-7">
            {(mode === 'login' || mode === 'signup') && (
              <>
                <Button
                  type="button"
                  onClick={handleGoogle}
                  disabled={googleLoading}
                  variant="outline"
                  className="h-12 w-full gap-3 rounded-xl border-slate-200 bg-white text-sm font-semibold text-[#111C3A] shadow-sm transition-all hover:border-slate-300 hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-[#111C3A]/20"
                >
                  <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
                    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" /><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" /><path fill="#34A853" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" /><path fill="#FBBC05" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                  </svg>
                  {googleLoading ? 'Opening Google...' : 'Continue with Google'}
                </Button>

                <div className="my-5 flex items-center gap-3">
                  <span className="h-px flex-1 bg-slate-200" />
                  <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-400">or continue with email</span>
                  <span className="h-px flex-1 bg-slate-200" />
                </div>

                <div className="mb-5 grid grid-cols-2 rounded-xl bg-slate-100 p-1">
                  <button
                    type="button"
                    onClick={() => switchMode('login')}
                    className={`h-10 rounded-lg text-sm font-semibold transition-all ${mode === 'login' ? 'bg-white text-[#111C3A] shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
                  >
                    Log in
                  </button>
                  <button
                    type="button"
                    onClick={() => switchMode('signup')}
                    className={`h-10 rounded-lg text-sm font-semibold transition-all ${mode === 'signup' ? 'bg-white text-[#111C3A] shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
                  >
                    Sign up
                  </button>
                </div>

                <form onSubmit={handleSubmit} className="space-y-4">
                  <div className="space-y-2">
                    <Label htmlFor="email" className="text-xs font-semibold text-slate-700">Email address</Label>
                    <div className="relative">
                      <Mail className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                      <Input
                        id="email"
                        type="email"
                        autoComplete="email"
                        value={email}
                        onChange={(event) => setEmail(event.target.value)}
                        placeholder="you@example.com"
                        required
                        className="h-12 rounded-xl border-slate-200 bg-slate-50/40 pl-10 text-sm transition-colors focus:bg-white focus-visible:ring-[#111C3A]/20"
                      />
                    </div>
                  </div>
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <Label htmlFor="password" className="text-xs font-semibold text-slate-700">Password</Label>
                      {mode === 'login' && (
                        <button
                          type="button"
                          onClick={() => switchMode('forgot')}
                          className="text-xs font-semibold text-emerald-700 transition-colors hover:text-emerald-800 hover:underline"
                        >
                          Forgot password?
                        </button>
                      )}
                    </div>
                    <div className="relative">
                      <LockKeyhole className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                      <Input
                        id="password"
                        type={showPassword ? 'text' : 'password'}
                        autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                        placeholder="At least 8 characters"
                        required
                        minLength={mode === 'signup' ? 8 : undefined}
                        className="h-12 rounded-xl border-slate-200 bg-slate-50/40 px-10 text-sm transition-colors focus:bg-white focus-visible:ring-[#111C3A]/20"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((shown) => !shown)}
                        className="absolute right-1.5 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600"
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                      >
                        {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>
                  {feedback}
                  {mode === 'login' && needsVerification && (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        setPendingEmail(email.trim())
                        switchMode('verify')
                      }}
                      className="h-11 w-full rounded-xl border-slate-200 font-semibold text-[#111C3A]"
                    >
                      Verify email with code
                    </Button>
                  )}
                  <Button
                    type="submit"
                    disabled={loading}
                    className="h-12 w-full rounded-xl bg-[#111C3A] text-sm font-semibold text-white shadow-sm transition-all hover:bg-[#192952] active:scale-[0.99]"
                  >
                    {loading ? 'Please wait...' : mode === 'login' ? 'Log in' : 'Create account'}
                  </Button>
                </form>
              </>
            )}

            {mode === 'verify' && (
              <form onSubmit={handleVerifyOtp} className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="otp-code" className="text-xs font-semibold text-slate-700">6-digit verification code</Label>
                  <div className="flex justify-center pt-1">
                    <InputOTP id="otp-code" maxLength={6} value={otpCode} onChange={setOtpCode}>
                      <InputOTPGroup>
                        <InputOTPSlot index={0} />
                        <InputOTPSlot index={1} />
                        <InputOTPSlot index={2} />
                        <InputOTPSlot index={3} />
                        <InputOTPSlot index={4} />
                        <InputOTPSlot index={5} />
                      </InputOTPGroup>
                    </InputOTP>
                  </div>
                </div>
                {feedback}
                <Button type="submit" disabled={loading || otpCode.trim().length !== 6} className="h-12 w-full rounded-xl bg-[#111C3A] text-sm font-semibold text-white hover:bg-[#192952]">
                  {loading ? 'Verifying...' : 'Verify email'}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={resending || resendCooldown > 0}
                  onClick={handleResendVerification}
                  className="h-11 w-full rounded-xl border-slate-200 font-semibold text-[#111C3A]"
                >
                  {resending ? 'Sending...' : resendCooldown > 0 ? `Resend email in ${resendCooldown}s` : 'Resend verification email'}
                </Button>
              </form>
            )}

            {mode === 'forgot' && (
              <form onSubmit={handleForgotPassword} className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="reset-email" className="text-xs font-semibold text-slate-700">Email address</Label>
                  <div className="relative">
                    <Mail className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <Input
                      id="reset-email"
                      type="email"
                      autoComplete="email"
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      placeholder="you@example.com"
                      required
                      className="h-12 rounded-xl border-slate-200 bg-slate-50/40 pl-10 text-sm transition-colors focus:bg-white focus-visible:ring-[#111C3A]/20"
                    />
                  </div>
                </div>
                {feedback}
                <Button type="submit" disabled={loading} className="h-12 w-full rounded-xl bg-[#111C3A] text-sm font-semibold text-white hover:bg-[#192952]">
                  {loading ? 'Sending...' : 'Send reset link'}
                </Button>
              </form>
            )}

            {mode === 'reset' && (
              <form onSubmit={handlePasswordReset} className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="new-password" className="text-xs font-semibold text-slate-700">New password</Label>
                  <div className="relative">
                    <LockKeyhole className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <Input
                      id="new-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      placeholder="At least 8 characters"
                      required
                      minLength={8}
                      className="h-12 rounded-xl border-slate-200 bg-slate-50/40 px-10 text-sm transition-colors focus:bg-white focus-visible:ring-[#111C3A]/20"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((shown) => !shown)}
                      className="absolute right-1.5 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600"
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="confirm-password" className="text-xs font-semibold text-slate-700">Confirm password</Label>
                  <Input
                    id="confirm-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(event) => setConfirmPassword(event.target.value)}
                    placeholder="Repeat your password"
                    required
                    minLength={8}
                    className="h-12 rounded-xl border-slate-200 bg-slate-50/40 text-sm transition-colors focus:bg-white focus-visible:ring-[#111C3A]/20"
                  />
                </div>
                {feedback}
                {recoveryReady && !canUpdatePassword && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      switchMode('forgot')
                      navigate('/login', { replace: true })
                    }}
                    className="h-12 w-full rounded-xl border-slate-200 font-semibold text-[#111C3A]"
                  >
                    Request a new reset link
                  </Button>
                )}
                <Button type="submit" disabled={loading || !recoveryReady || !canUpdatePassword} className="h-12 w-full rounded-xl bg-[#111C3A] text-sm font-semibold text-white hover:bg-[#192952]">
                  {!recoveryReady ? 'Checking reset link...' : loading ? 'Updating...' : 'Update password'}
                </Button>
              </form>
            )}
          </section>

          <p className="mt-5 text-center text-xs text-slate-400 lg:hidden">
            © 2026 AgriLedger · Tenant-isolated access
          </p>
        </div>
      </main>
    </div>
  )
}
