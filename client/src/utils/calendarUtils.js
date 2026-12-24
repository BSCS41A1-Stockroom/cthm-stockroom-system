export function formatDate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

// First date the student and admin calendars can show, so they load only events from there on:
// the Sunday of the week holding the 1st of the shown month (month grid), the Sunday of the
// selected date's week (week and day views, which can start in the month before), or today (the
// upcoming list), whichever is earliest. Later events are all loaded (the schedule list).
export function eventWindowStart(year, month, selectedDate = new Date(), today = new Date()) {
  const gridStart = new Date(year, month, 1);
  gridStart.setDate(1 - gridStart.getDay());
  const weekStart = new Date(selectedDate.getFullYear(), selectedDate.getMonth(), selectedDate.getDate() - selectedDate.getDay());
  return [formatDate(gridStart), formatDate(weekStart), formatDate(today)].sort()[0];
}

// The same day of the month in another month, or that month's last day when it is shorter.
export function dateInMonth(date, year, month) {
  const lastDay = new Date(year, month + 1, 0).getDate();
  return new Date(year, month, Math.min(date.getDate(), lastDay));
}

export function getUpcomingEvents(events = [], today = new Date(), limit = 5) {
  const currentDate = formatDate(today);
  return events
    .filter((event) => typeof event.date === "string" && event.date >= currentDate)
    .sort((left, right) => left.date.localeCompare(right.date)
      || (left.start || "").localeCompare(right.start || ""))
    .slice(0, limit);
}

export function getEvents(date, events = []) {
  return events.filter((event) => event.date === formatDate(date));
}

export function isHoliday(date, events = []) {
  return getEvents(date, events).some((event) => event.type === "holiday");
}

export function isToday(date) {
  const today = new Date();
  return today.getDate() === date.getDate()
    && today.getMonth() === date.getMonth()
    && today.getFullYear() === date.getFullYear();
}

export function isSunday(date) {
  return date.getDay() === 0;
}
