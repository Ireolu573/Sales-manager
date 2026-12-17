import { QueryClient } from "@tanstack/react-query";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { createSyncStoragePersister } from "@tanstack/query-sync-storage-persister";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import OwnerDashboard from "@/pages/OwnerDashboard";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AuthProvider, useAuth } from "@/hooks/useAuth";
import AuthPage from "@/components/AuthPage";
import Index from "./pages/Index.tsx";
import NotFound from "./pages/NotFound.tsx";

export function AuthScreen() {
  const { company, user, loading, isPasswordRecovery } = useAuth()
  const location = useLocation()
  if (!loading && user) {
    if (isPasswordRecovery && location.pathname !== "/reset-password") {
      return <Navigate to="/reset-password" replace />
    }
    if (!isPasswordRecovery) {
      return <Navigate to="/app" replace />
    }
  }
  return <AuthPage company={company} />
}

export function AppGuard() {
  const { user, loading, isPasswordRecovery } = useAuth()

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-muted border-t-primary" />
      </div>
    )
  }

  if (!user) return <Navigate to="/login" replace />
  if (isPasswordRecovery) return <Navigate to="/reset-password" replace />
  return <Index />
}

export function OwnerGuard() {
  const { user, loading, isPasswordRecovery } = useAuth()

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-muted border-t-primary" />
      </div>
    )
  }

  if (!user) return <Navigate to="/login" replace />
  if (isPasswordRecovery) return <Navigate to="/reset-password" replace />
  return <OwnerDashboard />
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      gcTime: 1000 * 60 * 60 * 24,
      staleTime: 1000 * 60 * 5,
    },
  },
});

const localStoragePersister = createSyncStoragePersister({
  storage: window.localStorage,
});

export function clearTenantQueryCache() {
  queryClient.clear();
  try {
    window.localStorage.removeItem("REACT_QUERY_OFFLINE_CACHE");
  } catch {
    // Ignore storage errors
  }
}

const App = () => (
  <PersistQueryClientProvider
    client={queryClient}
    persistOptions={{ persister: localStoragePersister }}
  >
    <TooltipProvider>
      <AuthProvider>
        <Toaster />
        <Sonner />
        {/* future flags silence the React Router v6 → v7 upgrade warnings */}
        <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <Routes>
            <Route path="/" element={<AppGuard />} />
            <Route path="/app/*" element={<AppGuard />} />
            <Route path="/login" element={<AuthScreen />} />
            <Route path="/register" element={<AuthScreen />} />
            <Route path="/reset-password" element={<AuthScreen />} />
            <Route path="/owner" element={<OwnerGuard />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </BrowserRouter>
      </AuthProvider>
    </TooltipProvider>
  </PersistQueryClientProvider>
);

export default App;
