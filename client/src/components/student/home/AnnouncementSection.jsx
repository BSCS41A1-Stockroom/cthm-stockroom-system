import { useCallback, useEffect, useState } from "react";
import { authenticatedFetch } from "../../../lib/api";
import { recall, startKeeping } from "../../../lib/pageCache";
import { supabase } from "../../../lib/supabase";

function announcementDate(value) {
  return new Intl.DateTimeFormat("en-PH", {
    timeZone: "Asia/Manila", year: "numeric", month: "long", day: "numeric",
  }).format(new Date(value));
}

export default function AnnouncementSection() {
  const [announcements, setAnnouncements] = useState(() => recall("/api/announcements") ?? []);
  const [loading, setLoading] = useState(() => !recall("/api/announcements"));
  const [error, setError] = useState("");

  const loadAnnouncements = useCallback(async () => {
    const keep = startKeeping();
    try {
      const response = await authenticatedFetch("/api/announcements");
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || "Unable to load announcements.");
      keep("/api/announcements", result.announcements || []);
      setAnnouncements(result.announcements || []);
      setError("");
    } catch (loadError) {
      setError(loadError.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(loadAnnouncements, 0);
    const channel = supabase.channel("student-home-announcements")
      .on("postgres_changes", { event: "*", schema: "public", table: "announcements" }, loadAnnouncements)
      .subscribe();
    return () => {
      window.clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [loadAnnouncements]);

  return (
    <section className="panel" aria-labelledby="home-news-title">
      <div className="panel-head"><h2 id="home-news-title">Announcements</h2></div>
      {loading && <p className="panel-empty">Loading announcements...</p>}
      {!loading && error && <p className="panel-empty" role="alert">{error}</p>}
      {!loading && !error && announcements.length === 0 && <p className="panel-empty">No announcements have been published.</p>}
      {announcements.length > 0 && <ul className="home-news">
        {announcements.map((item) => (
          <li key={item.id}>
            <h3>{item.title}</h3>
            <p>{item.description}</p>
            <time dateTime={item.published_at}>{announcementDate(item.published_at)}</time>
          </li>
        ))}
      </ul>}
    </section>
  );
}
