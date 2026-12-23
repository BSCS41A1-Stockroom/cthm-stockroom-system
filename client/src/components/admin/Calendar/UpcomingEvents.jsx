import { getUpcomingEvents } from "../../../utils/calendarUtils";

const DAY = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

// "2026-12-25" -> "Fri, Dec 25, 2026"; anything else is shown as it came.
function dayLabel(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? ""));
    return match ? DAY.format(new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))) : value;
}

export default function UpcomingEvents({ events }) {

    const upcoming = getUpcomingEvents(events);

    return (

        <div className="sidebar-card">

            <h3>Upcoming Events</h3>

            {upcoming.map(event => (

                <div
                    key={event.id}
                    className="upcoming-item"
                >

                    <span className={`event-dot ${event.type}`}></span>

                    <div>

                        <strong>{event.title}</strong>

                        <p>{dayLabel(event.date)}</p>

                    </div>

                </div>

            ))}

            {upcoming.length === 0 && (

                <p>No upcoming events.</p>

            )}

        </div>

    );

}
