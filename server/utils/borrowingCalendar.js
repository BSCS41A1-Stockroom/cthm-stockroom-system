"use strict";

// Round 14 (2026-12-23): the calendar writes of a release and of a return, each in one statement
// instead of two. The originals (in updateBorrowRequestStatus and processBorrowingReturn at commit
// c977f13) are kept in benchmarks/receiptTailBaseline.js; titles, dates and descriptions are built
// exactly as there.

// A release: the borrowing day, then the return deadline, in one upsert. The rows are proposed in
// the original order, so a new row gets the same id. On a conflict the borrowing row takes the new
// title, date and description and the deadline row only the new date, as the two upserts did.
const RELEASE_CALENDAR = `INSERT INTO calendar_events (title, event_date, event_type, description, borrow_request_id)
     VALUES ($1, (now() AT TIME ZONE 'Asia/Manila')::date, 'borrowing', $2, $3),
            ($4, $5::date, 'return_due', $6, $3)
     ON CONFLICT (borrow_request_id, event_type)
     WHERE borrow_request_id IS NOT NULL AND event_type IN ('borrowing', 'return_due')
     DO UPDATE SET
       title = CASE WHEN excluded.event_type = 'borrowing' THEN excluded.title ELSE calendar_events.title END,
       event_date = excluded.event_date,
       description = CASE WHEN excluded.event_type = 'borrowing' THEN excluded.description ELSE calendar_events.description END,
       updated_at = now()`;

// A return: its event and, when the return completes the request ($6), the removal of the return
// deadline. The deadline is never the inserted row (a return's event is return_completed or
// return_partial), so the order of the two changes does not matter.
const RETURN_CALENDAR = `WITH removed_deadline AS (
       DELETE FROM calendar_events WHERE $6::boolean AND borrow_request_id = $4 AND event_type = 'return_due'
     )
     INSERT INTO calendar_events (title, event_date, event_type, description, borrow_request_id, borrowing_return_id)
     VALUES ($1, (now() AT TIME ZONE 'Asia/Manila')::date, $2, $3, $4, $5)`;

// request: the locked borrow_requests row; itemsResult: the request's items (inventory_id, quantity).
function releaseCalendarValues({ requestId, request, itemsResult }) {
  return [
    `Borrowed: BR-${String(requestId).padStart(3, "0")}`,
    `${request.student_name} borrowed ${
      itemsResult.rows
        .map((item) => `item #${item.inventory_id} × ${item.quantity}`)
        .join("; ")
    }. Return due ${request.return_date.toISOString?.().slice(0, 10) || request.return_date}.`,
    requestId,
    `Return due: BR-${String(requestId).padStart(3, "0")}`,
    request.return_date,
    "Return all outstanding items by this date.",
  ];
}

function returnCalendarValues({ requestId, complete, returnedUnits, returnedItems, returnId }) {
  return [
    `${complete ? "Returned" : "Partial return"}: BR-${String(requestId).padStart(3, "0")}`,
    complete ? "return_completed" : "return_partial",
    `${returnedUnits} unit(s) accounted for (${returnedItems}). ${complete ? "All items returned." : "Outstanding items remain."}`,
    requestId,
    returnId,
    complete,
  ];
}

async function releaseCalendar(client, release) {
  await client.query(RELEASE_CALENDAR, releaseCalendarValues(release));
}

async function returnCalendar(client, done) {
  await client.query(RETURN_CALENDAR, returnCalendarValues(done));
}

module.exports = { RELEASE_CALENDAR, RETURN_CALENDAR, releaseCalendar, releaseCalendarValues, returnCalendar, returnCalendarValues };
