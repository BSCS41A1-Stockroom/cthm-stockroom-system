"use strict";
// Round 7 (2026-12-23): the borrowing write path as it was before round 7 (commit 8d8dccb),
// kept so the benchmark and the integration test can run the original next to the new code.
// The function bodies below are copied unchanged from that commit; only the wrappers that
// make the two inline loops callable (originalReserveRequestItems, originalNotifyClosureImpact)
// are new. Not used by the app.
const { datesBetween } = require("../utils/calendarClosures");
const { isValidDate } = require("../algorithms/borrowingValidation");
const { scheduleBounds, schedulesOverlap } = require("../utils/scheduleIntervals");
const { notifyUser } = require("../utils/notifications");

// utils/calendarClosures.js: one statement per lock (1 + number of dates).
async function lockClosureDates(client, startDate, endDate) {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", ["calendar-closures:global"]);
  for (const date of datesBetween(startDate, endDate)) {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`calendar-closure:${date}`]);
  }
}

// utils/calendarClosures.js: the closure check every borrowing path runs, on the original locks.
async function findClosure(client, dates, departmentId = null) {
  const uniqueDates = Array.isArray(dates) ? [...new Set(dates.filter(isValidDate))].sort() : [];
  const schedule = Array.isArray(dates)
    ? { borrowDate: uniqueDates[0], returnDate: uniqueDates.at(-1) }
    : dates;
  if (!scheduleBounds(schedule)) return null;
  await lockClosureDates(client, schedule.borrowDate ?? schedule.borrow_date, schedule.returnDate ?? schedule.return_date);
  const result = await client.query(
    `SELECT id, title, start_date, end_date, start_time, end_time, source_kind
       FROM public.calendar_closures
      WHERE is_active=true
        AND start_date <= $2::date AND end_date >= $1::date
        AND (department_id IS NULL OR department_id=$3::bigint)
      ORDER BY start_date, id`,
    [schedule.borrowDate ?? schedule.borrow_date, schedule.returnDate ?? schedule.return_date, departmentId]
  );
  return result.rows.find((closure) => schedulesOverlap(schedule, closure)) || null;
}

// controllers/borrowController.js withValidation: an INSERT and an UPDATE per item.
async function originalReserveRequestItems(client, requestId, items) {
  const savedRequest = { id: requestId };
  const request = { items };
    for (const item of request.items) {
      await client.query(
        `INSERT INTO borrow_request_items (request_id, inventory_id, quantity)
         VALUES ($1, $2, $3)`,
        [savedRequest.id, item.inventoryId, item.quantity]
      );

      await client.query(
        `UPDATE inventory
            SET reserved_quantity = reserved_quantity + $1,
                updated_at = now()
          WHERE id = $2`,
        [item.quantity, item.inventoryId]
      );
    }
}

// controllers/closureController.js createClosure: one INSERT per notice.
async function originalNotifyClosureImpact(client, overlapping, title) {
    for (const request of overlapping) {
      const message = request.status === "Borrowed"
        ? `The date of your active borrowing is affected by ${title}. Contact the stockroom about the return arrangement.`
        : `Your borrowing schedule is affected by ${title}. Contact your professor to arrange a new date; this request has not been moved automatically.`;
      await notifyUser(client, request.user_id, {
        type: "calendar_disruption", title: "Borrowing schedule affected", message,
        relatedPath: "/my-requests", entityType: "borrowing_request", entityId: request.id,
      });
      if (request.assigned_professor_user_id && request.status !== "Borrowed") {
        await notifyUser(client, request.assigned_professor_user_id, {
          type: "calendar_disruption", title: "Student schedule affected",
          message: `A borrowing request is affected by ${title}. Please coordinate a replacement date with the student.`,
          relatedPath: "/professor/requests", entityType: "borrowing_request", entityId: request.id,
        });
      }
    }
}

module.exports = { lockClosureDates, findClosure, originalReserveRequestItems, originalNotifyClosureImpact };
