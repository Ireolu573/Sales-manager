export const NATIVE_AUTH_SCHEME = 'com.stepan.salesmanager'
export const NATIVE_LOGIN_CALLBACK_URL = `${NATIVE_AUTH_SCHEME}://login-callback`
export const NATIVE_PASSWORD_RECOVERY_URL = `${NATIVE_AUTH_SCHEME}://password-recovery`

export function getAuthRedirectUrl(path: string, isNative: boolean, origin: string): string {
  if (!isNative) return `${origin}${path}`
  return path === '/reset-password' ? NATIVE_PASSWORD_RECOVERY_URL : NATIVE_LOGIN_CALLBACK_URL
}

export interface NativeAuthCallback {
  destination: '/login' | '/reset-password'
  code: string | null
  accessToken: string | null
  refreshToken: string | null
  error: string | null
}

export function parseNativeAuthCallback(rawUrl: string): NativeAuthCallback | null {
  let callback: URL
  try {
    callback = new URL(rawUrl)
  } catch {
    return null
  }

  if (callback.protocol !== `${NATIVE_AUTH_SCHEME}:`) return null

  const query = callback.searchParams
  const fragment = new URLSearchParams(callback.hash.slice(1))
  const isRecovery = callback.hostname === 'password-recovery' || query.get('type') === 'recovery' || fragment.get('type') === 'recovery'

  return {
    destination: isRecovery ? '/reset-password' : '/login',
    code: query.get('code'),
    accessToken: fragment.get('access_token') || query.get('access_token'),
    refreshToken: fragment.get('refresh_token') || query.get('refresh_token'),
    error: query.get('error_description') || fragment.get('error_description'),
  }
}