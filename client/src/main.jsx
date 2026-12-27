import { createBrowserRouter, RouterProvider } from "react-router-dom";
import { createRoot } from "react-dom/client";
import { Toaster } from "react-hot-toast";
import { Analytics } from "@vercel/analytics/react";
import { SpeedInsights } from "@vercel/speed-insights/react";
import { AuthProvider } from "./context/AuthProvider";
import { InterviewProvider } from "./context/InterviewProvider";
import { GoogleOAuthProvider } from "@react-oauth/google";
import "./index.css";
import App from "./App.jsx";

const GOOGLE_CLIENT_ID =
  import.meta.env.VITE_GOOGLE_CLIENT_ID || "YOUR_GOOGLE_CLIENT_ID";

import RouteError from "./components/RouteError";

const router = createBrowserRouter([
  {
    path: "*",
    element: <App />,
    errorElement: <RouteError />,
  },
]);

createRoot(document.getElementById("root")).render(
  <GoogleOAuthProvider clientId={GOOGLE_CLIENT_ID}>
    <AuthProvider>
      <InterviewProvider>
        <Toaster
          position="top-center"
          toastOptions={{
            duration: 3000,
            style: {
              background: "#18181b",
              color: "#fff",
              fontSize: "14px",
              borderRadius: "8px",
              padding: "10px 16px",
            },
          }}
        />
        <RouterProvider router={router} />
        <Analytics />
        <SpeedInsights />
      </InterviewProvider>
    </AuthProvider>
  </GoogleOAuthProvider>,
);
