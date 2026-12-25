// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act, cleanup } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { DEFAULT_COMPANY } from '@/lib/types'

let authCallback: ((event: string, session: unknown) => void) | null = null

const mockGetSession = vi.fn(async (): Promise<{ data: { session: { user: { id: string } } | null }; error: null }> => ({
  data: { session: null },
  error: null,
}))

const mockGetUser = vi.fn(async () => ({
  data: { user: null },
  error: null,
}))

const mockUpdateUser = vi.fn(async () => ({
  data: { user: null },
  error: null,
}))

const mockSignUp = vi.fn(async () => ({
  data: { user: { id: 'u-new' }, session: null },
  error: null as { message: string } | null,
}))

const mockSignInWithPassword = vi.fn(async () => ({
  data: { session: null },
  error: null as { message: string } | null,
}))

const mockVerifyOtp = vi.fn(async () => ({
  data: { session: { user: { id: 'u-new' } } },
  error: null as { message: string } | null,
}))

const mockResend = vi.fn(async () => ({
  error: null as { message: string; status?: number } | null,
}))

const mockExchangeCode = vi.fn(async () => ({
  data: { session: null },
  error: null,
}))

const mockGetLaunchUrl = vi.fn(async () => null as { url: string } | null)

const mockAddListener = vi.fn(
  async (_event: string, _cb: (event: { url: string }) => Promise<void>) => ({
    remove: vi.fn(async () => undefined),
  }),
)

let isNative = false

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => isNative,
  },
}))

vi.mock('@capacitor/app', () => ({
  App: {
    getLaunchUrl: () => mockGetLaunchUrl(),
    addListener: mockAddListener,
  },
}))

vi.mock('@capacitor/browser', () => ({
  Browser: {
    open: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    addListener: vi.fn(async () => ({
      remove: vi.fn(async () => undefined),
    })),
  },
}))

const mockFrom = vi.fn(() => ({
  select: vi.fn(() => ({
    eq: vi.fn(() => ({
      single: vi.fn(async () => ({
        data: null,
        error: { code: 'PGRST116' },
      })),
      maybeSingle: vi.fn(async () => ({
        data: null,
        error: null,
      })),
    })),
  })),
}))

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    auth: {
      onAuthStateChange: vi.fn(
        (cb: (event: string, session: unknown) => void) => {
          authCallback = cb
          return {
            data: {
              subscription: {
                unsubscribe: vi.fn(),
              },
            },
          }
        },
      ),
      getSession: () => mockGetSession(),
      getUser: () => mockGetUser(),
      updateUser: mockUpdateUser,
      signUp: mockSignUp,
      signInWithPassword: mockSignInWithPassword,
      verifyOtp: mockVerifyOtp,
      resend: mockResend,
      exchangeCodeForSession: mockExchangeCode,
      signOut: vi.fn(async () => ({ error: null })),
    },
    from: mockFrom,
  },
}))

vi.mock('@/pages/Index.tsx', () => ({
  default: () => <div>Dashboard Home</div>,
}))

vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)

const { AuthProvider, useAuth } = await import('@/hooks/useAuth')
const { default: AuthPage } = await import('@/components/AuthPage')
const { clearTenantQueryCache, AppGuard, AuthScreen } = await import('@/App')

function AuthProbe() {
  const { user, company, isPasswordRecovery, tenantId } = useAuth()

  return (
    <div>
      <span data-testid="user">{user?.id || 'none'}</span>
      <span data-testid="company">{company.company_name}</span>
      <span data-testid="recovery">{String(isPasswordRecovery)}</span>
      <span data-testid="tenant">{tenantId || 'none'}</span>
    </div>
  )
}

