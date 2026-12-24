import { useCallback, useEffect, useRef, useState } from "react";
import { authenticatedFetch } from "../lib/api";
import { supabase } from "../lib/supabase";
import { mapProfessorData } from "../utils/professorData";

// from (optional, YYYY-MM-DD): load only calendar events on or after this date. The pages
// pass the first date they show; without it every event is loaded, as before.
// withClosures: also load holidays and school closures (closures, empty otherwise).
export default function useProfessorData({ from = null, withClosures = false } = {}) {
  const [data, setData] = useState(() => mapProfessorData());
  const [closures, setClosures] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  // Only the newest load may update the state (an older window can answer last).
  const latestLoad = useRef(0);

  const reload = useCallback(async ({ quiet = false } = {}) => {
    const load = ++latestLoad.current;
    if (!quiet) setLoading(true);
    try {
      const [borrowingResponse, calendarResponse, closureResponse] = await Promise.all([
        authenticatedFetch("/api/borrowings"),
        authenticatedFetch(from ? `/api/calendar/events?from=${encodeURIComponent(from)}` : "/api/calendar/events"),
        withClosures ? authenticatedFetch("/api/calendar-closures") : null,
      ]);
      const [borrowingBody, calendarBody, closureBody] = await Promise.all([
        borrowingResponse.json().catch(() => ({})),
        calendarResponse.json().catch(() => ({})),
        closureResponse?.json().catch(() => ({})),
      ]);
      if (load !== latestLoad.current) return;
      if (!borrowingResponse.ok) throw new Error(borrowingBody.message || "Unable to load borrowing requests.");
      if (!calendarResponse.ok) throw new Error(calendarBody.message || "Unable to load the calendar.");
      if (closureResponse && !closureResponse.ok) throw new Error(closureBody.message || "Unable to load closures.");
      setData(mapProfessorData(calendarBody.events || [], borrowingBody.requests || []));
      setClosures(closureBody?.closures || []);
      setError("");
    } catch (loadError) {
      if (load === latestLoad.current) setError(loadError.message || "Unable to load professor data.");
    } finally {
      if (load === latestLoad.current) setLoading(false);
    }
  }, [from, withClosures]);

  useEffect(() => {
    const timer = window.setTimeout(() => reload(), 0);
    const channel = supabase.channel("professor-live-data")
      .on("postgres_changes", { event: "*", schema: "public", table: "borrow_requests" }, () => reload({ quiet: true }))
      .on("postgres_changes", { event: "*", schema: "public", table: "borrow_request_authorizations" }, () => reload({ quiet: true }))
      .on("postgres_changes", { event: "*", schema: "public", table: "calendar_events" }, () => reload({ quiet: true }))
      .subscribe();
    return () => { window.clearTimeout(timer); supabase.removeChannel(channel); };
  }, [reload]);

  return { ...data, closures, loading, error, reload };
}
