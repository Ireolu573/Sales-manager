import { describe, expect, it } from 'vitest'
import {
  getAuthRedirectUrl,
  NATIVE_LOGIN_CALLBACK_URL,
  NATIVE_PASSWORD_RECOVERY_URL,
  parseNativeAuthCallback,
} from '@/lib/auth-redirects'

describe('authentication redirects', () => {
  it('uses the web route for browser recovery and signup callbacks', () => {
    expect(getAuthRedirectUrl('/reset-password', false, 'https://app.example')).toBe('https://app.example/reset-password')
    expect(getAuthRedirectUrl('/app', false, 'https://app.example')).toBe('https://app.example/app')
  })

  it('uses distinct native sign-in and recovery destinations', () => {
    expect(getAuthRedirectUrl('/app', true, 'https://ignored.example')).toBe(NATIVE_LOGIN_CALLBACK_URL)
    expect(getAuthRedirectUrl('/reset-password', true, 'https://ignored.example')).toBe(NATIVE_PASSWORD_RECOVERY_URL)
  })

  it('parses native PKCE password recovery callbacks', () => {
    expect(parseNativeAuthCallback('com.stepan.salesmanager://password-recovery?code=one-time-code')).toEqual({
      destination: '/reset-password',
      code: 'one-time-code',
      accessToken: null,
      refreshToken: null,
      error: null,
    })
  })

  it('parses legacy token callbacks and provider errors', () => {
    expect(parseNativeAuthCallback('com.stepan.salesmanager://login-callback#access_token=access&refresh_token=refresh&type=recovery')?.destination).toBe('/reset-password')
    expect(parseNativeAuthCallback('com.stepan.salesmanager://login-callback?error_description=Access+denied')?.error).toBe('Access denied')
  })

  it('rejects unrelated callback URLs', () => {
    expect(parseNativeAuthCallback('https://example.com/callback')).toBeNull()
    expect(parseNativeAuthCallback('not a url')).toBeNull()
  })
})
