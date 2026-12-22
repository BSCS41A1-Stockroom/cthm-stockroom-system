import test from "node:test";
import assert from "node:assert/strict";
import { calendarWindowStart, dateInTimeZone, mapProfessorData, timeLabel } from "./professorData.js";

test("joins calendar events to their live borrowing request", () => {
  const result = mapProfessorData([{ id: 9, event_date: "2026-09-20", start_time: "09:00:00", end_time: "11:00:00", borrow_request_id: 4, room_name: "Lab 1", title: "Borrowing" }],
    [{ id: 4, status: "approved", authorizationStatus: "authorized", studentName: "Ana Cruz", studentId: "S-1", purpose: "Practical", items: [{ inventoryId: 2, name: "Plate", quantity: 3 }] }]);
  assert.equal(result.events[0].student, "Ana Cruz");
  assert.equal(result.events[0].items[0].quantity, 3);
  assert.equal(result.events[0].room, "Lab 1");
});

test("counts only awaiting pending requests for professor review", () => {
  const result = mapProfessorData([], [
    { id: 1, status: "pending", authorizationStatus: "awaiting" },
    { id: 2, status: "validated", authorizationStatus: "authorized" },
    { id: 3, status: "pending", authorizationStatus: "rejected" },
  ]);
  assert.deepEqual(result.pending.map((request) => request.id), [1]);
  assert.equal(timeLabel("13:05:00"), "1:05 PM");
  assert.equal(timeLabel(null), "All day");
  assert.equal(dateInTimeZone(new Date("2026-09-18T16:30:00.000Z")), "2026-09-19");
});

test("calendar window starts on the Sunday of the week holding the 1st, never after today", () => {
  // December 2026 starts on a Tuesday; the week view can show Sunday 29 November.
  assert.equal(calendarWindowStart(2026, 11, "2026-12-22"), "2026-11-29");
  // A month starting on a Sunday starts on its 1st.
  assert.equal(calendarWindowStart(2026, 10, "2026-12-22"), "2026-11-01");
  // Earlier months and year boundaries (January 2027 starts on a Friday).
  assert.equal(calendarWindowStart(2026, 5, "2026-12-22"), "2026-05-31");
  assert.equal(calendarWindowStart(2027, 0, "2026-12-22"), "2026-12-22");
  // Future months still include today, so upcoming events stay complete.
  assert.equal(calendarWindowStart(2027, 2, "2026-12-22"), "2026-12-22");
});
