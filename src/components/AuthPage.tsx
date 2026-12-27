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
import { ArrowLeft, CheckCircle2, Eye, EyeOff, Leaf, LockKeyhole, Mail } from 'lucide-react'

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
    <div className="min-h-[100dvh] bg-[#F4F7FB] lg:grid lg:grid-cols-[minmax(420px,43%)_minmax(0,57%)]">
      <aside className="relative hidden overflow-hidden bg-[#111C3A] px-12 py-10 text-white lg:flex lg:flex-col lg:justify-between">
        <div className="flex items-center gap-3"><AgriLedgerLogo size={42}/><span className="text-xl font-bold">AgriLedger</span></div>
        <div className="relative z-10 max-w-[470px]">
          <div className="mb-6 flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-400/15 text-emerald-300"><Leaf className="h-6 w-6"/></div>
          <h1 className="text-4xl font-bold leading-[1.12] tracking-tight">Know your stock.<br/>Know who owes you.<br/><span className="text-emerald-300">Know your profit.</span></h1>
          <p className="mt-5 max-w-md text-sm leading-6 text-slate-300">One simple workspace for sales, inventory and customer credit.</p>
          <div className="mt-8 grid grid-cols-3 gap-3">
            {['Sales', 'Inventory', 'Credit'].map((item) => <div key={item} className="rounded-xl border border-white/10 bg-white/5 px-4 py-3 text-sm font-semibold">{item}</div>)}
          </div>
        </div>
        <p className="text-xs text-slate-400">© 2026 AgriLedger</p>
      </aside>

      <main className="flex min-h-[100dvh] items-center justify-center px-5 py-8 sm:px-8 lg:px-12">
        <div className="w-full max-w-[430px]">
          <div className="mb-7 text-center lg:text-left">
            <div className="mb-5 flex justify-center lg:hidden"><AgriLedgerLogo size={58}/></div>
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
                className="mb-5 inline-flex h-10 items-center gap-2 text-sm font-semibold text-slate-600 hover:text-[#111C3A]"
              >
                <ArrowLeft className="h-4 w-4"/> Back to login
              </button>
            ) : null}
            <h2 className="text-[28px] font-bold tracking-tight text-[#111C3A]">{title}</h2>
            <p className="mt-2 text-sm leading-6 text-slate-500">{subtitle}</p>
          </div>

          <section className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-[0_18px_50px_rgba(15,23,42,0.08)] sm:p-7">
            {(mode === 'login' || mode === 'signup') && (
              <>
                <Button type="button" onClick={handleGoogle} disabled={googleLoading} variant="outline" className="h-12 w-full gap-3 rounded-xl border-slate-200 text-sm font-semibold text-[#111C3A]">
                  <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
                    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#34A853" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#FBBC05" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
                  </svg>
                  {googleLoading ? 'Opening Google...' : 'Continue with Google'}
                </Button>

                <div className="my-5 flex items-center gap-3"><span className="h-px flex-1 bg-slate-200"/><span className="text-xs font-medium text-slate-400">or continue with email</span><span className="h-px flex-1 bg-slate-200"/></div>

                <div className="mb-5 grid grid-cols-2 rounded-xl bg-slate-100 p-1">
                  <button type="button" onClick={() => switchMode('login')} className={`h-10 rounded-lg text-sm font-semibold ${mode === 'login' ? 'bg-white text-[#111C3A] shadow-sm' : 'text-slate-500'}`}>Log in</button>
                  <button type="button" onClick={() => switchMode('signup')} className={`h-10 rounded-lg text-sm font-semibold ${mode === 'signup' ? 'bg-white text-[#111C3A] shadow-sm' : 'text-slate-500'}`}>Sign up</button>
                </div>

                <form onSubmit={handleSubmit} className="space-y-4">
                  <div className="space-y-2"><Label htmlFor="email">Email address</Label><div className="relative"><Mail className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"/><Input id="email" type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" required className="h-12 rounded-xl pl-10"/></div></div>
                  <div className="space-y-2">
                    <div className="flex items-center justify-between"><Label htmlFor="password">Password</Label>{mode === 'login' && <button type="button" onClick={() => switchMode('forgot')} className="text-xs font-semibold text-emerald-700 hover:underline">Forgot password?</button>}</div>
                    <div className="relative"><LockKeyhole className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"/><Input id="password" type={showPassword ? 'text' : 'password'} autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} value={password} onChange={(event) => setPassword(event.target.value)} placeholder="At least 8 characters" required minLength={mode === 'signup' ? 8 : undefined} className="h-12 rounded-xl px-10"/><button type="button" onClick={() => setShowPassword((shown) => !shown)} className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-slate-400" aria-label={showPassword ? 'Hide password' : 'Show password'}>{showPassword ? <EyeOff className="h-4 w-4"/> : <Eye className="h-4 w-4"/>}</button></div>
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
                      className="h-11 w-full rounded-xl"
                    >
                      Verify email with code
                    </Button>
                  )}
                  <Button type="submit" disabled={loading} className="h-12 w-full rounded-xl bg-[#111C3A] text-sm font-semibold hover:bg-[#1B2948]">{loading ? 'Please wait...' : mode === 'login' ? 'Log in' : 'Create account'}</Button>
                </form>
              </>
            )}

            {mode === 'verify' && (
              <form onSubmit={handleVerifyOtp} className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="otp-code">6-digit verification code</Label>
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
                <Button type="submit" disabled={loading || otpCode.trim().length !== 6} className="h-12 w-full rounded-xl bg-[#111C3A]">
                  {loading ? 'Verifying...' : 'Verify email'}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={resending || resendCooldown > 0}
                  onClick={handleResendVerification}
                  className="h-11 w-full rounded-xl"
                >
                  {resending ? 'Sending...' : resendCooldown > 0 ? `Resend email in ${resendCooldown}s` : 'Resend verification email'}
                </Button>
              </form>
            )}

            {mode === 'forgot' && <form onSubmit={handleForgotPassword} className="space-y-4"><div className="space-y-2"><Label htmlFor="reset-email">Email address</Label><div className="relative"><Mail className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"/><Input id="reset-email" type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" required className="h-12 rounded-xl pl-10"/></div></div>{feedback}<Button type="submit" disabled={loading} className="h-12 w-full rounded-xl bg-[#111C3A]">{loading ? 'Sending...' : 'Send reset link'}</Button></form>}

            {mode === 'reset' && <form onSubmit={handlePasswordReset} className="space-y-4"><div className="space-y-2"><Label htmlFor="new-password">New password</Label><div className="relative"><LockKeyhole className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"/><Input id="new-password" type={showPassword ? 'text' : 'password'} autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="At least 8 characters" required minLength={8} className="h-12 rounded-xl px-10"/><button type="button" onClick={() => setShowPassword((shown) => !shown)} className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-slate-400" aria-label={showPassword ? 'Hide password' : 'Show password'}>{showPassword ? <EyeOff className="h-4 w-4"/> : <Eye className="h-4 w-4"/>}</button></div></div><div className="space-y-2"><Label htmlFor="confirm-password">Confirm password</Label><Input id="confirm-password" type={showPassword ? 'text' : 'password'} autoComplete="new-password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} placeholder="Repeat your password" required minLength={8} className="h-12 rounded-xl"/></div>{feedback}{recoveryReady && !canUpdatePassword && <Button type="button" variant="outline" onClick={() => { switchMode('forgot'); navigate('/login', { replace: true }) }} className="h-12 w-full rounded-xl">Request a new reset link</Button>}<Button type="submit" disabled={loading || !recoveryReady || !canUpdatePassword} className="h-12 w-full rounded-xl bg-[#111C3A]">{!recoveryReady ? 'Checking reset link...' : loading ? 'Updating...' : 'Update password'}</Button></form>}
          </section>
        </div>
      </main>
    </div>
  )
}
