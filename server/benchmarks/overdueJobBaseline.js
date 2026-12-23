"use strict";
// 2026-12-23: the daily overdue job's two notification steps exactly as they were before
// round 6 (controllers/overdueController.js at commit 9ef5193, lines 15-169, copied byte for
// byte below). They send one statement per overdue request (and per reminder), so the work
// grows with N round trips inside one locking transaction. Kept only as the benchmark and
// equivalence baseline; the app runs the set-based versions in overdueController.js.
// Do not edit the copied functions.
const pool = { connect() { throw new Error("overdueJobBaseline: pass a pool"); } };
const { queries: deadlineReminderQueries } = require("../utils/deadlineReminderQueries");
const { writeAuditLog } = require("../utils/auditLog");

async function processOverdueBorrowings(databasePool = pool) {
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    const lock = await client.query(
      "SELECT pg_try_advisory_xact_lock(hashtextextended('overdue-monitoring', 0)) AS acquired"
    );
    if (!lock.rows[0]?.acquired) {
      await client.query("ROLLBACK");
      return { processed: 0, notificationsCreated: 0, skipped: true };
    }

    const overdueResult = await client.query(
      `SELECT request.id, request.user_id, request.student_name,
              request.return_date::text AS return_date,
              request.overdue_detected_at,
              ((now() AT TIME ZONE 'Asia/Manila')::date - request.return_date)::integer AS days_overdue,
              (now() AT TIME ZONE 'Asia/Manila')::date::text AS notification_date
         FROM public.borrow_requests request
        WHERE request.status = 'Borrowed'
          AND request.return_date < (now() AT TIME ZONE 'Asia/Manila')::date
        ORDER BY request.id
        FOR UPDATE`
    );

    let notificationsCreated = 0;
    for (const request of overdueResult.rows) {
      const requestCode = `BR-${String(request.id).padStart(3, "0")}`;
      const dayLabel = `${request.days_overdue} day${request.days_overdue === 1 ? "" : "s"}`;

      if (request.user_id) {
        const studentNotice = await client.query(
          `INSERT INTO public.notifications
            (recipient_user_id, type, title, message, related_path, entity_type, entity_id, notification_key)
           VALUES ($1, 'borrowing_overdue', 'Borrowing return overdue', $2,
                   '/my-requests', 'borrowing_request', $3, $4)
           ON CONFLICT (notification_key) WHERE notification_key is not null DO NOTHING
           RETURNING id`,
          [request.user_id, `${requestCode} is ${dayLabel} overdue. Please return all outstanding items.`,
            String(request.id), `overdue:${request.id}:${request.notification_date}:student:${request.user_id}`]
        );
        notificationsCreated += studentNotice.rowCount;
      }

      const staffNotices = await client.query(
        `INSERT INTO public.notifications
          (recipient_user_id, type, title, message, related_path, entity_type, entity_id, notification_key)
         SELECT profile.user_id, 'borrowing_overdue', 'Overdue borrowing detected', $1,
                CASE WHEN profile.role = 'professor' THEN '/professor/requests' ELSE '/admin/requests' END,
                'borrowing_request', $2,
                'overdue:' || $2 || ':' || $3 || ':staff:' || profile.user_id
           FROM public.borrow_requests borrowing
           JOIN public.profiles profile ON profile.is_active = true
            AND (profile.role = 'admin'
              OR (profile.role = 'staff' AND profile.department_id = borrowing.department_id)
              OR (profile.role = 'professor' AND profile.user_id = borrowing.assigned_professor_user_id))
          WHERE borrowing.id = ($2::text)::bigint
         ON CONFLICT (notification_key) WHERE notification_key is not null DO NOTHING
         RETURNING id`,
        [`${requestCode} for ${request.student_name} is ${dayLabel} overdue.`, String(request.id), request.notification_date]
      );
      notificationsCreated += staffNotices.rowCount;

      if (!request.overdue_detected_at) {
        const cases = await client.query(
          `INSERT INTO public.accountability_cases
            (request_id,inventory_id,user_id,incident_type,affected_quantity,description,evidence_notes)
           SELECT request.id,item.inventory_id,request.user_id,'overdue',
                  GREATEST(item.quantity-COALESCE(returned.accounted,0),1),
                  $2,$3
             FROM public.borrow_requests request
             JOIN public.borrow_request_items item ON item.request_id=request.id
             LEFT JOIN (SELECT request_id,inventory_id,SUM(good_quantity+damaged_quantity+missing_quantity)::integer accounted
                          FROM public.borrowing_return_items GROUP BY request_id,inventory_id) returned
                    ON returned.request_id=request.id AND returned.inventory_id=item.inventory_id
            WHERE request.id=$1 AND item.quantity>COALESCE(returned.accounted,0)
           ON CONFLICT (request_id,inventory_id,incident_type) WHERE incident_type='overdue' DO NOTHING
           RETURNING id,case_number`,
          [request.id,`${requestCode} passed its required return date with items still outstanding.`,`${request.days_overdue} day(s) overdue when first detected.`]
        );
        for (const accountability of cases.rows) {
          await writeAuditLog(client,null,{ action:"accountability_case_created",entityType:"accountability_case",entityId:accountability.id,newValues:{caseNumber:accountability.case_number,requestId:request.id,incidentType:"overdue"},metadata:{source:"scheduled_job"} });
        }
        await writeAuditLog(client, null, {
          action: "borrowing_overdue_detected",
          entityType: "borrowing_request",
          entityId: request.id,
          newValues: { returnDate: request.return_date, daysOverdue: request.days_overdue },
          metadata: { source: "scheduled_job" },
        });
      }

      await client.query(
        `UPDATE public.borrow_requests
            SET overdue_detected_at = COALESCE(overdue_detected_at, now()),
                last_overdue_notified_on = (now() AT TIME ZONE 'Asia/Manila')::date,
                overdue_resolved_at = null,
                updated_at = now()
          WHERE id = $1`,
        [request.id]
      );
    }

    await client.query("COMMIT");
    return { processed: overdueResult.rowCount, notificationsCreated, skipped: false };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function processUpcomingDeadlines(databasePool = pool) {
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    const lock = await client.query(
      "SELECT pg_try_advisory_xact_lock(hashtextextended('return-deadline-warnings', 0)) AS acquired"
    );
    if (!lock.rows[0]?.acquired) {
      await client.query("ROLLBACK");
      return { processed: 0, notificationsCreated: 0, skipped: true };
    }

    const upcomingResult = await client.query(
      // Original SQL on purpose: once migration 050 adds the (request_id, inventory_id) item
      // index, PostgreSQL already reads return history per request item here, and the
      // hand-written rewrite (deadlineReminderQueries.optimized) was not faster (2026-12-22).
      deadlineReminderQueries.baseline
    );

    let notificationsCreated = 0;
    for (const request of upcomingResult.rows) {
      const requestCode = `BR-${String(request.id).padStart(3, "0")}`;
      const message = request.days_remaining === 0
        ? `${requestCode} is due today (${request.due_date}). ${request.units_outstanding} unit(s) remain outstanding.`
        : `${requestCode} is due in ${request.days_remaining} day(s) (${request.due_date}). ${request.units_outstanding} unit(s) remain outstanding.`;
      const notice = await client.query(
        `INSERT INTO public.notifications
          (recipient_user_id, type, title, message, related_path, entity_type, entity_id, notification_key)
         VALUES ($1, 'borrowing_due_soon', $2, $3, '/my-requests',
                 'borrowing_request', $4, $5)
         ON CONFLICT (notification_key) WHERE notification_key IS NOT NULL DO NOTHING
         RETURNING id`,
        [request.user_id, request.days_remaining === 0 ? "Borrowing due today" : "Borrowing return reminder",
          message, String(request.id), `return-due:${request.id}:${request.due_date}:${request.days_remaining}:${request.user_id}`]
      );
      notificationsCreated += notice.rowCount;
    }

    await client.query("COMMIT");
    return { processed: upcomingResult.rowCount, notificationsCreated, skipped: false };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

module.exports = { processOverdueBorrowings, processUpcomingDeadlines };
