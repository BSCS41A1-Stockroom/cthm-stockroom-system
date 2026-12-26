import { useCallback, useEffect, useRef, useState } from "react";

import "../../styles/calendar.css";

import CalendarToolbar from "../../components/student/calendar/CalendarToolbar";
import LeftSidebar from "../../components/student/calendar/LeftSidebar";

import MonthView from "../../components/student/calendar/MonthView";
import WeekView from "../../components/student/calendar/WeekView";
import DayView from "../../components/student/calendar/DayView";
import ScheduleView from "../../components/student/calendar/ScheduleView";
import { supabase } from "../../lib/supabase";
import { authenticatedFetch } from "../../lib/api";
import { recall, startKeeping } from "../../lib/pageCache";
import { closureEvents } from "../../utils/closureEvents";
import { eventWindowStart } from "../../utils/calendarUtils";
import useCalendarDates from "../../hooks/useCalendarDates";

export default function Calendar() {

  const {
    currentMonth,
    currentYear,
    setCurrentMonth,
    setCurrentYear,
    selectedDate,
    setSelectedDate,
    goToToday,
  } = useCalendarDates();

  const [calendarView, setCalendarView] = useState("Month");

  // Load only events from the first date the views can show (see eventWindowStart), not every
  // event ever recorded. Only the newest load may update the page.
  const from = eventWindowStart(currentYear, currentMonth, selectedDate);
  const [events, setEvents] = useState(() => recall(`calendar ${from}`) ?? []);
  const latestLoad = useRef(0);

  const loadEvents = useCallback(async () => {
    const load = ++latestLoad.current;
    const keep = startKeeping();
    try {
      const [eventsResult, closureResponse] = await Promise.all([
        supabase.from("calendar_events").select("*").gte("event_date", from).order("event_date"),
        authenticatedFetch("/api/calendar-closures"),
      ]);
      if (load !== latestLoad.current) return;
      if (eventsResult.error) throw eventsResult.error;
      const closureBody = await closureResponse.json();
      if (!closureResponse.ok) throw new Error(closureBody.message || "Unable to load closures.");
      const next = [...(eventsResult.data || []).map((event) => ({
        id: event.id,
        title: event.title,
        date: event.event_date,
        start: event.start_time?.slice(0, 5) || "",
        end: event.end_time?.slice(0, 5) || "",
        type: event.event_type,
        description: event.description || "",
      })), ...closureEvents(closureBody.closures)];
      keep(`calendar ${from}`, next);
      setEvents(next);
    } catch (error) { console.error("Unable to load calendar:", error); }
  }, [from]);

  useEffect(() => {
    const timer = window.setTimeout(loadEvents, 0);
    const channel = supabase
      .channel("student-calendar-sync")
      .on("postgres_changes", { event: "*", schema: "public", table: "calendar_events" }, loadEvents)
      .subscribe();
    return () => {
      window.clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [loadEvents]);

  return (

    <div className="calendar-page">

      <header className="calendar-page-header">
        <div className="calendar-page-title">
          <h2>Calendar</h2>
          <p>See holidays, closures and your own borrowing dates.</p>
        </div>
      </header>

      <CalendarToolbar
          currentMonth={currentMonth}
          currentYear={currentYear}
          setCurrentMonth={setCurrentMonth}
          setCurrentYear={setCurrentYear}
          onToday={goToToday}

          calendarView={calendarView}
          setCalendarView={setCalendarView}
      />

      <div className="calendar-layout">

      <LeftSidebar
          currentMonth={currentMonth}
          currentYear={currentYear}
          selectedDate={selectedDate}
          setSelectedDate={setSelectedDate}
          events={events}
      />

        {calendarView === "Month" && (

            <MonthView
                currentMonth={currentMonth}
                currentYear={currentYear}
                selectedDate={selectedDate}
                setSelectedDate={setSelectedDate}
                events={events}
            />

        )}

        {calendarView === "Week" && (

            <WeekView
                selectedDate={selectedDate}
                events={events}
            />

        )}

        {calendarView === "Day" && (

            <DayView
                selectedDate={selectedDate}
                events={events}
            />

        )}

        {calendarView === "Schedule" && (

            <ScheduleView events={events} />

        )}

      </div>

    </div>

  );

}
