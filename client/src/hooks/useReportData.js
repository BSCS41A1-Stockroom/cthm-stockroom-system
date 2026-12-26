import { useCallback, useEffect, useRef, useState } from "react";
import { authenticatedFetch } from "../lib/api";
import { recall, startKeeping } from "../lib/pageCache";
import { supabase } from "../lib/supabase";

export function useReportData(from, to) {
  const path = `/api/reports/summary?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const requestSequence = useRef(0);

  const refresh = useCallback(async () => {
    const sequence = ++requestSequence.current;
    const keep = startKeeping();
    setLoading(true);
    try {
      const response = await authenticatedFetch(path);
      const responseText = await response.text();
      let result = {};
      try {
        result = responseText ? JSON.parse(responseText) : {};
      } catch {
        throw new Error(response.ok ? "The server returned an invalid response." : "Unable to load report data.");
      }
      if (!response.ok) throw new Error(result.reasons?.[0] || result.message || "Unable to load report data.");
      if (sequence === requestSequence.current) {
        keep(path, result);
        setData(result);
        setError("");
      }
    } catch (requestError) {
      if (sequence === requestSequence.current) setError(requestError.message);
    } finally {
      if (sequence === requestSequence.current) setLoading(false);
    }
  }, [path]);

  useEffect(() => {
    let refreshTimer = window.setTimeout(refresh, 0);
    const scheduleRefresh = () => {
      window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(refresh, 150);
    };
    const refreshWhenVisible = () => { if (document.visibilityState === "visible") scheduleRefresh(); };
    window.addEventListener("focus", scheduleRefresh);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    const channel = supabase
      .channel(`reporting-${from}-${to}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "borrow_requests" }, scheduleRefresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "borrow_request_items" }, scheduleRefresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "inventory" }, scheduleRefresh)
      .subscribe();

    return () => {
      window.clearTimeout(refreshTimer);
      window.removeEventListener("focus", scheduleRefresh);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      supabase.removeChannel(channel);
    };
  }, [from, refresh, to]);

  const dataMatchesRange = data?.range?.from === from && data?.range?.to === to;
  return { data: dataMatchesRange ? data : recall(path), loading, error, refresh };
}
