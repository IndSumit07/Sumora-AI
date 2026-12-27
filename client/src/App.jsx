import { lazy, Suspense, useEffect } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { useAuth } from "./context/AuthContext";
import Lenis from "lenis";
import ServerWakeOverlay from "./components/ServerWakeOverlay";

const HomePage = lazy(() => import("./pages/HomePage"));
import PracticeRoute from "./components/dashboard/PracticeRoute";
import SeoManager from "./components/SeoManager";

const LoginPage = lazy(() => import("./pages/LoginPage"));
const RegisterPage = lazy(() => import("./pages/RegisterPage"));
const VerifyOtpPage = lazy(() => import("./pages/VerifyOtpPage"));
const ForgotPasswordPage = lazy(() => import("./pages/ForgotPasswordPage"));
const ResetPasswordPage = lazy(() => import("./pages/ResetPasswordPage"));
const DashboardPage = lazy(() => import("./pages/DashboardPage"));
const DashboardHome = lazy(() => import("./components/dashboard/DashboardHome"));
const InterviewView = lazy(() => import("./components/dashboard/interview/InterviewView"));
const AnalyzeView = lazy(() => import("./components/dashboard/analyze/AnalyzeView"));
const PrepareView = lazy(() => import("./components/dashboard/prepare/PrepareView"));
const CodingInterviewView = lazy(() => import("./components/dashboard/coding/CodingInterviewView"));
const BillingView = lazy(() => import("./components/dashboard/billing/BillingView"));
const CoachView = lazy(() => import("./components/dashboard/CoachView"));
const StatsView = lazy(() => import("./components/dashboard/views/StatsView"));

const ProtectedRoute = ({ children }) => {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <span className="h-6 w-6 animate-spin rounded-full border-2 border-[#ea580c] border-t-transparent" />
      </div>
    );
  }
  if (!user) return <Navigate to="/login" replace />;
  return children;
};

const PublicRoute = ({ children }) => {
  const { user, loading } = useAuth();
  if (loading) return null;
  if (user) return <Navigate to="/dashboard" replace />;
  return children;
};

const App = () => {
  const location = useLocation();

  useEffect(() => {
    if (location.pathname !== "/") return undefined;

    const lenis = new Lenis({
      duration: 1.05,
      easing: (t) => 1 - Math.pow(1 - t, 3),
      wheelMultiplier: 0.95,
      touchMultiplier: 1.1,
      smoothTouch: false,
    });

    let rafId = 0;
    const raf = (time) => {
      lenis.raf(time);
      rafId = requestAnimationFrame(raf);
    };

    rafId = requestAnimationFrame(raf);

    return () => {
      cancelAnimationFrame(rafId);
      lenis.destroy();
    };
  }, [location.pathname]);

  return (
    <>
      <SeoManager />
      <ServerWakeOverlay />
      <Suspense fallback={null}>
      <Routes>
        {/* Public */}
        <Route path="/" element={<HomePage />} />
        <Route
          path="/login"
          element={
            <PublicRoute>
              <LoginPage />
            </PublicRoute>
          }
        />
        <Route
          path="/register"
          element={
            <PublicRoute>
              <RegisterPage />
            </PublicRoute>
          }
        />
        <Route path="/verify-otp" element={<VerifyOtpPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />

        {/* Dashboard (protected) */}
        <Route
          path="/dashboard"
          element={
            <ProtectedRoute>
              <DashboardPage />
            </ProtectedRoute>
          }
        >
          <Route index element={<DashboardHome />} />
          <Route path="coach/:id?" element={<CoachView />} />
          <Route path="interview" element={<PracticeRoute screen={InterviewView} />} />
          <Route path="coding" element={<CodingInterviewView />} />
          <Route path="analyze" element={<AnalyzeView />} />
          <Route path="prepare" element={<PracticeRoute screen={PrepareView} />} />
          <Route path="stats" element={<StatsView />} />
          <Route path="billing" element={<BillingView />} />
        </Route>

        {/* Fallback */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      </Suspense>
    </>
  );
};

export default App;
