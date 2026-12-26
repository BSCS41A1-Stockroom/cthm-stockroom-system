import { useState } from "react";
import "../../styles/reservations.css";
import { useAuth } from "../../auth/useAuth";
import ReservationList from "../../components/reservations/ReservationList";
import useReservations from "../../hooks/useReservations";
import { clashNote, manilaNow } from "../../utils/roomReservations";

const VIEWS = [
  { key: "review", label: "To review", empty: "No room requests are waiting for a decision." },
  { key: "upcoming", label: "Upcoming", empty: "No approved reservations are coming up." },
  { key: "all", label: "All", empty: "No room requests yet." },
];

function inView(view, request, today) {
  if (view === "review") return request.status === "awaiting_custodian";
  if (view === "upcoming") return request.status === "approved" && request.date >= today;
  return true;
}
const bySchedule = (a, b) => `${a.date}${a.start}`.localeCompare(`${b.date}${b.start}`);

export default function RoomReservations() {
  const { profile } = useAuth();
  const { reservations, state, reload, busyId, approve, reject, cancel } = useReservations();
  const [view, setView] = useState("review");
  const [search, setSearch] = useState("");
  const today = manilaNow().date;
  const words = search.trim().toLowerCase();
  const loaded = state === "ready" || state === "stale";

  const inThisView = reservations.filter((request) => inView(view, request, today));
  const shown = inThisView.filter((request) => !words || [request.roomName, request.requesterName, request.studentId, request.purpose, request.departmentName].join(" ").toLowerCase().includes(words));
  if (view !== "all") shown.sort(bySchedule);
  const count = (key) => (loaded ? reservations.filter((request) => inView(key, request, today)).length : "–");

  return (
    <div className="reservations-page">
      <header className="page-head"><div>
        <h1>Room Reservations</h1>
        <p>{profile?.role === "admin" ? "Room requests of every department. You can decide when a Lab Custodian is not available." : "Approve or reject requests for the rooms of your department. Approved requests go on the calendar."}</p>
      </div></header>

      <div className="reservation-toolbar">
        <div className="reservation-views" role="group" aria-label="Which requests to show">
          {VIEWS.map((item) => <button key={item.key} type="button" aria-pressed={view === item.key} onClick={() => setView(item.key)}>{item.label} <span>{count(item.key)}</span></button>)}
        </div>
        <label className="reservation-search">Search<input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Room, person or purpose" /></label>
      </div>

      {state === "stale" && <p className="reservation-note" role="alert">The newest changes could not be loaded. Check your connection.</p>}
      <section className="panel" aria-label={VIEWS.find((item) => item.key === view).label}>
        {state === "loading" && <p className="panel-empty" role="status">Loading room requests...</p>}
        {state === "error" && <p className="panel-empty" role="alert">The room requests could not be loaded. <button type="button" className="ui-button" onClick={reload}>Try again</button></p>}
        {loaded && !shown.length && <p className="panel-empty">{words && inThisView.length ? "No request matches your search." : VIEWS.find((item) => item.key === view).empty}</p>}
        <ReservationList items={shown} showRequester busyId={busyId} onApprove={approve} onReject={reject} onCancel={cancel}
          noteFor={(request) => (request.status === "awaiting_custodian" ? clashNote(request, reservations) : "")} />
      </section>
    </div>
  );
}
