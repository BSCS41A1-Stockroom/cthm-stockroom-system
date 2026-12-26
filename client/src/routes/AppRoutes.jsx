import { useEffect } from "react";
import { Navigate, Routes, Route } from "react-router-dom";

// =========================================================
// LAYOUTS
// =========================================================
import StudentLayout from "../layouts/StudentLayout";
import ProfessorLayout from "../layouts/ProfessorLayout";
import AdminLayout from "../layouts/AdminLayout";

import Login from "../pages/Login";
import ProtectedRoute from "../auth/ProtectedRoute";
import { useAuth } from "../auth/useAuth";
import { lazyPage, preloadPages } from "./lazyPage";
import { stylesAhead } from "../styles/portalStyles";

// Each page is its own download. Its address must also be listed in pageFiles.js. Sign-in stays in the first one because most visits start there.
const Home = lazyPage(() => import("../pages/student/Home"));
const Borrowing = lazyPage(() => import("../pages/student/Borrowing"));
const Calendar = lazyPage(() => import("../pages/student/Calendar"));
const MyRequests = lazyPage(() => import("../pages/student/MyRequests"));
const Accountability = lazyPage(() => import("../pages/Accountability"));
const ProfessorDashboard = lazyPage(() => import("../pages/professor/Dashboard"));
const ProfessorQRScanner = lazyPage(() => import("../pages/professor/QRScanner"));
const ProfessorCalendar = lazyPage(() => import("../pages/professor/Calendar"));
const ProfessorPendingRequests = lazyPage(() => import("../pages/professor/PendingRequests"));
const Dashboard = lazyPage(() => import("../pages/admin/Dashboard"));
const Inventory = lazyPage(() => import("../pages/admin/Inventory"));
const Requests = lazyPage(() => import("../pages/admin/Requests"));
const AdminCalendar = lazyPage(() => import("../pages/admin/Calendar"));
const Reports = lazyPage(() => import("../pages/admin/Reports"));
const AuditLogs = lazyPage(() => import("../pages/admin/AuditLogs"));
const Users = lazyPage(() => import("../pages/admin/Users"));
const ScanQr = lazyPage(() => import("../pages/admin/ScanQr"));
const AuthorizationReview = lazyPage(() => import("../pages/admin/AuthorizationReview"));
const MobileQrScanner = lazyPage(() => import("../pages/admin/MobileQrScanner"));
const SetPassword = lazyPage(() => import("../pages/SetPassword"));
const VerifyReceipt = lazyPage(() => import("../pages/VerifyReceipt"));
const Reservations = lazyPage(() => import("../pages/Reservations"));
const RoomReservations = lazyPage(() => import("../pages/admin/RoomReservations"));
const ProfileSecurity = lazyPage(() => import("../pages/ProfileSecurity"));

// Fetched in the background after sign-in, so moving between pages stays instant.
const PORTAL_PAGES = {
    student: [Home, Borrowing, Calendar, MyRequests, Reservations, Accountability, ProfileSecurity],
    professor: [ProfessorDashboard, ProfessorQRScanner, ProfessorCalendar, ProfessorPendingRequests, Reservations, AuthorizationReview, ProfileSecurity],
    staff: [Dashboard, Requests, Inventory, AdminCalendar, ScanQr, Accountability, Reports, ProfileSecurity],
    department_head: [Requests, Reports, ProfileSecurity],
    lab_custodian: [RoomReservations, AdminCalendar, ProfileSecurity],
    admin: [Dashboard, Requests, Inventory, AdminCalendar, ScanQr, Accountability, Reports, RoomReservations, AuditLogs, Users, ProfileSecurity],
};

// Most people who sign in are students, so their first page arrives while they type.
const SIGN_IN_AHEAD = [stylesAhead("student"), Home];

