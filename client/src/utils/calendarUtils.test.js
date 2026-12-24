import test from "node:test";
import assert from "node:assert/strict";
import { dateInMonth, eventWindowStart, formatDate, getUpcomingEvents } from "./calendarUtils.js";

test("upcoming events exclude past dates and list the nearest events first", () => {
  const events = [
    { id: 1, date: "2026-01-01" },
    { id: 2, date: "2027-01-01" },
    { id: 3, date: "2026-09-23", start: "14:00" },
    { id: 4, date: "2026-09-22" },
    { id: 5, date: "2026-09-23", start: "09:00" },
  ];
  assert.deepEqual(
    getUpcomingEvents(events, new Date(2026, 8, 22), 3).map((event) => event.id),
    [4, 5, 3]
  );
  assert.equal(events[0].id, 1);
});

test("a date moved to another month keeps its day, or takes the last day of a shorter month", () => {
  const moved = (date, year, month) => formatDate(dateInMonth(date, year, month));
  assert.equal(moved(new Date(2026, 9, 15), 2026, 10), "2026-11-15");
  assert.equal(moved(new Date(2026, 9, 31), 2026, 10), "2026-11-30");
  assert.equal(moved(new Date(2027, 0, 31), 2027, 1), "2027-02-28");
  assert.equal(moved(new Date(2028, 0, 31), 2028, 1), "2028-02-29");
  assert.equal(moved(new Date(2026, 11, 31), 2027, 0), "2027-01-31");
});

test("the calendars load events from the earliest date any of their views can show", () => {
  const today = new Date(2026, 11, 22); // Tuesday 22 December 2026
  // Month grid: December 2026 starts on a Tuesday, so the grid starts on Sunday 29 November.
  assert.equal(eventWindowStart(2026, 11, today, today), "2026-11-29");
  // November 2026 starts on a Sunday: no days of October are shown.
  assert.equal(eventWindowStart(2026, 10, new Date(2026, 10, 15), today), "2026-11-01");
  // A future month never starts after today, so the upcoming list stays complete.
  assert.equal(eventWindowStart(2027, 2, new Date(2027, 2, 10), today), "2026-12-22");
  // Week and day views follow the selected date, which may be in an earlier month than the grid.
  assert.equal(eventWindowStart(2026, 11, new Date(2026, 9, 10), today), "2026-10-04");
  // Across the year boundary: January 2027 starts on a Friday.
  assert.equal(eventWindowStart(2027, 0, new Date(2026, 11, 1), new Date(2027, 0, 20)), "2026-11-29");
  assert.equal(eventWindowStart(2027, 0, new Date(2027, 0, 20), new Date(2027, 0, 20)), "2026-12-27");
});
