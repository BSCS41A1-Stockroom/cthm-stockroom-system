import { useCallback, useEffect, useRef, useState } from "react";

import "../../styles/calendar.css";
import { supabase } from "../../lib/supabase";
import { authenticatedFetch } from "../../lib/api";
import { recall, startKeeping } from "../../lib/pageCache";

import CalendarToolbar from "../../components/admin/Calendar/CalendarToolbar";
import LeftSidebar from "../../components/admin/Calendar/LeftSidebar";
import MonthView from "../../components/admin/Calendar/MonthView";
import WeekView from "../../components/admin/Calendar/WeekView";
import DayView from "../../components/admin/Calendar/DayView";
import ScheduleView from "../../components/admin/Calendar/ScheduleView";
import ActivityModal from "../../components/admin/Calendar/ActivityModal";
import DeleteModal from "../../components/admin/Calendar/DeleteModal";
import ClosureManager from "../../components/admin/Calendar/ClosureManager";
import { closureEvents } from "../../utils/closureEvents";
import { eventWindowStart } from "../../utils/calendarUtils";
import { useAuth } from "../../auth/useAuth";
import useCalendarDates from "../../hooks/useCalendarDates";

function mapEvent(event, roomNames) {
    return {
        id: event.id,
        title: event.title,
        date: event.event_date,
        start: event.start_time?.slice(0, 5) || "",
        end: event.end_time?.slice(0, 5) || "",
        type: event.event_type,
        description: event.description || "",
        roomId: event.room_id || "",
        roomName: roomNames.get(String(event.room_id)) || "",
        borrowRequestId: event.borrow_request_id,
        roomReservationId: event.room_reservation_id,
    };
}

