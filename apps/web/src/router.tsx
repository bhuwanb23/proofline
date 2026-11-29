import { Navigate, createBrowserRouter } from "react-router-dom";
import { AuthGuard } from "./components/layout/AuthGuard";
import { AuthScreen } from "./screens/AuthScreen";
import { DiagnosticsScreen } from "./screens/DiagnosticsScreen";
import { ExportScreen } from "./screens/ExportScreen";
import { HistoryScreen } from "./screens/HistoryScreen";
import { HomeScreen } from "./screens/HomeScreen";
import { VerifyScreen } from "./screens/VerifyScreen";

const guarded = (element: React.ReactNode) => <AuthGuard>{element}</AuthGuard>;

export const router = createBrowserRouter([
  { path: "/", element: guarded(<HomeScreen />) },
  { path: "/verify/:handoffId", element: guarded(<VerifyScreen />) },
  { path: "/export/:handoffId", element: guarded(<ExportScreen />) },
  { path: "/history", element: guarded(<HistoryScreen />) },
  { path: "/auth", element: <AuthScreen /> },
  { path: "/diagnostics", element: <DiagnosticsScreen /> },
  { path: "*", element: <Navigate to="/" replace /> },
]);
