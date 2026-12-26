import { useState, useEffect, useMemo, useDeferredValue } from "react";
import "./MyRequests.css";
import "../../styles/requestDetails.css";
import { authenticatedFetch } from "../../lib/api";
import { recall, startKeeping } from "../../lib/pageCache";
import { supabase } from "../../lib/supabase";
import ReceiptModal from "../../components/ReceiptModal";
import { FaDownload, FaReceipt } from "react-icons/fa";
import AuthorizationQr from "../../components/AuthorizationQr";
import BorrowingTimeline from "../../components/BorrowingTimeline";
import DocumentArchive from "../../components/DocumentArchive";

const STATUS_META = {
  pending: { label: "Pending", className: "badge-pending" },
  validated: { label: "Professor Authorized", className: "badge-pending" },
  approved: { label: "Ready for Claim", className: "badge-approved" },
  borrowed: { label: "Borrowed", className: "badge-approved" },
  rejected: { label: "Rejected", className: "badge-rejected" },
  returned: { label: "Returned", className: "badge-returned" },
  expired: { label: "Expired", className: "badge-rejected" },
  withdrawn: { label: "Withdrawn", className: "badge-rejected" },
  cancelled: { label: "Cancelled", className: "badge-rejected" },
};

function StatusBadge({ status }) {
  const meta = STATUS_META[status] || { label: status || "Unknown", className: "badge-unknown" };
  return <span className={`status-badge ${meta.className}`}>{meta.label}</span>;
}