describe('Phase 1 authentication flows', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authCallback = null
    isNative = false
    window.localStorage.clear()
    window.sessionStorage.clear()
    window.history.replaceState({}, '', '/')
  })

  afterEach(() => {
    cleanup()
  })

  it('preserves recovery state across SIGNED_IN and resets company and offline cache on SIGNED_OUT', async () => {
    window.localStorage.setItem(
      'agriledger-offline-profile-u1',
      JSON.stringify({ tenantId: 't1' }),
    )

    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    )

    act(() => {
      authCallback?.('PASSWORD_RECOVERY', { user: { id: 'u1' } })
    })

    expect(screen.getByTestId('recovery').textContent).toBe('true')

    act(() => {
      authCallback?.('SIGNED_IN', { user: { id: 'u1' } })
    })

    expect(screen.getByTestId('recovery').textContent).toBe('true')

    act(() => {
      authCallback?.('SIGNED_OUT', null)
    })

    expect(screen.getByTestId('recovery').textContent).toBe('false')
    expect(screen.getByTestId('company').textContent).toBe(
      DEFAULT_COMPANY.company_name,
    )
    expect(
      window.localStorage.getItem('agriledger-offline-profile-u1'),
    ).toBeNull()
  })

  it('handles cold-start native deep link via App.getLaunchUrl()', async () => {
    isNative = true

    mockGetLaunchUrl.mockResolvedValueOnce({
      url: 'com.stepan.salesmanager://password-recovery?code=pkce-code',
    })

    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    )

    act(() => {
      authCallback?.('INITIAL_SESSION', null)
    })

    expect(screen.getByTestId('recovery').textContent).toBe('false')

    act(() => {
      authCallback?.('PASSWORD_RECOVERY', { user: { id: 'u1' } })
    })

    expect(screen.getByTestId('recovery').textContent).toBe('true')
  })

  it('preserves pending recovery when INITIAL_SESSION has no session', () => {
    window.localStorage.setItem(
      'agriledger-password-recovery',
      'true',
    )

    window.history.replaceState(
      {},
      '',
      '/reset-password?code=pending-code',
    )

    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    )

    expect(screen.getByTestId('recovery').textContent).toBe('true')

    act(() => {
      authCallback?.('INITIAL_SESSION', null)
    })

    expect(screen.getByTestId('recovery').textContent).toBe('true')

    expect(
      window.localStorage.getItem('agriledger-password-recovery'),
    ).toBe('true')
  })

  it('updates password on /reset-password without flashing an invalid-link error', async () => {
    mockGetSession.mockResolvedValue({
      data: { session: { user: { id: 'u1' } } as any },
      error: null,
    })

    mockUpdateUser.mockResolvedValue({
      data: { user: { id: 'u1' } as any },
      error: null,
    })

    render(
      <MemoryRouter initialEntries={['/reset-password']}>
        <AuthProvider>
          <Routes>
            <Route
              path="/reset-password"
              element={<AuthPage company={DEFAULT_COMPANY} />}
            />
            <Route path="/app" element={<div>App Home</div>} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    )

    act(() => {
      authCallback?.('PASSWORD_RECOVERY', { user: { id: 'u1' } })
    })

    await waitFor(() => {
      expect(
        (
          screen.getByRole('button', {
            name: 'Update password',
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false)
    })

    fireEvent.change(screen.getByLabelText('New password'), {
      target: { value: 'newpassword123' },
    })

    fireEvent.change(screen.getByLabelText('Confirm password'), {
      target: { value: 'newpassword123' },
    })

    fireEvent.click(
      screen.getByRole('button', { name: 'Update password' }),
    )

    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain(
        'Password updated successfully',
      )
    })

    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('clears persisted React Query cache on sign-out cleanup', () => {
    window.localStorage.setItem(
      'REACT_QUERY_OFFLINE_CACHE',
      '{"queries":[]}',
    )

    clearTenantQueryCache()

    expect(
      window.localStorage.getItem('REACT_QUERY_OFFLINE_CACHE'),
    ).toBeNull()
  })

  it('deduplicates identical native callback URLs across getLaunchUrl and appUrlOpen', async () => {
    isNative = true

    let appUrlListener: ((event: { url: string }) => Promise<void>) | null =
      null

    mockAddListener.mockImplementationOnce(
      async (
        _event: string,
        cb: (event: { url: string }) => Promise<void>,
      ) => {
        appUrlListener = cb

        return {
          remove: vi.fn(async () => undefined),
        }
      },
    )

    const launchUrl =
      'com.stepan.salesmanager://login-callback?code=one-time-pkce'

    mockGetLaunchUrl.mockResolvedValueOnce({ url: launchUrl })

    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    )

    await waitFor(() => {
      expect(mockExchangeCode).toHaveBeenCalledTimes(1)
    })

    await act(async () => {
      await appUrlListener?.({ url: launchUrl })
    })

    expect(mockExchangeCode).toHaveBeenCalledTimes(1)
  })

  it('falls back to cached offline profile when navigator.onLine is true and Supabase is unreachable', async () => {
    window.localStorage.setItem(
      'agriledger-offline-profile-u-net',
      JSON.stringify({
        tenantId: 'tenant-cached',
        isAdmin: true,
        permissions: { can_record_sales: true },
        company: {
          ...DEFAULT_COMPANY,
          company_name: 'Cached Farm Shop',
        },
      }),
    )

    mockFrom.mockImplementationOnce(() => {
      throw new TypeError('Failed to fetch')
    })

    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    )

    act(() => {
      authCallback?.('SIGNED_IN', { user: { id: 'u-net' } })
    })

    await waitFor(() => {
      expect(screen.getByTestId('tenant').textContent).toBe(
        'tenant-cached',
      )
    })

    expect(screen.getByTestId('company').textContent).toBe(
      'Cached Farm Shop',
    )
  })

  it('locks active recovery sessions out of /app and /login until password reset completes', async () => {
    render(
      <MemoryRouter initialEntries={['/app']}>
        <AuthProvider>
          <Routes>
            <Route path="/app" element={<AppGuard />} />
            <Route path="/login" element={<AuthScreen />} />
            <Route
              path="/reset-password"
              element={<div>Reset Password Screen</div>}
            />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    )

    act(() => {
      authCallback?.('PASSWORD_RECOVERY', { user: { id: 'u1' } })
    })

    await waitFor(() => {
      expect(screen.getByText('Reset Password Screen')).toBeTruthy()
    })
  })

  it('transitions signup without session to verify mode, verifies 6-digit OTP, and handles rate-limited resend', async () => {
    render(
      <MemoryRouter initialEntries={['/register']}>
        <AuthProvider>
          <Routes>
            <Route
              path="/register"
              element={<AuthPage company={DEFAULT_COMPANY} />}
            />
            <Route path="/app" element={<div>App Home</div>} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Sign up' }))

    fireEvent.change(screen.getByLabelText('Email address'), {
      target: { value: 'farmer@example.com' },
    })

    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'strongpass1' },
    })

    fireEvent.click(
      screen.getByRole('button', { name: 'Create account' }),
    )

    await waitFor(() => {
      expect(screen.getByText('Verify your email')).toBeTruthy()
    })

    expect(
      screen.getByRole('button', { name: /Resend email in 60s/i }),
    ).toBeTruthy()

    mockVerifyOtp.mockResolvedValueOnce({
      data: { session: null as any },
      error: { message: 'Token has expired or is invalid' },
    })

    const otpInput = document.getElementById(
      'otp-code',
    ) as HTMLInputElement

    fireEvent.change(otpInput, {
      target: { value: '123456' },
    })

    fireEvent.click(
      screen.getByRole('button', { name: 'Verify email' }),
    )

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain(
        'invalid, expired, or already used',
      )
    })

    mockVerifyOtp.mockResolvedValueOnce({
      data: { session: { user: { id: 'u-new' } } },
      error: null,
    })

    fireEvent.click(
      screen.getByRole('button', { name: 'Verify email' }),
    )

    await waitFor(() => {
      expect(mockVerifyOtp).toHaveBeenLastCalledWith({
        email: 'farmer@example.com',
        token: '123456',
        type: 'signup',
      })

      expect(screen.getByText('App Home')).toBeTruthy()
    })
  })

  it('offers verification shortcut on unverified login and displays callback error_description', async () => {
    mockSignInWithPassword.mockResolvedValueOnce({
      data: { session: null },
      error: { message: 'Email not confirmed' },
    })

    render(
      <MemoryRouter
        initialEntries={['/login?error_description=Email+link+expired']}
      >
        <AuthProvider>
          <Routes>
            <Route
              path="/login"
              element={<AuthPage company={DEFAULT_COMPANY} />}
            />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    )

    expect(screen.getByRole('alert').textContent).toContain(
      'Email link expired',
    )

    fireEvent.change(screen.getByLabelText('Email address'), {
      target: { value: 'unverified@example.com' },
    })

    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'strongpass1' },
    })

    const loginButtons = screen.getAllByRole('button', {
      name: 'Log in',
    })

    fireEvent.click(loginButtons[loginButtons.length - 1])

    await waitFor(() => {
      expect(
        screen.getByRole('button', {
          name: 'Verify email with code',
        }),
      ).toBeTruthy()
    })
  })

  it('activates recovery mode on PKCE SIGNED_IN at /reset-password?code=... and not on /login', async () => {
    window.history.replaceState({}, '', '/reset-password?code=pkce-recovery-code')
    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    )

    await act(async () => {
      authCallback?.('SIGNED_IN', { user: { id: 'u1' } })
    })

    await waitFor(() => {
      expect(screen.getByTestId('recovery').textContent).toBe('true')
    })
    expect(window.localStorage.getItem('agriledger-password-recovery')).toBeTruthy()

    await act(async () => {
      authCallback?.('SIGNED_OUT', null)
    })
    window.history.replaceState({}, '', '/login')

    await act(async () => {
      authCallback?.('SIGNED_IN', { user: { id: 'u1' } })
    })

    await waitFor(() => {
      expect(screen.getByTestId('recovery').textContent).toBe('false')
    })
  })

  it('clears recovery state and signs out locally when clicking Back to login during active recovery', async () => {
    window.history.replaceState({}, '', '/reset-password?code=pkce-recovery-code')
    mockGetSession.mockResolvedValue({
      data: { session: { user: { id: 'u1' } } },
      error: null,
    })

    render(
      <MemoryRouter initialEntries={['/reset-password?code=pkce-recovery-code']}>
        <AuthProvider>
          <Routes>
            <Route path="/reset-password" element={<AuthScreen />} />
            <Route path="/login" element={<AuthScreen />} />
            <Route path="/app" element={<div>App Home</div>} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    )

    await act(async () => {
      authCallback?.('SIGNED_IN', { user: { id: 'u1' } })
    })

    fireEvent.click(screen.getByRole('button', { name: /Back to login/i }))

    await act(async () => {
      authCallback?.('SIGNED_OUT', null)
    })

    await waitFor(() => {
      expect(screen.queryByText('App Home')).toBeNull()
      expect(screen.getAllByRole('button', { name: 'Log in' }).length).toBeGreaterThan(0)
    })
    expect(window.localStorage.getItem('agriledger-password-recovery')).toBeNull()
  })

  it('redirects normal authenticated users away from /reset-password to /app', async () => {
    window.history.replaceState({}, '', '/reset-password')
    render(
      <MemoryRouter initialEntries={['/reset-password']}>
        <AuthProvider>
          <Routes>
            <Route path="/reset-password" element={<AuthScreen />} />
            <Route path="/app" element={<div>App Home</div>} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    )

    await act(async () => {
      authCallback?.('SIGNED_IN', { user: { id: 'u1' } })
    })

    await waitFor(() => {
      expect(screen.getByText('App Home')).toBeTruthy()
    })
  })

  it('keeps Tab A out of /app when Tab B starts recovery, then allows /app after Tab B completes recovery', async () => {
    window.history.replaceState({}, '', '/login')
    render(
      <MemoryRouter initialEntries={['/login']}>
        <AuthProvider>
          <Routes>
            <Route path="/login" element={<AuthScreen />} />
            <Route path="/reset-password" element={<AuthScreen />} />
            <Route path="/app" element={<div>App Home</div>} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    )

    // Tab B completes recovery callback and sets shared recovery flag
    window.localStorage.setItem('agriledger-password-recovery', String(Date.now()))
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'agriledger-password-recovery' }))
      authCallback?.('SIGNED_IN', { user: { id: 'u1' } })
    })

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Update password' })).toBeTruthy()
    })
    expect(screen.queryByText('App Home')).toBeNull()

    // Tab B completes password update and clears shared recovery flag
    window.localStorage.removeItem('agriledger-password-recovery')
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'agriledger-password-recovery' }))
    })

    await waitFor(() => {
      expect(screen.getByText('App Home')).toBeTruthy()
    })
  })

  it('clears expired localStorage recovery flags so normal login is not blocked', async () => {
    window.localStorage.setItem('agriledger-password-recovery', String(Date.now() - 31 * 60 * 1000))
    window.history.replaceState({}, '', '/login')
    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    )

    await act(async () => {
      authCallback?.('SIGNED_IN', { user: { id: 'u1' } })
    })

    await waitFor(() => {
      expect(screen.getByTestId('recovery').textContent).toBe('false')
    })
    expect(window.localStorage.getItem('agriledger-password-recovery')).toBeNull()
  })
})
