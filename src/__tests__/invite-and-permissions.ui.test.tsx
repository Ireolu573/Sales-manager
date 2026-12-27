// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { DEFAULT_COMPANY } from '@/lib/types'

const mockRpc = vi.fn()
const mockToast = vi.fn()

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    rpc: (...args: unknown[]) => mockRpc(...args),
    from: vi.fn(),
  },
}))

vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: mockToast }),
}))

const { default: OnboardingWizard } = await import('@/components/onboarding/OnboardingWizard')
const { StaffManagementTable } = await import('@/features/tenant/components/StaffManagementTable')

describe('OnboardingWizard join_business response handling', () => {
  beforeEach(() => {
    mockRpc.mockReset()
    mockToast.mockReset()
  })

  afterEach(() => {
    cleanup()
  })

  const renderJoinForm = (onComplete = vi.fn()) => {
    render(
      <OnboardingWizard
        userId="user-1"
        email="staff@example.com"
        tenantId={null}
        company={DEFAULT_COMPANY}
        onComplete={onComplete}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: /join existing/i }))
    const input = screen.getByPlaceholderText(/enter invite code from your admin/i)
    return { input, onComplete }
  }

  it('shows retry duration in minutes even when result.message is present', async () => {
    mockRpc.mockResolvedValueOnce({
      data: {
        ok: false,
        tenant_id: null,
        error_code: 'rate_limited',
        message: 'Too many invalid invite code attempts. Please try again later.',
        retry_after_seconds: 125,
      },
      error: null,
    })

    const { input, onComplete } = renderJoinForm()
    fireEvent.change(input, { target: { value: 'wrongcode' } })
    fireEvent.click(screen.getByRole('button', { name: /join business/i }))

    expect(await screen.findByText(/try again in about 3 minutes/i)).toBeInTheDocument()
    expect(onComplete).not.toHaveBeenCalled()
  })

  it('uses singular minute label when retry_after_seconds is 60 or less', async () => {
    mockRpc.mockResolvedValueOnce({
      data: {
        ok: false,
        tenant_id: null,
        error_code: 'rate_limited',
        message: 'Too many invalid invite code attempts. Please try again later.',
        retry_after_seconds: 45,
      },
      error: null,
    })

    const { input, onComplete } = renderJoinForm()
    fireEvent.change(input, { target: { value: 'wrongcode' } })
    fireEvent.click(screen.getByRole('button', { name: /join business/i }))

    expect(await screen.findByText(/try again in about 1 minute\./i)).toBeInTheDocument()
    expect(onComplete).not.toHaveBeenCalled()
  })

  it('falls back to result.message when rate_limited omits retry_after_seconds', async () => {
    mockRpc.mockResolvedValueOnce({
      data: {
        ok: false,
        tenant_id: null,
        error_code: 'rate_limited',
        message: 'Too many invalid invite code attempts. Please try again later.',
        retry_after_seconds: null,
      },
      error: null,
    })

    const { input, onComplete } = renderJoinForm()
    fireEvent.change(input, { target: { value: 'wrongcode' } })
    fireEvent.click(screen.getByRole('button', { name: /join business/i }))

    expect(await screen.findByText(/please try again later/i)).toBeInTheDocument()
    expect(onComplete).not.toHaveBeenCalled()
  })

  it('shows invalid code error and does not complete onboarding', async () => {
    mockRpc.mockResolvedValueOnce({
      data: {
        ok: false,
        tenant_id: null,
        error_code: 'invalid_code',
        message: 'Invalid invite code',
        retry_after_seconds: null,
      },
      error: null,
    })

    const { input, onComplete } = renderJoinForm()
    fireEvent.change(input, { target: { value: 'bad123' } })
    fireEvent.click(screen.getByRole('button', { name: /join business/i }))

    expect(await screen.findByText(/invalid invite code/i)).toBeInTheDocument()
    expect(onComplete).not.toHaveBeenCalled()
  })

  it('calls onComplete when join_business returns ok true', async () => {
    mockRpc.mockResolvedValueOnce({
      data: {
        ok: true,
        tenant_id: 'tenant-1',
        error_code: null,
        message: null,
        retry_after_seconds: null,
      },
      error: null,
    })

    const { input, onComplete } = renderJoinForm()
    fireEvent.change(input, { target: { value: 'goodcode1234' } })
    fireEvent.click(screen.getByRole('button', { name: /join business/i }))

    await waitFor(() => {
      expect(onComplete).toHaveBeenCalledTimes(1)
    })
  })
})

describe('StaffManagementTable partial permission updates', () => {
  beforeEach(() => {
    mockRpc.mockReset()
    mockToast.mockReset()
  })

  afterEach(() => {
    cleanup()
  })

  it('sends only the changed permission key when toggling a staff permission', async () => {
    mockRpc.mockResolvedValueOnce({ data: {}, error: null })
    const onStaffUpdated = vi.fn()

    render(
      <StaffManagementTable
        userId="admin-1"
        tenantId="tenant-1"
        inviteCode="abc123def456"
        onRegenerateCode={vi.fn()}
        onStaffUpdated={onStaffUpdated}
        staff={[
          {
            id: 'staff-1',
            email: 'worker@example.com',
            is_admin: false,
            permissions: {
              can_record_sales: true,
              can_view_history: true,
              can_view_stock: false,
              can_add_stock: false,
              can_view_analytics: true,
              can_manage_credit: false,
            },
          },
        ]}
      />,
    )

    fireEvent.click(screen.getByLabelText(/add stock/i))

    await waitFor(() => {
      expect(mockRpc).toHaveBeenCalledWith('update_staff_permissions', {
        p_target_user_id: 'staff-1',
        p_permissions: { can_add_stock: true },
      })
      expect(onStaffUpdated).toHaveBeenCalledTimes(1)
    })
  })

  it('normalizes malformed staff permissions and still sends only the toggled key', async () => {
    mockRpc.mockResolvedValueOnce({ data: {}, error: null })

    render(
      <StaffManagementTable
        userId="admin-1"
        tenantId="tenant-1"
        inviteCode="abc123def456"
        onRegenerateCode={vi.fn()}
        onStaffUpdated={vi.fn()}
        staff={[
          {
            id: 'staff-2',
            email: 'worker2@example.com',
            is_admin: false,
            permissions: 'corrupted' as unknown as null,
          },
        ]}
      />,
    )

    // DEFAULT_PERMS has can_record_sales = true, so toggling it sends false only.
    fireEvent.click(screen.getByLabelText(/record sales/i))

    await waitFor(() => {
      expect(mockRpc).toHaveBeenCalledWith('update_staff_permissions', {
        p_target_user_id: 'staff-2',
        p_permissions: { can_record_sales: false },
      })
    })
  })
})
