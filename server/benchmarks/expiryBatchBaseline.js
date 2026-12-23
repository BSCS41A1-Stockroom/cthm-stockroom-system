"use strict";
// Round 11 (2026-12-23): the original request expiry, kept for the benchmark, the equivalence test
// and the demo. processExpiredRequests as it was in controllers/overdueController.js at commit
// 24331fd (byte for byte below the require lines): after the try-lock and the SELECT ... FOR
// UPDATE of the due requests, five or six statements per expired request (lock its items, give
// back its reservations, mark it Expired, delete its calendar events, notify the student when the
// request has an account, write an audit entry). The nightly job and the lazy expiry
// (expireDueRequests, round 10) both call it.
const pool = require("../config/db");
const { writeAuditLog } = require("../utils/auditLog");
const { releaseReservedItems } = require("../utils/reservations");

async function processExpiredRequests(databasePool = pool) {
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    const lock = await client.query(
      "SELECT pg_try_advisory_xact_lock(hashtextextended('request-expiration', 0)) AS acquired"
    );
    if (!lock.rows[0]?.acquired) {
      await client.query("ROLLBACK");
      return { processed: 0, notificationsCreated: 0, skipped: true };
    }
    const expired = await client.query(
      `SELECT id, user_id, status FROM public.borrow_requests
        WHERE status IN ('Pending','Validated','Approved')
          AND borrow_date < (now() AT TIME ZONE 'Asia/Manila')::date
        ORDER BY id FOR UPDATE`
    );
    let notificationsCreated = 0;
    for (const request of expired.rows) {
      const items = await client.query(
        `SELECT inventory_id, quantity FROM public.borrow_request_items WHERE request_id=$1 ORDER BY inventory_id FOR UPDATE`, [request.id]
      );
      await releaseReservedItems(client, items.rows, () => `Inventory reservation is inconsistent for expired request '${request.id}'.`);
      await client.query(`UPDATE public.borrow_requests SET status='Expired', updated_at=now() WHERE id=$1`, [request.id]);
      await client.query(`DELETE FROM public.calendar_events WHERE borrow_request_id=$1`, [request.id]);
      if (request.user_id) {
        const notice = await client.query(
          `INSERT INTO public.notifications
            (recipient_user_id, type, title, message, related_path, entity_type, entity_id, notification_key)
           VALUES ($1, 'borrowing_expired', 'Borrowing request expired', $2, '/my-requests', 'borrowing_request', $3, $4)
           ON CONFLICT (notification_key) WHERE notification_key IS NOT NULL DO NOTHING RETURNING id`,
          [request.user_id, `BR-${String(request.id).padStart(3, "0")} was not completed before its scheduled borrowing date passed. Its reservation has been released.`, String(request.id), `request-expired:${request.id}:${request.user_id}`]
        );
        notificationsCreated += notice.rowCount;
      }
      await writeAuditLog(client, null, { action: "borrowing_request_expired", entityType: "borrowing_request", entityId: request.id, oldValues: { status: request.status }, newValues: { status: "Expired" }, metadata: { source: "automatic_cleanup" } });
    }
    await client.query("COMMIT");
    return { processed: expired.rowCount, notificationsCreated, skipped: false };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}

module.exports = { processExpiredRequests };
