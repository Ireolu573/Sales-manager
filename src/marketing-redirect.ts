import { supabase } from '@/integrations/supabase/client'

const APP_SHELL_PATH = /^\/(login|register|reset-password|app|owner)(\/|$)/
const SHELL_RECOVERY_VERSION = '2026-12-04-login-shell-v1'
const SHELL_RECOVERY_KEY = 'agriledger-app-shell-recovery'

// A stale service worker can serve this marketing document for /login.
// Unregister it and reload once so Vercel can return app.html for app routes.
async function recoverAppShellIfNeeded() {
  if (typeof window === 'undefined' || !APP_SHELL_PATH.test(window.location.pathname)) {
    return false
  }

  if (localStorage.getItem(SHELL_RECOVERY_KEY) === SHELL_RECOVERY_VERSION) {
    return false
  }

  localStorage.setItem(SHELL_RECOVERY_KEY, SHELL_RECOVERY_VERSION)

  try {
    if ('serviceWorker' in navigator) {
      const registrations = await navigator.serviceWorker.getRegistrations()
      await Promise.all(registrations.map((registration) => registration.unregister()))
    }
    if ('caches' in window) {
      const keys = await caches.keys()
      await Promise.all(keys.map((key) => caches.delete(key)))
    }
  } catch (error) {
    console.error('Failed.....Unable to clear stale application caches:', error)
  }

  window.location.reload()
  return true
}

// Keep the supplied marketing website public at "/". Only visitors with an
// active Supabase session should be sent straight into the application.
async function redirectSignedInVisitors() {
  if (await recoverAppShellIfNeeded()) return

  try {
    const { data, error } = await supabase.auth.getSession()

    if (error) throw error

    if (data.session?.user) {
      window.location.replace('/app')
      return
    }
  } catch (error) {
    // If session restoration fails, keep the public website accessible.
    console.error('Failed.....Unable to restore authentication session:', error)
  }

  document.documentElement.style.visibility = 'visible'
}

void redirectSignedInVisitors()
