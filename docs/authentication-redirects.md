# Authentication redirect configuration

The web client uses PKCE redirects. Keep the Supabase Auth URL allowlist aligned with these destinations:

- Local Vite: `http://localhost:8080/**` and `http://127.0.0.1:8080/**`
- Local preview: `http://localhost:4173/**` and `http://127.0.0.1:4173/**`
- Production web: `https://sales-manager-rust.vercel.app/**`
- Android sign-in and signup: `com.stepan.salesmanager://login-callback`
- Android password recovery: `com.stepan.salesmanager://password-recovery`

The native scheme must match `capacitor.config.ts`, the Android `applicationId` and `namespace` in `android/app/build.gradle`, the intent filters in `AndroidManifest.xml`, and the URL constants in `src/lib/auth-redirects.ts`.

## Supabase Dashboard setup

In **Authentication > URL Configuration**, set the production Site URL to `https://sales-manager-rust.vercel.app` and add the production, local-development, and native URLs above to the Redirect URLs list. Apply the same URLs to any other deployed Vercel domain used for authentication.

For Google sign-in, enable the Google provider under **Authentication > Providers** and configure the Google OAuth client to return to the Supabase project's `/auth/v1/callback` endpoint. The app then redirects from Supabase to the web `/app` route or the Android `login-callback` URI. Google provider credentials are intentionally not stored in this repository.

The checked-in `supabase/config.toml` configures the local project only. Production Auth URL allowlists and Google provider credentials must be configured in the Supabase Dashboard; no production settings or secrets are changed by this repository.

## Local email verification and Mailpit testing

- Local Supabase captures outgoing auth emails in Mailpit at `http://127.0.0.1:54324` (`[local_smtp]` in `supabase/config.toml`).
- `supabase/config.toml` sets `enable_confirmations = false` by default. To test signup email verification and 6-digit OTP locally, temporarily set `enable_confirmations = true` under `[auth.email]` and restart local Supabase.
- Ensure the Supabase email template includes `{{ .Token }}` alongside `{{ .ConfirmationURL }}` if you want users to enter the 6-digit OTP code on the verification screen (recommended on Android when email links open in an external browser).
