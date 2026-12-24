import { useEffect, useMemo } from "react";
import { FaArrowRight, FaCalendarAlt, FaCalendarDay, FaCheckCircle, FaClock, FaMapMarkerAlt, FaQrcode } from "react-icons/fa";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../auth/useAuth";
import StatRow from "../../components/common/StatRow";
import useProfessorData from "../../hooks/useProfessorData";
import { dateInTimeZone, timeLabel } from "../../utils/professorData";
import "../../styles/professor.css";

const shortDate = (value) => new Date(`${value}T00:00:00`).toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric" });
const eventTime = (event) => event.start && event.end ? `${timeLabel(event.start)} – ${timeLabel(event.end)}` : "All day";

export default function ProfessorDashboard() {
  const navigate = useNavigate();
  const { profile } = useAuth();
  const today = dateInTimeZone();
  // The dashboard only shows today and later, so it loads only those events.
  const { pending, events, loading, error, reload } = useProfessorData({ from: today });
  const todayActivities = useMemo(() => events.filter((event) => event.date === today), [events, today]);
  const upcoming = useMemo(() => events.filter((event) => event.date >= today), [events, today]);
  const greeting = useMemo(() => { const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Manila", hour: "numeric", hourCycle: "h23" }).format(new Date())); return hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening"; }, []);

  useEffect(() => { document.title = "Professor Dashboard | CTHM Stock Room"; }, []);

  return <div className="professor-dashboard">
    <header className="page-head"><div><h1>{greeting}, {profile?.full_name || "Professor"}</h1><p>Requests waiting for you and today's laboratory schedule.</p></div><div className="page-head-actions"><button type="button" className="ui-button" onClick={() => navigate("/professor/calendar")}><FaCalendarAlt aria-hidden="true" /> Calendar</button><button type="button" className="ui-button primary" onClick={() => navigate("/professor/qr")}><FaQrcode aria-hidden="true" /> Scan request QR</button></div></header>
    {error && <div className="professor-data-error" role="alert"><span>{error}</span><button type="button" onClick={() => reload()}>Retry</button></div>}
    <StatRow label="Overview" items={[
      { label: "Pending requests", value: loading ? "–" : pending.length, note: "Waiting for your review", onClick: () => navigate("/professor/requests") },
      { label: "Today's activities", value: loading ? "–" : todayActivities.length, note: "On the calendar today" },
      { label: "Upcoming activities", value: loading ? "–" : upcoming.length, note: "Today and later" },
    ]} />
    <section className="professor-dashboard-grid">
      <div className="professor-dashboard-card"><div className="professor-card-header"><div><h2>Pending Requests</h2><p>Students waiting for your authorization.</p></div><button type="button" className="professor-view-all" onClick={() => navigate("/professor/requests")}>View All <FaArrowRight /></button></div><div className="professor-request-list">
        {loading ? <div className="professor-empty-state">Loading requests...</div> : pending.length === 0 ? <div className="professor-empty-state"><FaCheckCircle /><strong>All caught up</strong><span>No requests require your review.</span></div> : pending.slice(0, 4).map((request) => <div className="professor-request-row" key={request.id}><div className="professor-request-avatar">{request.studentName?.charAt(0) || "S"}</div><div className="professor-request-info"><strong>{request.studentName}</strong><span>{request.purpose}</span><small>{shortDate(String(request.borrowDate).slice(0, 10))} · {(request.items || []).reduce((sum, item) => sum + Number(item.quantity || 0), 0)} {" "}units</small></div><button type="button" className="professor-review-btn" onClick={() => navigate(`/authorize/${request.authorizationToken}`)}>Review</button></div>)}
      </div></div>
      <div className="professor-dashboard-card"><div className="professor-card-header"><div><h2>Today's Schedule</h2><p>Calendar activities for today.</p></div><button type="button" className="professor-view-all" onClick={() => navigate("/professor/calendar")}>Calendar <FaArrowRight /></button></div><div className="professor-schedule-list">
        {loading ? <div className="professor-empty-state">Loading schedule...</div> : todayActivities.length === 0 ? <div className="professor-empty-state"><FaCalendarDay /><strong>No activities today</strong><span>The calendar is clear.</span></div> : todayActivities.map((activity) => <div className="professor-schedule-item" key={activity.id}><div className="professor-schedule-time"><FaClock /><span>{eventTime(activity)}</span></div><div className="professor-schedule-details"><strong>{activity.title}</strong><span><FaMapMarkerAlt />{activity.room}</span></div></div>)}
      </div></div>
    </section>
  </div>;
}