export default function AppRoutes() {
    const { user, profile, loading } = useAuth();
    const role = profile?.role;
    const signedOut = !loading && !user;

    useEffect(() => preloadPages(signedOut ? SIGN_IN_AHEAD : PORTAL_PAGES[role]), [role, signedOut]);

    return (
        <Routes>

            {/* =================================================
                PUBLIC ROUTES
            ================================================= */}

            <Route
                path="/login"
                element={<Login />}
            />

            <Route
                path="/set-password"
                element={<SetPassword />}
            />

            <Route
                path="/verify-receipt"
                element={<VerifyReceipt />}
            />

            <Route
                path="/verify-receipt/:code"
                element={<VerifyReceipt />}
            />


            {/* =================================================
                STUDENT PORTAL
            ================================================= */}

            <Route
                element={
                    <ProtectedRoute
                        roles={["student"]}
                    />
                }
            >
                <Route element={<StudentLayout />}>

                    <Route
                        path="/"
                        element={<Home />}
                    />

                    <Route
                        path="/borrowing"
                        element={<Borrowing />}
                    />

                    <Route
                        path="/calendar"
                        element={<Calendar />}
                    />

                    <Route
                        path="/my-requests"
                        element={<MyRequests />}
                    />

                    <Route path="/reservations" element={<Reservations />} />
                    <Route path="/student/profile" element={<ProfileSecurity />} />
                    <Route path="/my-qr" element={<Navigate to="/student/profile" replace />} />

                    <Route
                        path="/my-accountability"
                        element={<Accountability />}
                    />

                </Route>
            </Route>


            {/* =================================================
                PROFESSOR PORTAL
                PROFESSOR ONLY
            ================================================= */}

            <Route
                element={
                    <ProtectedRoute
                        roles={["professor"]}
                    />
                }
            >
                <Route element={<ProfessorLayout />}>

                    {/* Dashboard */}
                    <Route
                        path="/professor"
                        element={<ProfessorDashboard />}
                    />

                    {/* QR Scanner */}
                    <Route
                        path="/professor/qr"
                        element={<ProfessorQRScanner />}
                    />

                    {/* Calendar */}
                    <Route
                        path="/professor/calendar"
                        element={<ProfessorCalendar />}
                    />

                    {/* Pending Student Requests */}
                    <Route
                        path="/professor/requests"
                        element={<ProfessorPendingRequests />}
                    />

                    <Route path="/professor/reservations" element={<Reservations />} />
                    <Route path="/professor/profile" element={<ProfileSecurity />} />
                    <Route path="/professor/signature" element={<Navigate to="/professor/profile" replace />} />

                    <Route
                        path="/authorize/:token"
                        element={<AuthorizationReview />}
                    />

                </Route>
            </Route>


            {/* =================================================
                ADMIN PORTAL
                ADMIN ONLY
            ================================================= */}

            <Route
                element={
                    <ProtectedRoute
                        roles={["staff", "department_head", "lab_custodian", "admin"]}
                    />
                }
            >

                <Route element={<ProtectedRoute roles={["staff", "admin"]} />}>
                    <Route path="/admin/scan/mobile" element={<MobileQrScanner />} />
                </Route>

                <Route element={<AdminLayout />}>

                    <Route element={<ProtectedRoute roles={["staff", "admin"]} />}>
                        <Route path="/admin" element={<Dashboard />} />
                        <Route path="/admin/scan" element={<ScanQr />} />
                        <Route path="/admin/accountability" element={<Accountability />} />
                        <Route path="/admin/inventory" element={<Inventory />} />
                    </Route>

                    <Route element={<ProtectedRoute roles={["staff", "department_head", "admin"]} />}>
                        <Route path="/admin/requests" element={<Requests />} />
                        <Route path="/admin/reports" element={<Reports />} />
                    </Route>

                    <Route element={<ProtectedRoute roles={["staff", "lab_custodian", "admin"]} />}>
                        <Route path="/admin/calendar" element={<AdminCalendar />} />
                    </Route>

                    <Route element={<ProtectedRoute roles={["lab_custodian", "admin"]} />}>
                        <Route path="/admin/reservations" element={<RoomReservations />} />
                    </Route>

                    <Route path="/admin/profile" element={<ProfileSecurity />} />

                    <Route element={<ProtectedRoute roles={["staff", "department_head"]} />}>
                        <Route path="/admin/signature" element={<Navigate to="/admin/profile" replace />} />
                    </Route>

                </Route>

            </Route>

            <Route element={<ProtectedRoute roles={["admin"]} />}>
                <Route element={<AdminLayout />}>
                    <Route path="/admin/activity-logs" element={<AuditLogs />} />
                    <Route path="/admin/users" element={<Users />} />
                </Route>
            </Route>

        </Routes>
    );
}
