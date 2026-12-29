import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider } from './components/auth/AuthContext';
import { RestaurantProvider } from './components/restaurant/RestaurantContext';
import RequireRestaurant from './components/restaurant/RequireRestaurant';
import Login from './pages/Login';
import Signup from './pages/Signup';
import ForgotPassword from './pages/ForgotPassword';
import ResetPassword from './pages/ResetPassword';
import Onboarding from './pages/Onboarding';
import Dashboard from './pages/Dashboard';
import AIAssistant from './pages/AIAssistant';
import Marketing from './pages/Marketing';
import Integrations from './pages/Integrations';
import AlertsPage from './pages/AlertsPage';
import Analytics from './pages/Analytics';
import Margins from './pages/Margins';
import SyncHealth from './pages/SyncHealth';
import Advisor from './pages/Advisor';
import Settings from './pages/Settings';
import Sidebar from './components/Sidebar';
import Topbar from './components/Topbar';
import AlertsBanner from './components/AlertsBanner';
import Landing from './pages/Landing';
import Demo from './pages/Demo';
import DemoBanner from './components/DemoBanner';
import ProtectedRoute from './components/auth/ProtectedRoute';
import { useAuth } from './components/auth/AuthContext';

const AppLayout = ({ children }: { children: React.ReactNode }) => (
  <ProtectedRoute>
    <RequireRestaurant>
      <div className="flex flex-col md:flex-row min-h-screen bg-canvas text-ink">
        {/* Skip link: first focusable element, hidden until focused, so keyboard
            users can jump past the nav straight to page content. */}
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:px-4 focus:py-2 focus:rounded-md focus:bg-navy-700 focus:text-white focus:text-sm focus:font-semibold"
        >
          Skip to content
        </a>
        <Sidebar />
        <div className="flex-1 flex flex-col min-w-0">
          <DemoBanner />
          <Topbar />
          <main id="main-content" tabIndex={-1} className="flex-1 overflow-auto px-4 pt-5 pb-8 md:px-8 md:pt-8 md:pb-10 focus:outline-none">
            <div className="max-w-[1240px] mx-auto">
              <AlertsBanner />
              {children}
            </div>
          </main>
        </div>
      </div>
    </RequireRestaurant>
  </ProtectedRoute>
);

const SmartHome = () => {
  const { user, loading } = useAuth();
  if (loading) return <div className="p-8 text-sm text-ink-3">Loading…</div>;
  if (!user) return <Landing />;
  return <AppLayout><Dashboard /></AppLayout>;
};

function App() {
  return (
    <AuthProvider>
      <RestaurantProvider>
        <Router>
          <Routes>
            <Route path="/" element={<SmartHome />} />
            <Route path="/welcome" element={<Navigate to="/" replace />} />
            <Route path="/dashboard" element={<Navigate to="/" replace />} />
            <Route path="/demo" element={<Demo />} />
            <Route path="/login" element={<Login />} />
            <Route path="/signup" element={<Signup />} />
            <Route path="/forgot-password" element={<ForgotPassword />} />
            <Route path="/reset-password" element={<ResetPassword />} />
            <Route path="/onboarding" element={<ProtectedRoute><Onboarding /></ProtectedRoute>} />
            <Route path="/ai" element={<AppLayout><AIAssistant /></AppLayout>} />
            <Route path="/insights" element={<Navigate to="/ai" replace />} />
            <Route path="/chat" element={<Navigate to="/ai" replace />} />
            <Route path="/marketing" element={<AppLayout><Marketing /></AppLayout>} />
            <Route path="/integrations" element={<AppLayout><Integrations /></AppLayout>} />
            <Route path="/alerts" element={<AppLayout><AlertsPage /></AppLayout>} />
            <Route path="/analytics" element={<AppLayout><Analytics /></AppLayout>} />
            <Route path="/margins" element={<AppLayout><Margins /></AppLayout>} />
            {/* Channel Margins is now the second tab of /margins. */}
            <Route path="/channel-margins" element={<Navigate to="/margins" replace />} />
            <Route path="/sync-health" element={<AppLayout><SyncHealth /></AppLayout>} />
            <Route path="/advisor" element={<AppLayout><Advisor /></AppLayout>} />
            <Route path="/settings" element={<AppLayout><Settings /></AppLayout>} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Router>
      </RestaurantProvider>
    </AuthProvider>
  );
}

export default App;