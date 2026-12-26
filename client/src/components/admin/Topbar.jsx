import { FiMenu } from "react-icons/fi";
import NotificationCenter from "../common/NotificationCenter";
import ProfileMenu from "../common/ProfileMenu";
import { useAuth } from "../../auth/useAuth";
import { normalizeRole } from "../../auth/roleRouting";

// Same two-line title as the student and professor portals.
const PORTAL_LABEL = {
  admin: "Admin Portal",
  administrator: "Admin Portal",
  staff: "Staff Portal",
  custodian: "Staff Portal",
  departmenthead: "Department Head Portal",
  labcustodian: "Lab Custodian Portal",
};

export default function Topbar({ sidebarOpen, setSidebarOpen, sidebarCollapsed, setSidebarCollapsed }) {
  const { profile } = useAuth();
  const isMobile = () => window.innerWidth <= 1000;
  const toggleSidebar = () => {
    if (isMobile()) setSidebarOpen((previous) => !previous);
    else setSidebarCollapsed((previous) => !previous);
  };

  return (
    <header className="admin-topbar app-topbar">
      <div className="admin-topbar-left">
        <button
          type="button"
          className="admin-menu-btn"
          onClick={toggleSidebar}
          aria-label="Toggle navigation"
          aria-expanded={typeof window !== "undefined" && isMobile() ? Boolean(sidebarOpen) : !sidebarCollapsed}
        >
          <FiMenu />
        </button>
        <div className="topbar-title">
          <h2 className="topbar-title-main">CTHM Stockroom</h2>
          <span className="topbar-title-sub">{PORTAL_LABEL[normalizeRole(profile?.role)] || "Admin Portal"}</span>
        </div>
      </div>
      <div className="admin-topbar-right">
        <NotificationCenter />
        <ProfileMenu variant="admin" />
      </div>
    </header>
  );
}