function formatDate(value) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function formatTime(value) {
  const [hours, minutes] = String(value).split(":").map(Number);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return value;
  return new Date(2000, 0, 1, hours, minutes).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

export default function MyRequests() {
  const [requests, setRequests] = useState(() => recall("/api/borrowings") ?? []);
  const [loading, setLoading] = useState(() => !recall("/api/borrowings"));
  const [loadError, setLoadError] = useState("");

  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [statusFilter, setStatusFilter] = useState("all");
  const [openedRequest, setActiveRequest] = useState(null);
  const [receiptRequestId, setReceiptRequestId] = useState(null);
  const [documentBusyId, setDocumentBusyId] = useState(null);
  const [withdrawRequest, setWithdrawRequest] = useState(null);
  const [withdrawReason, setWithdrawReason] = useState("");
  const [withdrawing, setWithdrawing] = useState(false);
  const [withdrawError, setWithdrawError] = useState("");
  const [rescheduleRequest, setRescheduleRequest] = useState(null);
  const [replacementBorrowDate, setReplacementBorrowDate] = useState("");
  const [replacementReturnDate, setReplacementReturnDate] = useState("");
  const [replacementStartTime, setReplacementStartTime] = useState("");
  const [replacementEndTime, setReplacementEndTime] = useState("");
  const [replacementConsent, setReplacementConsent] = useState(false);
  const [rescheduleBusy, setRescheduleBusy] = useState(false);
  const [rescheduleError, setRescheduleError] = useState("");

  useEffect(() => {
    fetchRequests();
    const channel = supabase
      .channel("student-return-progress")
      .on("postgres_changes", { event: "*", schema: "public", table: "borrow_requests" }, fetchRequests)
      .on("postgres_changes", { event: "*", schema: "public", table: "borrowing_return_items" }, fetchRequests)
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, []);

  async function fetchRequests() {
    const keep = startKeeping();
    setLoading(!recall("/api/borrowings"));
    setLoadError("");
    try {
      const res = await authenticatedFetch("/api/borrowings");
      if (!res.ok) throw new Error(`Server returned ${res.status}`);
      const data = await res.json();
      const list = Array.isArray(data) ? data : data.requests || [];
      keep("/api/borrowings", list);
      setRequests(list);
    } catch {
      setLoadError(
        "Couldn't load your requests. Check that the server is running and try again."
      );
    } finally {
      setLoading(false);
    }
  }

  async function downloadBorrowerForm(request) {
    setDocumentBusyId(request.id); setLoadError("");
    try {
      const response = await authenticatedFetch(`/api/authorizations/${request.authorizationToken}/document`);
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.message || "Unable to download the borrower form.");
      }
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `Borrowers-Form-BR-${String(request.id).padStart(3, "0")}.docx`;
      document.body.appendChild(anchor); anchor.click(); anchor.remove(); URL.revokeObjectURL(url);
    } catch (error) { setLoadError(error.message); }
    finally { setDocumentBusyId(null); }
  }

  async function submitWithdrawal(event) {
    event.preventDefault();
    if (!withdrawRequest || withdrawing) return;
    setWithdrawing(true); setWithdrawError("");
    try {
      const response = await authenticatedFetch(`/api/borrowings/${withdrawRequest.id}/cancel`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: withdrawReason.trim() }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || "Unable to withdraw this request.");
      setWithdrawRequest(null); setWithdrawReason(""); setActiveRequest(null);
      await fetchRequests();
    } catch (error) { setWithdrawError(error.message); }
    finally { setWithdrawing(false); }
  }

  async function submitReschedule(event) {
    event.preventDefault();
    if (!rescheduleRequest || rescheduleBusy) return;
    setRescheduleBusy(true); setRescheduleError("");
    try {
      const response = await authenticatedFetch(`/api/borrowings/${rescheduleRequest.id}/reschedule`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ borrowDate: replacementBorrowDate, returnDate: replacementReturnDate,
          startTime: replacementStartTime || null, endTime: replacementEndTime || null, borrowerConsent: replacementConsent }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.validation?.reasons?.[0]?.message || result.message || "Could not reschedule request.");
      setRescheduleRequest(null); setActiveRequest(null); setReplacementConsent(false);
      await fetchRequests();
    } catch (error) { setRescheduleError(error.message); }
    finally { setRescheduleBusy(false); }
  }

  // Read from the list so an open window follows live updates, such as the professor authorizing.
  const activeRequest = openedRequest && (requests.find((item) => item.id === openedRequest.id) || openedRequest);
  const dialogOnTop = Boolean(receiptRequestId || rescheduleRequest || withdrawRequest);

  useEffect(() => {
    if (!openedRequest || dialogOnTop) return undefined;
    const onKeyDown = (event) => { if (event.key === "Escape") setActiveRequest(null); };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [openedRequest, dialogOnTop]);

  const filteredRequests = useMemo(() => {
    const query = deferredSearch.trim().toLowerCase();
    return requests.filter((req) => {
      const matchesStatus = statusFilter === "all" || req.status === statusFilter;
      if (!matchesStatus) return false;

      if (!query) return true;
      const itemNames = (req.items || []).map((i) => i.name?.toLowerCase() || "").join(" ");
      const purpose = req.purpose?.toLowerCase() || "";
      return itemNames.includes(query) || purpose.includes(query);
    });
  }, [requests, deferredSearch, statusFilter]);

  return (
    <div className="requests-page student-requests-page">
      <header className="requests-header">
        <h1>My Requests</h1>
        <p className="requests-subtitle">
          Track every item you've borrowed and see where each request stands.
        </p>
      </header>

      <section className="requests-panel">
        <div className="filter-bar">
          <div className="search-field">
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
              <circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="2" fill="none" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
            <input
              type="text"
              placeholder="Search by item or purpose…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search requests"
            />
          </div>

          <div className="status-tabs">
            {["all", "pending", "validated", "approved", "borrowed", "rejected", "expired", "withdrawn", "cancelled", "returned"].map((s) => (
              <button
                key={s}
                type="button"
                className={`status-tab ${statusFilter === s ? "active" : ""}`}
                onClick={() => setStatusFilter(s)}
              >
                {s === "all" ? "All" : STATUS_META[s].label}
              </button>
            ))}
          </div>
        </div>

        {loading && <p className="state-msg">Loading your requests…</p>}
        {loadError && (
          <div className="state-msg error">
            {loadError}{" "}
            <button type="button" className="retry-btn" onClick={fetchRequests}>
              Retry
            </button>
          </div>
        )}

        {!loading && !loadError && (
          <div className="table-wrap">
            <table className="requests-table">
              <thead>
                <tr>
                  <th>Items</th>
                  <th>Borrow date</th>
                  <th>Return date</th>
                  <th>Status</th>
                  <th className="col-action" aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {filteredRequests.length === 0 && (
                  <tr>
                    <td colSpan={5} className="empty-cell">
                      No requests match what you're looking for.
                    </td>
                  </tr>
                )}
                {filteredRequests.map((req) => {
                  const items = req.items || [];
                  const preview = items
                    .slice(0, 2)
                    .map((i) => i.name)
                    .join(", ");
                  const extra = items.length > 2 ? ` +${items.length - 2} more` : "";
                  return (
                    <tr key={req.id}>
                      <td data-label="Items">
                        <span className="items-preview">{preview || "—"}{extra}</span>
                      </td>
                      <td className="muted" data-label="Borrow date">{formatDate(req.borrowDate)}</td>
                      <td className="muted" data-label="Return date">{formatDate(req.returnDate)}</td>
                      <td data-label="Status">
                        <StatusBadge status={req.status} />{req.overdue && <span className="status-late">Overdue</span>}
                        {req.calendarDisruption && <span className="requested-at schedule-affected" title={`Affected by ${req.calendarDisruption}. Contact your professor or stockroom; the date has not changed automatically.`}>Schedule affected</span>}
                      </td>
                      <td data-label="Actions">
                        <button
                          type="button"
                          className="view-btn"
                          onClick={() => setActiveRequest(req)}
                        >
                          View
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {activeRequest && (
        <div className="modal-overlay" onClick={() => setActiveRequest(null)}>
          <div className="modal-card request-detail" role="dialog" aria-modal="true" aria-labelledby="request-detail-title" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="request-detail-title">
                <h2 id="request-detail-title">Request BR-{String(activeRequest.id).padStart(3, "0")}</h2>
                <StatusBadge status={activeRequest.status} />
                {activeRequest.requestedAt && <p>Requested {formatDate(activeRequest.requestedAt)}</p>}
              </div>
              <button
                type="button"
                className="modal-close"
                onClick={() => setActiveRequest(null)}
                aria-label="Close"
                autoFocus
              >
                ×
              </button>
            </div>

            <div className="request-detail-body">
              {activeRequest.status === "pending" && <AuthorizationQr token={activeRequest.authorizationToken} professorName={activeRequest.assignedProfessorName} />}

              <dl className="request-facts">
                <div><dt>Borrow</dt><dd>{formatDate(activeRequest.borrowDate)}{activeRequest.startTime ? `, ${formatTime(activeRequest.startTime)}` : ""}</dd></div>
                <div><dt>Return</dt><dd>{formatDate(activeRequest.returnDate)}{activeRequest.endTime ? `, ${formatTime(activeRequest.endTime)}` : ""}</dd></div>
                {activeRequest.actualReturnedAt && <div className="wide"><dt>Return completed</dt><dd>{new Date(activeRequest.actualReturnedAt).toLocaleString()}</dd></div>}
                <div><dt>Professor</dt><dd>{activeRequest.assignedProfessorName || "Not assigned"}</dd></div>
                <div><dt>Department and section</dt><dd>{[activeRequest.departmentName, activeRequest.sectionName].filter(Boolean).join(", ") || "Not assigned"}</dd></div>
                <div className="wide"><dt>Purpose</dt><dd>{activeRequest.purpose || "—"}</dd></div>
                {activeRequest.cancelledAt && <div className="wide"><dt>{activeRequest.status === "withdrawn" ? "Withdrawal" : "Cancellation"}</dt><dd>{[activeRequest.cancellationReason, new Date(activeRequest.cancelledAt).toLocaleString()].filter(Boolean).join(" · ")}</dd></div>}
                {activeRequest.replacesRequestId && <div className="wide"><dt>Replacement request</dt><dd>This replaces BR-{String(activeRequest.replacesRequestId).padStart(3, "0")}. New approval is required for these dates.</dd></div>}
              </dl>

              <section>
                <h3>Items</h3>
                <ul className="request-detail-items">
                  {(activeRequest.items || []).map((item, idx) => (
                    <li key={idx}>
                      <span>
                        {item.name}
                        {["borrowed", "returned"].includes(activeRequest.status) && <small>{item.accountedQuantity ?? 0} accounted, {item.outstandingQuantity ?? item.quantity} outstanding</small>}
                      </span>
                      <b>×{item.quantity}</b>
                    </li>
                  ))}
                </ul>
              </section>

              <BorrowingTimeline request={activeRequest} />
              <DocumentArchive requestId={activeRequest.id} />
            </div>
            <div className="request-detail-actions">
              <button type="button" className="detail-secondary-btn" onClick={() => setActiveRequest(null)}>Close</button>
              {["pending", "validated"].includes(activeRequest.status) && <button type="button" className="detail-danger-btn" onClick={() => { setWithdrawRequest(activeRequest); setWithdrawReason(""); setWithdrawError(""); }}>Withdraw Request</button>}
              {activeRequest.calendarDisruption && ["pending", "validated", "approved"].includes(activeRequest.status) && <button type="button" className="receipt-action-btn" onClick={() => { setRescheduleRequest(activeRequest); setReplacementBorrowDate(""); setReplacementReturnDate(""); setReplacementStartTime(""); setReplacementEndTime(""); setReplacementConsent(false); setRescheduleError(""); }}>Request New Dates</button>}
              {activeRequest.authorizationStatus === "authorized" && <button type="button" className="receipt-action-btn" disabled={documentBusyId === activeRequest.id} onClick={() => downloadBorrowerForm(activeRequest)}><FaDownload /> {documentBusyId === activeRequest.id ? "Preparing..." : "Download Form"}</button>}
              {["borrowed", "returned"].includes(activeRequest.status) && <button type="button" className="receipt-action-btn" onClick={() => setReceiptRequestId(activeRequest.id)}><FaReceipt /> View Receipts</button>}
            </div>
          </div>
        </div>
      )}
      {receiptRequestId && <ReceiptModal requestId={receiptRequestId} onClose={() => setReceiptRequestId(null)} />}
      {rescheduleRequest && <div className="modal-overlay" onClick={() => !rescheduleBusy && setRescheduleRequest(null)}>
        <form className="modal-card withdrawal-dialog" role="dialog" aria-modal="true" aria-labelledby="reschedule-title" onSubmit={submitReschedule} onClick={(event) => event.stopPropagation()}>
          <div className="modal-header"><div><h2 id="reschedule-title">Request new dates</h2><p>BR-{String(rescheduleRequest.id).padStart(3, "0")}</p></div></div>
          <div className="withdrawal-content">
            <p>The original request and its signatures stay in the history. A replacement request will be checked again and sent to your professor for fresh approval.</p>
            {rescheduleError && <p className="state-msg error">{rescheduleError}</p>}
            <label>New borrowing date<input type="date" required value={replacementBorrowDate} onChange={(event) => setReplacementBorrowDate(event.target.value)} /></label>
            <label>New return date<input type="date" required min={replacementBorrowDate || undefined} value={replacementReturnDate} onChange={(event) => setReplacementReturnDate(event.target.value)} /></label>
            <label>New borrow time <span>(optional)</span><input type="time" value={replacementStartTime} onChange={(event) => setReplacementStartTime(event.target.value)} /></label>
            <label>New return time <span>(optional)</span><input type="time" value={replacementEndTime} onChange={(event) => setReplacementEndTime(event.target.value)} /></label>
            <label className="reschedule-consent"><input type="checkbox" required checked={replacementConsent} onChange={(event) => setReplacementConsent(event.target.checked)} /> I confirm the new dates and consent to applying my saved borrower signature to the replacement request.</label>
          </div>
          <div className="request-detail-actions"><button type="button" className="detail-secondary-btn" disabled={rescheduleBusy} onClick={() => setRescheduleRequest(null)}>Cancel</button><button type="submit" className="receipt-action-btn" disabled={rescheduleBusy}>{rescheduleBusy ? "Checking..." : "Submit replacement"}</button></div>
        </form>
      </div>}
      {withdrawRequest && <div className="modal-overlay" onClick={() => !withdrawing && setWithdrawRequest(null)}>
        <form className="modal-card withdrawal-dialog" role="dialog" aria-modal="true" aria-labelledby="withdraw-title" onSubmit={submitWithdrawal} onClick={(event) => event.stopPropagation()}>
          <div className="modal-header"><div><h2 id="withdraw-title">Withdraw request?</h2><p>BR-{String(withdrawRequest.id).padStart(3, "0")}</p></div></div>
          <div className="withdrawal-content"><p>This stops the approval process and releases its reserved inventory. The request will remain in your history.</p>
            {withdrawError && <p className="state-msg error">{withdrawError}</p>}
            <label>Reason <span>(optional)</span><textarea rows="3" maxLength="500" value={withdrawReason} onChange={(event) => setWithdrawReason(event.target.value)} placeholder="Tell the stockroom why you are withdrawing this request" /></label>
          </div>
          <div className="request-detail-actions"><button type="button" className="detail-secondary-btn" disabled={withdrawing} onClick={() => setWithdrawRequest(null)}>Keep Request</button><button type="submit" className="detail-danger-btn" disabled={withdrawing}>{withdrawing ? "Withdrawing..." : "Yes, Withdraw"}</button></div>
        </form>
      </div>}
    </div>
  );
}