export default function Calendar() {
    const { profile } = useAuth();

    const {
        currentMonth,
        currentYear,
        setCurrentMonth,
        setCurrentYear,
        selectedDate,
        setSelectedDate,
        goToToday,
    } = useCalendarDates();

    const [calendarView, setCalendarView] =
        useState("Month");

    const [openModal, setOpenModal] =
        useState(false);

    const [editingEvent, setEditingEvent] =
        useState(null);

    const [deletingEvent, setDeletingEvent] =
        useState(null);

    const [error, setError] =
        useState("");


    // Load only events from the first date the views can show (see eventWindowStart), not every
    // event ever recorded. Only the newest load may update the page.
    const from = eventWindowStart(currentYear, currentMonth, selectedDate);
    const [events, setEvents] = useState(() => recall(`calendar ${from}`)?.events ?? []);
    const [rooms, setRooms] = useState(() => recall(`calendar ${from}`)?.rooms ?? []);
    const latestLoad = useRef(0);

    const loadCalendar = useCallback(async () => {
        const load = ++latestLoad.current;
        const keep = startKeeping();
        try {

        const [eventsResult, roomsResult, closuresResponse] =
            await Promise.all([
                supabase
                    .from("calendar_events")
                    .select("*")
                    .gte("event_date", from)
                    .order("event_date"),

                supabase
                    .from("laboratory_rooms")
                    .select("*")
                    .eq("is_active", true)
                    .order("name"),
                authenticatedFetch("/api/calendar-closures"),
            ]);

        if (load !== latestLoad.current) return;

        const closuresBody = await closuresResponse.json();


        const queryError =
            eventsResult.error ||
            roomsResult.error || (!closuresResponse.ok ? new Error(closuresBody.message || "Unable to load calendar closures.") : null);


        if (queryError) {
            setError(queryError.message);
            return;
        }


        setError("");


        const roomNames = new Map(
            (roomsResult.data || []).map(
                (room) => [
                    String(room.id),
                    room.name
                ]
            )
        );


        const nextEvents =
            [...(eventsResult.data || []).map(
                (event) =>
                    mapEvent(event, roomNames)
            ), ...closureEvents(closuresBody.closures)];
        keep(`calendar ${from}`, { events: nextEvents, rooms: roomsResult.data || [] });
        setRooms(roomsResult.data || []);
        setEvents(nextEvents);

        } catch (loadError) {
            if (load === latestLoad.current) setError(loadError.message || "Unable to load calendar.");
        }

    }, [from]);


    useEffect(() => {

        const timer =
            window.setTimeout(
                loadCalendar,
                0
            );


        const channel =
            supabase
                .channel("calendar-sync")

                .on(
                    "postgres_changes",
                    {
                        event: "*",
                        schema: "public",
                        table: "calendar_events"
                    },
                    loadCalendar
                )

                .on(
                    "postgres_changes",
                    {
                        event: "*",
                        schema: "public",
                        table: "laboratory_rooms"
                    },
                    loadCalendar
                )

                .subscribe();


        return () => {

            window.clearTimeout(timer);

            supabase.removeChannel(
                channel
            );

        };

    }, [loadCalendar]);


    const openCreate = () => {

        setEditingEvent(null);

        setOpenModal(true);

    };


    const openEdit = (event) => {

        setEditingEvent(event);

        setOpenModal(true);

    };


    const saveEvent = async (form) => {

        const response = await authenticatedFetch(

            editingEvent
                ? `/api/calendar/events/${editingEvent.id}`
                : `/api/calendar/events`,

            {
                method:
                    editingEvent
                        ? "PUT"
                        : "POST",

                headers: {
                    "Content-Type":
                        "application/json"
                },

                body:
                    JSON.stringify(form),
            }
        );


        const result =
            await response.json();


        if (!response.ok) {

            throw new Error(
                result.reasons?.[0] ||
                result.message ||
                "Unable to save event."
            );

        }


        setOpenModal(false);

        setEditingEvent(null);

        await loadCalendar();

    };


    const deleteEvent = async (event) => {

        const response =
            await authenticatedFetch(
                `/api/calendar/events/${event.id}`,
                {
                    method: "DELETE"
                }
            );


        if (!response.ok) {

            const result =
                await response.json();

            throw new Error(
                result.message ||
                "Unable to delete event."
            );

        }


        setDeletingEvent(null);

        await loadCalendar();

    };


    return (

        <div className="calendar-page">


            {/* =========================
                PAGE HEADER
            ========================= */}

            <div className="calendar-page-header">

                <div className="calendar-page-title">

                    <h2>
                        Calendar
                    </h2>

                    <p>
                        Manage laboratory schedules, activities, and room bookings.
                    </p>

                </div>

                {profile?.role === "admin" && <ClosureManager onChange={loadCalendar} />}

            </div>


            {/* ERROR */}

            {error && (
                <p className="form-error">
                    {error}
                </p>
            )}


            {/* =========================
                CALENDAR TOOLBAR
            ========================= */}

            <CalendarToolbar

                currentMonth={currentMonth}

                currentYear={currentYear}

                setCurrentMonth={
                    setCurrentMonth
                }

                setCurrentYear={
                    setCurrentYear
                }

                onToday={goToToday}

                calendarView={
                    calendarView
                }

                setCalendarView={
                    setCalendarView
                }

                onAdd={
                    openCreate
                }

            />


            {/* =========================
                CALENDAR CONTENT
            ========================= */}

            <div className="calendar-layout">

                <LeftSidebar

                    currentMonth={
                        currentMonth
                    }

                    currentYear={
                        currentYear
                    }

                    selectedDate={
                        selectedDate
                    }

                    setSelectedDate={
                        setSelectedDate
                    }

                    events={
                        events
                    }

                />


                {calendarView === "Month" && (

                    <MonthView

                        currentMonth={
                            currentMonth
                        }

                        currentYear={
                            currentYear
                        }

                        selectedDate={
                            selectedDate
                        }

                        setSelectedDate={
                            setSelectedDate
                        }

                        events={
                            events
                        }

                        onEdit={
                            openEdit
                        }

                        onDelete={
                            setDeletingEvent
                        }

                    />

                )}


                {calendarView === "Week" && (

                    <WeekView

                        events={events}

                        selectedDate={
                            selectedDate
                        }

                    />

                )}


                {calendarView === "Day" && (

                    <DayView

                        events={events}

                        selectedDate={
                            selectedDate
                        }

                    />

                )}


                {calendarView === "Schedule" && (

                    <ScheduleView
                        events={events}
                    />

                )}

            </div>


            {/* =========================
                MODALS
            ========================= */}

            <ActivityModal

                key={
                    editingEvent?.id ??
                    "new-event"
                }

                open={
                    openModal
                }

                onClose={() =>
                    setOpenModal(false)
                }

                onSave={
                    saveEvent
                }

                editEvent={
                    editingEvent
                }

                rooms={
                    // The server also refuses rooms of another department.
                    profile?.role === "lab_custodian"
                        ? rooms.filter((room) => String(room.department_id) === String(profile.department_id))
                        : rooms
                }

            />


            <DeleteModal

                key={
                    deletingEvent?.id ??
                    "delete-event"
                }

                open={
                    Boolean(deletingEvent)
                }

                event={
                    deletingEvent
                }

                onDelete={
                    deleteEvent
                }

                onClose={() =>
                    setDeletingEvent(null)
                }

            />

        </div>

    );
}
