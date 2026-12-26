import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { FaCheck, FaEye, FaSearch } from "react-icons/fa";
import { authenticatedFetch } from "../../lib/api";
import { recall, startKeeping } from "../../lib/pageCache";
import { supabase } from "../../lib/supabase";
import "../../styles/professor.css";
import { isInRoleQueue, stageLabel } from "../../utils/requestWorkflow";
import BorrowingTimeline from "../../components/BorrowingTimeline";
import DocumentArchive from "../../components/DocumentArchive";

const formatDate = (value) => new Date(`${String(value).slice(0, 10)}T00:00:00`).toLocaleDateString("en-PH", { year: "numeric", month: "short", day: "numeric" });

const formatTime = (value) => value ? `, ${new Date(`2000-01-01T${String(value).slice(0, 5)}:00`).toLocaleTimeString("en-PH", { hour: "numeric", minute: "2-digit" })}` : "";

export default function PendingRequests() {
  const [requests, setRequests] = useState(() => recall("/api/borrowings") ?? []);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(() => !recall("/api/borrowings"));
  const [view, setView] = useState("queue");

  const load = useCallback(async () => {
    const keep = startKeeping();
    setLoading(!recall("/api/borrowings")); setError("");
    try {
      const response = await authenticatedFetch("/api/borrowings");
      const body = await response.json();
      if (!response.ok) throw new Error(body.message);
      keep("/api/borrowings", body.requests || []);
      setRequests(body.requests || []);
    } catch (loadError) { setError(loadError.message || "Unable to load requests."); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(load, 0);
    const channel = supabase.channel("professor-authorizations")
      .on("postgres_changes", { event: "*", schema: "public", table: "borrow_requests" }, load)
      .subscribe();
    return () => { window.clearTimeout(timer); supabase.removeChannel(channel); };
  }, [load]);

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    const visible = view === "queue"
      ? requests.filter((request) => isInRoleQueue(request, "professor"))
      : requests.filter((request) => !isInRoleQueue(request, "professor"));
    return visible.filter((request) => !query || [request.studentName, request.studentId, request.purpose, ...(request.items || []).map((item) => item.name)].join(" ").toLowerCase().includes(query));
  }, [requests, search, view]);

  const queueCount = requests.filter((request) => isInRoleQueue(request, "professor")).length;

  return <div className="professor-requests-page">
    <header className="page-head"><div><h1>Pending Requests</h1><p>Review and authorize the borrowing requests assigned to you.</p></div></header>
    <div className="professor-request-toolbar">
    <div className="professor-request-tabs" role="tablist" aria-label="Request views"><button type="button" role="tab" aria-selected={view === "queue"} className={view === "queue" ? "active" : ""} onClick={() => setView("queue")}>To review <span>{queueCount}</span></button><button type="button" role="tab" aria-selected={view === "history"} className={view === "history" ? "active" : ""} onClick={() => setView("history")}>History <span>{requests.length - queueCount}</span></button></div>
    <div className="professor-request-search"><FaSearch /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search student, ID, purpose, or item..." aria-label="Search requests" /></div>
    </div>
    {error && <p className="form-error">{error}</p>}
    <div className="professor-request-list">
      {loading && <div className="professor-empty-state">Loading requests...</div>}
      {!loading && !filtered.length && <div className="professor-empty-state">{view === "queue" ? "No requests are waiting for professor authorization." : "No request history found."}</div>}
      {filtered.map((request) => <article className="professor-request-card" key={request.id}>
        <div className="professor-request-main"><div className="professor-request-student"><div className="professor-student-avatar">{request.studentName?.charAt(0)}</div><div><h3>{request.studentName}</h3><span>{request.studentId} · {request.sectionName || "Section not assigned"}</span></div></div><span className={`status-badge ${String(request.status).toLowerCase()}`}>{stageLabel(request)}</span><p>{request.purpose}</p><div className="professor-request-meta"><span>{request.departmentName || "Department not assigned"}</span><span>{formatDate(request.borrowDate)}{formatTime(request.startTime)} to {formatDate(request.returnDate)}{formatTime(request.endTime)}</span><span>{(request.items || []).reduce((sum, item) => sum + Number(item.quantity), 0)} units</span></div></div>
        <div className="professor-request-actions"><button type="button" onClick={() => setSelected(request)}><FaEye /> View</button>{isInRoleQueue(request, "professor") && <Link to={`/authorize/${request.authorizationToken}`}><FaCheck /> Review & Sign</Link>}</div>
      </article>)}
    </div>
    {selected && <div className="professor-modal-overlay" onClick={() => setSelected(null)}><div className="professor-review-modal" role="dialog" aria-modal="true" aria-labelledby="professor-request-title" onClick={(event) => event.stopPropagation()}>
      <div className="professor-review-modal-header"><div><span>REQUEST DETAILS</span><h2 id="professor-request-title">BR-{String(selected.id).padStart(3, "0")}</h2></div><button type="button" className="professor-modal-close" aria-label="Close request details" onClick={() => setSelected(null)}>×</button></div>
      <div className="professor-review-modal-body">
        <section className="professor-review-section"><div className="professor-review-section-title">Student information</div><div className="professor-review-student"><div className="professor-review-avatar">{selected.studentName?.charAt(0) || "S"}</div><div><strong>{selected.studentName}</strong><span>{selected.studentId}</span><small>{selected.departmentName || "Department not assigned"} · {selected.sectionName || "Section not assigned"}</small></div></div></section>
        <section className="professor-review-section"><div className="professor-review-section-title">Purpose</div><p className="professor-review-purpose">{selected.purpose}</p></section>
        <section className="professor-review-section"><div className="professor-review-section-title">Requested items</div><div className="professor-review-items">{(selected.items || []).map((item) => <div className="professor-review-item" key={item.inventoryId}><span>{item.name}</span><strong>× {item.quantity}</strong></div>)}</div></section>
        <BorrowingTimeline request={selected} />
        <DocumentArchive requestId={selected.id} />
      </div>
      <div className="professor-review-modal-footer"><button type="button" className="professor-modal-secondary" onClick={() => setSelected(null)}>Close</button>{isInRoleQueue(selected, "professor") && selected.authorizationToken && <Link className="professor-modal-approve" to={`/authorize/${selected.authorizationToken}`}><FaCheck /> Review &amp; Sign</Link>}</div>
    </div></div>}
  </div>;
}
