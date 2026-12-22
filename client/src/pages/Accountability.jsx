import {
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  FaCheckCircle,
  FaExclamationTriangle,
  FaEye,
  FaSearch,
  FaShieldAlt,
  FaTimes,
} from "react-icons/fa";
import { useAuth } from "../auth/useAuth";
import { authenticatedFetch } from "../lib/api";
import { supabase } from "../lib/supabase";
import "../styles/accountability.css";

// Case statuses sent by the server (accountability_cases.status).
const STATUS_META = {
  open: {
    label: "Open",
    className: "accountability-badge-active",
  },
  under_review: {
    label: "Under Review",
    className: "accountability-badge-review",
  },
  resolved: {
    label: "Resolved",
    className: "accountability-badge-resolved",
  },
  waived: {
    label: "Waived",
    className: "accountability-badge-closed",
  },
};

const ACTIVE_STATUSES = ["open", "under_review"];

// Filter buttons: "active" groups the statuses that still block borrowing.
const STATUS_FILTERS = [
  ["active", "Active"],
  ["under_review", "Under Review"],
  ["resolved", "Resolved"],
  ["waived", "Waived"],
  ["all", "All"],
];

// Allowed resolutions per incident type (mirrors RESOLUTIONS_BY_INCIDENT on the server).
const RESOLUTIONS = {
  damaged: [["repaired", "Item repaired"], ["replaced", "Item replaced"], ["payment_recorded", "Payment recorded"], ["waived", "Waived by administrator"]],
  missing: [["recovered", "Item recovered"], ["replaced", "Item replaced"], ["payment_recorded", "Payment recorded"], ["waived", "Waived by administrator"]],
  overdue: [["returned", "Outstanding items returned"], ["waived", "Waived by administrator"]],
};

const RESOLUTION_LABELS = Object.fromEntries(
  Object.values(RESOLUTIONS).flat()
);

const INCIDENT_LABELS = {
  damaged: "Damaged",
  missing: "Missing",
  overdue: "Overdue",
};

function caseStatus(item) {
  return String(item.status || "open").toLowerCase();
}

function getIssueSummary(item) {
  const incident = INCIDENT_LABELS[item.incident_type] || "Reported";
  return item.affected_quantity
    ? `${item.affected_quantity} ${incident.toLowerCase()} unit(s)`
    : incident;
}

function emptyResolution(item) {
  return {
    resolutionType: RESOLUTIONS[item?.incident_type]?.[0]?.[0] || "waived",
    resolutionNote: "",
    amount: "",
    confirmPayment: false,
  };
}

