import { useEffect, useState } from "react";
import { FaCalendarAlt, FaPlus } from "react-icons/fa";
import { Link } from "react-router-dom";
import "../../styles/home.css";
import { useAuth } from "../../auth/useAuth";
import StatRow from "../../components/common/StatRow";
import AnnouncementSection from "../../components/student/home/AnnouncementSection";
import { authenticatedFetch } from "../../lib/api";
import { recall, startKeeping } from "../../lib/pageCache";
import { supabase } from "../../lib/supabase";
import { inventoryTotals } from "../../utils/inventoryAvailability";
import { stageLabel } from "../../utils/requestWorkflow";

const OPEN = ["pending", "validated", "approved", "borrowed"];
// The API sends lowercase statuses ("pending", "validated", "approved", "borrowed", ...).
const statusOf = (request) => String(request.status ?? "").toLowerCase();

function manilaDate(offsetDays = 0) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(date);
}

const shortDate = (value) => new Date(`${String(value).slice(0, 10)}T00:00:00`).toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric" });

export default function Home() {
  const { profile } = useAuth();
  const [requests, setRequests] = useState(() => recall("/api/borrowings") ?? []);
  const [available, setAvailable] = useState(() => recall("available-units"));
  const [state, setState] = useState(() => (recall("/api/borrowings") ? "ready" : "loading"));

  useEffect(() => {
    let active = true;
    async function load() {
      const keep = startKeeping();
      const fail = () => { setRequests([]); setState("error"); };
      try {
        const [inventoryResult, response] = await Promise.all([
          supabase.from("inventory").select("quantity, additional_qty, replaces, missing, breakage, defective, total_loss, reserved_quantity, borrowed_quantity"),
          authenticatedFetch("/api/borrowings"),
        ]);
        const result = await response.json();
        if (!active) return;
        if (inventoryResult.error || !response.ok) { fail(); return; }
        const units = (inventoryResult.data || []).reduce((sum, item) => sum + inventoryTotals(item).available, 0);
        keep("/api/borrowings", result.requests || []);
        keep("available-units", units);
        setRequests(result.requests || []);
        setAvailable(units);
        setState("ready");
      } catch {
        if (active) fail();
      }
    }
    load();
    return () => { active = false; };
  }, []);

  const open = requests.filter((request) => OPEN.includes(statusOf(request)));
  const dueTomorrow = open.filter((request) => statusOf(request) === "borrowed" && request.returnDate === manilaDate(1)).length;
  const show = (value) => (state === "ready" ? value : "–");

  return (
    <div className="home-page">
      <header className="page-head">
        <div>
          <h1>Welcome back{profile?.full_name ? `, ${profile.full_name}` : ""}</h1>
          <p>See what you have borrowed and what needs your attention.</p>
        </div>
        <div className="page-head-actions">
          <Link className="ui-button" to="/calendar"><FaCalendarAlt aria-hidden="true" /> Calendar</Link>
          <Link className="ui-button primary" to="/borrowing"><FaPlus aria-hidden="true" /> New borrow request</Link>
        </div>
      </header>

      <StatRow label="Your numbers" items={[
        { label: "Open requests", value: show(open.length), note: "Not yet returned or closed" },
        { label: "Due tomorrow", value: show(dueTomorrow), note: "Borrowed items to return" },
        { label: "Available units", value: show(available ?? "–"), note: "In the stockroom now" },
      ]} />

      <div className="home-columns">
        <section className="panel" aria-labelledby="home-requests-title">
          <div className="panel-head"><h2 id="home-requests-title">Your open requests</h2><Link to="/my-requests">See all</Link></div>
          {state === "loading" && <p className="panel-empty">Loading your requests...</p>}
          {state === "error" && <p className="panel-empty" role="alert">Your requests could not be loaded. Refresh the page to try again.</p>}
          {state === "ready" && open.length === 0 && <p className="panel-empty">You have no open requests. Start one when you need equipment for class.</p>}
          {open.length > 0 && <ul className="home-requests">
            {open.slice(0, 5).map((request) => (
              <li key={request.id}>
                <div>
                  <strong>{(request.items || []).map((item) => item.name).join(", ") || "No items"}</strong>
                  <span>{shortDate(request.borrowDate)} to {shortDate(request.returnDate)}</span>
                </div>
                <span className={`status-badge ${statusOf(request)}`}>{stageLabel(request)}{request.overdue ? ", overdue" : ""}</span>
              </li>
            ))}
          </ul>}
        </section>
        <AnnouncementSection />
      </div>
    </div>
  );
}