function formatDate(value) {
  if (!value) return "—";

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return date.toLocaleDateString("en-PH", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function formatDateTime(value) {
  if (!value) return "—";

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return date.toLocaleString("en-PH", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

function StatusBadge({ status }) {
  const normalized = String(status || "").toLowerCase();

  const meta =
    STATUS_META[normalized] || {
      label: status || "Unknown",
      className: "accountability-badge-unknown",
    };

  return (
    <span className={`accountability-status ${meta.className}`}>
      {meta.label}
    </span>
  );
}

function getStudentName(item) {
  return (
    item.student_name ||
    item.studentName ||
    item.full_name ||
    item.name ||
    "Unknown Student"
  );
}

function getStudentId(item) {
  return (
    item.student_id ||
    item.studentId ||
    item.user_student_id ||
    "—"
  );
}

function getDescription(item) {
  return (
    item.description ||
    item.reason ||
    item.issue ||
    item.details ||
    "No description provided."
  );
}

export default function Accountability() {
  const { profile } = useAuth();

  const staff = ["professor", "staff", "admin"].includes(
    profile?.role
  );

  // Custodians may review and close cases in their department (the server enforces the scope).
  const admin = ["staff", "admin"].includes(profile?.role);

  const [cases, setCases] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState(
    "active"
  );

  const [selectedCase, setSelectedCase] = useState(null);

  const [resolution, setResolution] = useState(
    emptyResolution(null)
  );

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");

  const loadCases = useCallback(async () => {
    setLoading(true);
    setLoadError("");

    try {
      const response = await authenticatedFetch(
        "/api/accountability"
      );

      const result = await response.json();

      if (!response.ok) {
        throw new Error(
          result.message ||
            "Unable to load accountability records."
        );
      }

      const records = Array.isArray(result)
        ? result
        : result.cases ||
          result.accountability ||
          result.data ||
          [];

      setCases(records);
    } catch (error) {
      console.error("Accountability load error:", error);

      setLoadError(
        error.message ||
          "Unable to load accountability records."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(loadCases, 0);

    const channel = supabase
      .channel("accountability-cases-realtime")
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "accountability_cases",
        },
        () => {
          loadCases();
        }
      )
      .subscribe();

    return () => {
      window.clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [loadCases]);

  const filteredCases = useMemo(() => {
    const query = search.trim().toLowerCase();

    return cases.filter((item) => {
      const status = caseStatus(item);

      const matchesStatus =
        statusFilter === "all" ||
        (statusFilter === "active"
          ? ACTIVE_STATUSES.includes(status)
          : status === statusFilter);

      if (!matchesStatus) {
        return false;
      }

      if (!query) {
        return true;
      }

      const searchable = [
        getStudentName(item),
        getStudentId(item),
        getDescription(item),
        item.case_number,
        item.item_name,
        item.request_id,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();

      return searchable.includes(query);
    });
  }, [cases, search, statusFilter]);

  const counts = useMemo(() => {
    const countOf = (statuses) =>
      cases.filter((item) =>
        statuses.includes(caseStatus(item))
      ).length;

    return {
      active: countOf(ACTIVE_STATUSES),
      review: countOf(["under_review"]),
      resolved: countOf(["resolved"]),
      waived: countOf(["waived"]),
    };
  }, [cases]);

  const openCase = (item) => {
    setSelectedCase(item);
    setResolution(emptyResolution(item));
    setSaveError("");
  };

  const closeModal = () => {
    if (saving) return;

    setSelectedCase(null);
    setSaveError("");
    setResolution(emptyResolution(null));
  };

  // payload: { status: "under_review" } or a closing resolution.
  const sendUpdate = async (payload, closeAfter) => {
    if (!selectedCase || !admin) {
      return;
    }

    setSaving(true);
    setSaveError("");

    try {
      const response = await authenticatedFetch(
        `/api/accountability/${selectedCase.id}`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
        }
      );

      const result = await response.json();

      if (!response.ok) {
        throw new Error(
          result.reasons?.[0] ||
            result.message ||
            "Unable to update the accountability case."
        );
      }

      if (closeAfter) {
        setSelectedCase(null);
        setResolution(emptyResolution(null));
      } else {
        setSelectedCase((current) =>
          current ? { ...current, status: payload.status } : current
        );
      }

      await loadCases();
    } catch (error) {
      console.error(
        "Accountability update error:",
        error
      );

      setSaveError(
        error.message ||
          "Unable to update the accountability case."
      );
    } finally {
      setSaving(false);
    }
  };

  const beginReview = () =>
    sendUpdate({ status: "under_review" }, false);

  const closeCase = (event) => {
    event.preventDefault();

    sendUpdate(
      {
        ...resolution,
        resolutionNote: resolution.resolutionNote.trim(),
        status:
          resolution.resolutionType === "waived"
            ? "waived"
            : "resolved",
      },
      true
    );
  };

  const selectedStatus = selectedCase
    ? caseStatus(selectedCase)
    : "";

  const selectedIsActive =
    ACTIVE_STATUSES.includes(selectedStatus);

  const studentBlocked = !staff && counts.active > 0;

  return (
    <main className="accountability-page">
      <header className="accountability-header">
        <div>
          <span className="accountability-eyebrow">
            CTHM STOCKROOM
          </span>

          <h1>
            {staff
              ? "Accountability Cases"
              : "My Accountability"}
          </h1>

          <p className="accountability-subtitle">
            {staff
              ? "Review and monitor student accountability records."
              : "Review your outstanding accountability records and their current status."}
          </p>
        </div>

        <div className="accountability-header-icon">
          <FaShieldAlt />
        </div>
      </header>

      <section className="accountability-summary">
        <div className="accountability-summary-card">
          <div className="accountability-summary-icon">
            <FaExclamationTriangle />
          </div>

          <div>
            <span>Active Cases</span>
            <strong>{counts.active}</strong>
          </div>
        </div>

        <div className="accountability-summary-card">
          <div className="accountability-summary-icon">
            <FaEye />
          </div>

          <div>
            <span>Under Review</span>
            <strong>{counts.review}</strong>
          </div>
        </div>

        <div className="accountability-summary-card">
          <div className="accountability-summary-icon">
            <FaCheckCircle />
          </div>

          <div>
            <span>Resolved</span>
            <strong>{counts.resolved}</strong>
          </div>
        </div>

        <div className="accountability-summary-card">
          <div className="accountability-summary-icon">
            <FaShieldAlt />
          </div>

          <div>
            <span>Waived</span>
            <strong>{counts.waived}</strong>
          </div>
        </div>
      </section>

      {!staff && !loading && !loadError && (
        <div
          className={`accountability-notice ${
            studentBlocked ? "blocked" : ""
          }`}
          role={studentBlocked ? "alert" : "status"}
        >
          {studentBlocked ? <FaExclamationTriangle /> : <FaCheckCircle />}
          <div>
            <strong>
              {studentBlocked
                ? "Borrowing is temporarily unavailable"
                : "No unresolved accountability cases"}
            </strong>
            <p>
              {studentBlocked
                ? "Contact the stockroom and reference the case number below. Access returns automatically after all active cases are resolved or waived."
                : "Your account has no damage or loss restrictions."}
            </p>
          </div>
        </div>
      )}

      <section className="accountability-panel">
        <div className="accountability-toolbar">
          <div className="accountability-search">
            <FaSearch />

            <input
              type="text"
              value={search}
              onChange={(event) =>
                setSearch(event.target.value)
              }
              placeholder={
                staff
                  ? "Search student, ID, or case..."
                  : "Search your accountability records..."
              }
              aria-label="Search accountability records"
            />

            {search && (
              <button
                type="button"
                className="accountability-search-clear"
                onClick={() => setSearch("")}
                aria-label="Clear search"
              >
                <FaTimes />
              </button>
            )}
          </div>

          <div className="accountability-filters">
            {STATUS_FILTERS.map(([value, label]) => (
              <button
                key={value}
                type="button"
                className={`accountability-filter ${
                  statusFilter === value
                    ? "active"
                    : ""
                }`}
                onClick={() =>
                  setStatusFilter(value)
                }
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {loading && (
          <div className="accountability-state">
            <div className="accountability-loading-spinner" />
            <p>Loading accountability records...</p>
          </div>
        )}

        {loadError && !loading && (
          <div className="accountability-state accountability-state-error">
            <FaExclamationTriangle />

            <p>{loadError}</p>

            <button
              type="button"
              onClick={loadCases}
              className="accountability-retry-btn"
            >
              Retry
            </button>
          </div>
        )}

        {!loading &&
          !loadError &&
          filteredCases.length === 0 && (
            <div className="accountability-empty">
              <div className="accountability-empty-icon">
                <FaCheckCircle />
              </div>

              <h3>No accountability records found</h3>

              <p>
                {search
                  ? "Try a different search term or status filter."
                  : "There are no accountability records matching the selected status."}
              </p>
            </div>
          )}

        {!loading &&
          !loadError &&
          filteredCases.length > 0 && (
            <div className="accountability-table-wrap">
              <table className="accountability-table">
                <thead>
                  <tr>
                    {staff && <th>Student</th>}
                    <th>Item / Case</th>
                    <th>Issue</th>
                    <th>Date</th>
                    <th>Status</th>
                    <th>Action</th>
                  </tr>
                </thead>

                <tbody>
                  {filteredCases.map((item) => (
                    <tr key={item.id}>
                      {staff && (
                        <td>
                          <div className="accountability-student">
                            <strong>
                              {getStudentName(item)}
                            </strong>

                            <span>
                              {getStudentId(item)}
                            </span>
                          </div>
                        </td>
                      )}

                      <td>
                        <div className="accountability-item">
                          <strong>
                            {item.item_name ||
                              "Accountability Case"}
                          </strong>

                          <span>
                            {[
                              item.case_number,
                              item.request_id &&
                                `Request #${item.request_id}`,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                        </div>
                      </td>

                      <td>
                        <span className="accountability-issue">
                          <strong>{getIssueSummary(item)}</strong>
                          {" — "}
                          {getDescription(item)}
                        </span>
                      </td>

                      <td>
                        <span className="accountability-date">
                          {formatDate(
                            item.created_at ||
                              item.createdAt ||
                              item.date
                          )}
                        </span>
                      </td>

                      <td>
                        <StatusBadge
                          status={
                            caseStatus(item)
                          }
                        />
                      </td>

                      <td>
                        <button
                          type="button"
                          className="accountability-view-btn"
                          onClick={() =>
                            openCase(item)
                          }
                        >
                          <FaEye />
                          View
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </section>

      {selectedCase && (
        <div
          className="accountability-modal-overlay"
          onMouseDown={(event) => {
            if (
              event.target === event.currentTarget
            ) {
              closeModal();
            }
          }}
        >
          <section
            className="accountability-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="accountability-modal-title"
          >
            <header className="accountability-modal-header">
              <div>
                <span className="accountability-modal-eyebrow">
                  ACCOUNTABILITY RECORD
                </span>

                <h2 id="accountability-modal-title">
                  Case Details
                </h2>
              </div>

              <button
                type="button"
                className="accountability-modal-close"
                onClick={closeModal}
                aria-label="Close"
              >
                <FaTimes />
              </button>
            </header>

            <div className="accountability-modal-body">
              <div className="accountability-modal-status">
                <StatusBadge
                  status={
                    selectedStatus
                  }
                />

                <span>
                  Created{" "}
                  {formatDateTime(
                    selectedCase.created_at ||
                      selectedCase.createdAt ||
                      selectedCase.date
                  )}
                </span>
              </div>

              {staff && (
                <section className="accountability-detail-section">
                  <h3>Student Information</h3>

                  <div className="accountability-detail-grid">
                    <div>
                      <span>Student Name</span>
                      <strong>
                        {getStudentName(
                          selectedCase
                        )}
                      </strong>
                    </div>

                    <div>
                      <span>Student ID</span>
                      <strong>
                        {getStudentId(
                          selectedCase
                        )}
                      </strong>
                    </div>
                  </div>
                </section>
              )}

              <section className="accountability-detail-section">
                <h3>Case Information</h3>

                <div className="accountability-detail-grid">
                  <div>
                    <span>Case Number</span>
                    <strong>{selectedCase.case_number || "—"}</strong>
                  </div>

                  <div>
                    <span>Request ID</span>
                    <strong>{selectedCase.request_id || "—"}</strong>
                  </div>

                  <div>
                    <span>Item</span>
                    <strong>{selectedCase.item_name || "—"}</strong>
                  </div>

                  <div>
                    <span>Issue</span>
                    <strong>{getIssueSummary(selectedCase)}</strong>
                  </div>

                  <div className="full">
                    <span>Description</span>
                    <strong>{getDescription(selectedCase)}</strong>
                  </div>

                  {selectedCase.evidence_notes && (
                    <div className="full">
                      <span>Evidence Notes</span>
                      <strong>{selectedCase.evidence_notes}</strong>
                    </div>
                  )}
                </div>
              </section>

              <section className="accountability-detail-section">
                <h3>Resolution</h3>

                <div className="accountability-resolution-box">
                  {selectedCase.resolution_note ? (
                    <>
                      <p>
                        <strong>
                          {RESOLUTION_LABELS[selectedCase.resolution_type] ||
                            selectedCase.resolution_type ||
                            "Resolution"}
                          {selectedCase.amount != null &&
                            ` · ₱${Number(selectedCase.amount).toFixed(2)}`}
                        </strong>
                      </p>
                      <p>{selectedCase.resolution_note}</p>
                    </>
                  ) : (
                    <p className="muted">
                      {!staff && selectedIsActive
                        ? "Contact the stockroom, provide this case number, and bring the affected item or supporting information if available."
                        : "No resolution has been recorded yet."}
                    </p>
                  )}
                </div>
              </section>

              {saveError && (
                <div className="accountability-form-error" role="alert">
                  <FaExclamationTriangle />
                  <span>{saveError}</span>
                </div>
              )}

              {admin && selectedIsActive && (
                <form
                  id="accountability-close-form"
                  className="accountability-admin-section"
                  onSubmit={closeCase}
                >
                  <div className="accountability-admin-heading">
                    <div>
                      <span className="accountability-modal-eyebrow">
                        ADMIN REVIEW
                      </span>

                      <h3>Close This Case</h3>
                    </div>

                    {selectedStatus === "open" && (
                      <button
                        type="button"
                        className="accountability-secondary-btn"
                        onClick={beginReview}
                        disabled={saving}
                      >
                        <FaEye />
                        Mark as Under Review
                      </button>
                    )}
                  </div>

                  <label className="accountability-form-group">
                    <span>Resolution</span>

                    <select
                      value={resolution.resolutionType}
                      onChange={(event) =>
                        setResolution({
                          ...resolution,
                          resolutionType: event.target.value,
                          confirmPayment: false,
                        })
                      }
                      disabled={saving}
                    >
                      {(RESOLUTIONS[selectedCase.incident_type] || [["waived", "Waived by administrator"]]).map(
                        ([value, label]) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        )
                      )}
                    </select>
                  </label>

                  {resolution.resolutionType === "payment_recorded" && (
                    <>
                      <label className="accountability-form-group">
                        <span>Confirmed Amount</span>

                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          required
                          value={resolution.amount}
                          onChange={(event) =>
                            setResolution({
                              ...resolution,
                              amount: event.target.value,
                            })
                          }
                          disabled={saving}
                        />
                      </label>

                      <label className="accountability-form-group accountability-confirm-check">
                        <input
                          type="checkbox"
                          required
                          checked={resolution.confirmPayment}
                          onChange={(event) =>
                            setResolution({
                              ...resolution,
                              confirmPayment: event.target.checked,
                            })
                          }
                          disabled={saving}
                        />
                        <span>
                          I confirm that staff verified this payment. The system does not calculate or impose this amount automatically.
                        </span>
                      </label>
                    </>
                  )}

                  <label className="accountability-form-group">
                    <span>Resolution Notes</span>

                    <textarea
                      value={resolution.resolutionNote}
                      onChange={(event) =>
                        setResolution({
                          ...resolution,
                          resolutionNote: event.target.value,
                        })
                      }
                      placeholder="Describe what was verified and how the case was settled."
                      required
                      minLength={5}
                      maxLength={1000}
                      rows={4}
                      disabled={saving}
                    />
                  </label>
                </form>
              )}
            </div>

            <footer className="accountability-modal-footer">
              <button
                type="button"
                className="accountability-secondary-btn"
                onClick={closeModal}
                disabled={saving}
              >
                Close
              </button>

              {admin && selectedIsActive && (
                <button
                  type="submit"
                  form="accountability-close-form"
                  className="accountability-primary-btn"
                  disabled={saving}
                >
                  <FaCheckCircle />

                  {saving
                    ? "Saving..."
                    : "Confirm and Close Case"}
                </button>
              )}
            </footer>
          </section>
        </div>
      )}
    </main>
  );
}