"use strict";

const crypto = require("node:crypto");
const pool = require("../config/db");
const { queries: deadlineReminderQueries } = require("../utils/deadlineReminderQueries");

function authorizedCronRequest(authorization, secret = process.env.CRON_SECRET) {
  if (!secret || typeof authorization !== "string" || !authorization.startsWith("Bearer ")) return false;
  const supplied = Buffer.from(authorization.slice(7), "utf8");
  const expected = Buffer.from(secret, "utf8");
  return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
}

const requestCode = (id) => `BR-${String(id).padStart(3, "0")}`;

// Round 6 (2026-12-23): set-based. The original sent one to five statements per overdue
// request inside this locking transaction (benchmarks/overdueJobBaseline.js keeps it); this
// sends one statement per kind of row, whatever the number of overdue requests:
// notices, then accountability cases with their audit rows, then the request update.
// Messages are still built here, so their text is exactly what the original wrote.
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

    const requests = overdueResult.rows;
    let notificationsCreated = 0;
    if (requests.length > 0) {
      const dayLabel = (request) => `${request.days_overdue} day${request.days_overdue === 1 ? "" : "s"}`;
      const ids = requests.map((request) => String(request.id));

      // Student notice (when the request has an account) and one notice per person who can act
      // on it: the assigned professor, the custodians of the request's department, and the
      // Custodian Head (admin), for every overdue request, in one INSERT.
      const notices = await client.query(
        `WITH request AS (
           SELECT * FROM unnest($1::bigint[], $2::uuid[], $3::text[], $4::text[]) WITH ORDINALITY
             AS overdue(id, user_id, student_message, staff_message, ord)
         ), notice AS (
           SELECT request.ord, 0 AS step, request.id, request.user_id AS recipient, 'student' AS audience,
                  'Borrowing return overdue' AS title, request.student_message AS message, '/my-requests' AS related_path
             FROM request
            WHERE request.user_id IS NOT NULL
           UNION ALL
           SELECT request.ord, 1, request.id, profile.user_id, 'staff',
                  'Overdue borrowing detected', request.staff_message,
                  CASE WHEN profile.role = 'professor' THEN '/professor/requests' ELSE '/admin/requests' END
             FROM request
             JOIN public.borrow_requests borrowing ON borrowing.id = request.id
             JOIN public.profiles profile ON profile.is_active = true
              AND (profile.role = 'admin'
                OR (profile.role = 'staff' AND profile.department_id = borrowing.department_id)
                OR (profile.role = 'professor' AND profile.user_id = borrowing.assigned_professor_user_id))
         )
         INSERT INTO public.notifications
           (recipient_user_id, type, title, message, related_path, entity_type, entity_id, notification_key)
         SELECT notice.recipient, 'borrowing_overdue', notice.title, notice.message, notice.related_path,
                'borrowing_request', notice.id::text,
                'overdue:' || notice.id || ':' || $5::text || ':' || notice.audience || ':' || notice.recipient
           FROM notice
          ORDER BY notice.ord, notice.step, notice.recipient
         ON CONFLICT (notification_key) WHERE notification_key is not null DO NOTHING`,
        [ids, requests.map((request) => request.user_id),
          requests.map((request) => `${requestCode(request.id)} is ${dayLabel(request)} overdue. Please return all outstanding items.`),
          requests.map((request) => `${requestCode(request.id)} for ${request.student_name} is ${dayLabel(request)} overdue.`),
          requests[0].notification_date]
      );
      notificationsCreated = notices.rowCount;

      // First detection: one accountability case per item still outstanding, an audit row
      // per case created, then one "overdue detected" audit row per request.
      const detected = requests.filter((request) => !request.overdue_detected_at);
      if (detected.length > 0) {
        await client.query(
          `WITH detected AS (
             SELECT * FROM unnest($1::bigint[], $2::text[], $3::text[], $4::text[], $5::integer[]) WITH ORDINALITY
               AS first(id, description, evidence_notes, return_date, days_overdue, ord)
           ), created AS (
             INSERT INTO public.accountability_cases
               (request_id,inventory_id,user_id,incident_type,affected_quantity,description,evidence_notes)
             SELECT request.id,item.inventory_id,request.user_id,'overdue',
                    GREATEST(item.quantity-COALESCE(returned.accounted,0),1),
                    detected.description,detected.evidence_notes
               FROM detected
               JOIN public.borrow_requests request ON request.id=detected.id
               JOIN public.borrow_request_items item ON item.request_id=request.id
               LEFT JOIN LATERAL (SELECT SUM(history.good_quantity+history.damaged_quantity+history.missing_quantity)::integer accounted
                                    FROM public.borrowing_return_items history
                                   WHERE history.request_id=item.request_id AND history.inventory_id=item.inventory_id) returned ON true
              WHERE item.quantity>COALESCE(returned.accounted,0)
              -- item.id: if a request lists the same item twice, the first row creates the case (as before)
              ORDER BY detected.ord, item.inventory_id, item.id
             ON CONFLICT (request_id,inventory_id,incident_type) WHERE incident_type='overdue' DO NOTHING
             RETURNING id,case_number,request_id
           )
           INSERT INTO public.audit_logs (action, entity_type, entity_id, new_values, metadata)
           SELECT entry.action, entry.entity_type, entry.entity_id, entry.new_values, '{"source":"scheduled_job"}'::jsonb
             FROM (
               SELECT detected.ord, 0 AS step, created.id AS case_id, 'accountability_case_created' AS action,
                      'accountability_case' AS entity_type, created.id::text AS entity_id,
                      jsonb_build_object('caseNumber', created.case_number, 'requestId', created.request_id::text,
                                         'incidentType', 'overdue') AS new_values
                 FROM created JOIN detected ON detected.id = created.request_id
               UNION ALL
               SELECT detected.ord, 1, NULL, 'borrowing_overdue_detected', 'borrowing_request', detected.id::text,
                      jsonb_build_object('returnDate', detected.return_date, 'daysOverdue', detected.days_overdue)
                 FROM detected
             ) entry
            ORDER BY entry.ord, entry.step, entry.case_id`,
          [detected.map((request) => String(request.id)),
            detected.map((request) => `${requestCode(request.id)} passed its required return date with items still outstanding.`),
            detected.map((request) => `${request.days_overdue} day(s) overdue when first detected.`),
            detected.map((request) => request.return_date),
            detected.map((request) => request.days_overdue)]
        );
      }

      await client.query(
        `UPDATE public.borrow_requests
            SET overdue_detected_at = COALESCE(overdue_detected_at, now()),
                last_overdue_notified_on = (now() AT TIME ZONE 'Asia/Manila')::date,
                overdue_resolved_at = null,
                updated_at = now()
          WHERE id = ANY($1::bigint[])`,
        [ids]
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

// Round 6 (2026-12-23): all reminders in one INSERT instead of one per request.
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

    const reminders = upcomingResult.rows;
    let notificationsCreated = 0;
    if (reminders.length > 0) {
      const notices = await client.query(
        `INSERT INTO public.notifications
          (recipient_user_id, type, title, message, related_path, entity_type, entity_id, notification_key)
         SELECT reminder.user_id, 'borrowing_due_soon', reminder.title, reminder.message, '/my-requests',
                'borrowing_request', reminder.id::text, reminder.notification_key
           FROM unnest($1::bigint[], $2::uuid[], $3::text[], $4::text[], $5::text[]) WITH ORDINALITY
             AS reminder(id, user_id, title, message, notification_key, ord)
          ORDER BY reminder.ord
         ON CONFLICT (notification_key) WHERE notification_key IS NOT NULL DO NOTHING`,
        [reminders.map((request) => String(request.id)),
          reminders.map((request) => request.user_id),
          reminders.map((request) => request.days_remaining === 0 ? "Borrowing due today" : "Borrowing return reminder"),
          reminders.map((request) => request.days_remaining === 0
            ? `${requestCode(request.id)} is due today (${request.due_date}). ${request.units_outstanding} unit(s) remain outstanding.`
            : `${requestCode(request.id)} is due in ${request.days_remaining} day(s) (${request.due_date}). ${request.units_outstanding} unit(s) remain outstanding.`),
          reminders.map((request) => `return-due:${request.id}:${request.due_date}:${request.days_remaining}:${request.user_id}`)]
      );
      notificationsCreated = notices.rowCount;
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

// Round 11 (2026-12-23): every expired request in one statement. The original
// (benchmarks/expiryBatchBaseline.js) sent five or six statements per expired request inside this
// transaction: lock its items, give back its reservations, mark it Expired, delete its calendar
// events, notify the student (when the request has an account) and write an audit entry. This
// sends them as one statement with data-modifying CTEs, whatever the number of requests:
//   - items: the expired requests' items locked in the original's order (request id, then
//     inventory id), all before any inventory row, as the per-request reads locked them;
//   - locked/released: each inventory row's total over all the expired requests, locked in
//     inventory id order and given back only where enough units are reserved (utils/reservations.js,
//     round 8). Subtracting each request's units in turn, as the original did, succeeds exactly
//     when the total fits, because every quantity is positive;
//   - marked, cleared, notified, audited: the request update, the event delete, the notices and the
//     audit entries, the notices and the entries in request order (their ids keep the original's
//     order). Message text and notice keys are still built here, as the original built them.
// Neither inventory trigger acts on it: the audit trigger skips the server's writes
// (auth.uid() is null) and the low-stock notice fires only when available units fall.
// Statements per run: 4 + 5 or 6 per expired request before, 5 now (4, unchanged, when none expired).
// When an item does not have enough units reserved the transaction is rolled back, as before, and
// the error names the request the original would have stopped at: the first, in id order, whose
// units bring the running total of a short item above what was reserved.
const EXPIRE_REQUESTS = `WITH expired AS (
    SELECT * FROM unnest($1::bigint[], $2::uuid[], $3::text[], $4::text[], $5::text[]) WITH ORDINALITY
      AS request(id, user_id, status, message, notification_key, ord)
  ), items AS MATERIALIZED (
    SELECT item.request_id, item.inventory_id, item.quantity, expired.ord
      FROM public.borrow_request_items item
      JOIN expired ON expired.id = item.request_id
     ORDER BY expired.ord, item.inventory_id
       FOR UPDATE OF item
  ), locked AS MATERIALIZED (
    SELECT inventory.id, inventory.reserved_quantity AS reserved, wanted.quantity
      FROM public.inventory
      JOIN (SELECT inventory_id, sum(quantity)::integer AS quantity FROM items GROUP BY inventory_id) wanted
        ON wanted.inventory_id = inventory.id
     ORDER BY inventory.id
       FOR UPDATE OF inventory
  ), released AS (
    UPDATE public.inventory
       SET reserved_quantity = inventory.reserved_quantity - locked.quantity,
           updated_at = now()
      FROM locked
     WHERE inventory.id = locked.id
       AND inventory.reserved_quantity >= locked.quantity
    RETURNING inventory.id
  ), marked AS (
    UPDATE public.borrow_requests SET status='Expired', updated_at=now() WHERE id = ANY($1::bigint[])
  ), cleared AS (
    DELETE FROM public.calendar_events WHERE borrow_request_id = ANY($1::bigint[])
  ), notified AS (
    INSERT INTO public.notifications
      (recipient_user_id, type, title, message, related_path, entity_type, entity_id, notification_key)
    SELECT expired.user_id, 'borrowing_expired', 'Borrowing request expired', expired.message, '/my-requests',
           'borrowing_request', expired.id::text, expired.notification_key
      FROM expired
     WHERE expired.user_id IS NOT NULL
     ORDER BY expired.ord
    ON CONFLICT (notification_key) WHERE notification_key IS NOT NULL DO NOTHING
    RETURNING id
  ), audited AS (
    INSERT INTO public.audit_logs
      (actor_user_id, actor_email, actor_name, actor_role, action, entity_type,
       entity_id, old_values, new_values, metadata)
    SELECT NULL, NULL, NULL, NULL, 'borrowing_request_expired', 'borrowing_request',
           expired.id::text, jsonb_build_object('status', expired.status), '{"status":"Expired"}'::jsonb,
           '{"source":"automatic_cleanup"}'::jsonb
      FROM expired
     ORDER BY expired.ord
  ), short AS (
    SELECT locked.id, locked.reserved FROM locked
     WHERE NOT EXISTS (SELECT 1 FROM released WHERE released.id = locked.id)
  )
  SELECT (SELECT count(*) FROM notified)::integer AS notices,
         (SELECT json_agg(json_build_object('id', short.id::text, 'reserved', short.reserved)) FROM short) AS short,
         CASE WHEN EXISTS (SELECT 1 FROM short) THEN
           (SELECT json_agg(json_build_object('request', items.request_id::text, 'inventory', items.inventory_id::text,
                                              'quantity', items.quantity) ORDER BY items.ord, items.inventory_id) FROM items)
         END AS items`;

// The request the original's loop would have stopped at (see above).
function firstShortRequest(requests, items, short) {
  const reserved = new Map(short.map((row) => [row.id, row.reserved]));
  const used = new Map();
  for (const request of requests) {
    for (const item of items.filter((row) => row.request === String(request.id))) {
      if (!reserved.has(item.inventory)) continue;
      used.set(item.inventory, (used.get(item.inventory) ?? 0) + Number(item.quantity));
      const available = reserved.get(item.inventory);
      if (available == null || used.get(item.inventory) > available) return request;
    }
  }
  return requests.find((request) => items.some((item) => item.request === String(request.id) && reserved.has(item.inventory)));
}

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
    const requests = expired.rows;
    if (requests.length > 0) {
      const written = (await client.query(EXPIRE_REQUESTS, [
        requests.map((request) => String(request.id)),
        requests.map((request) => request.user_id || null),
        requests.map((request) => request.status),
        requests.map((request) => `BR-${String(request.id).padStart(3, "0")} was not completed before its scheduled borrowing date passed. Its reservation has been released.`),
        requests.map((request) => `request-expired:${request.id}:${request.user_id}`),
      ])).rows[0];
      if (written.short) {
        const request = firstShortRequest(requests, written.items, written.short);
        throw new Error(`Inventory reservation is inconsistent for expired request '${request.id}'.`);
      }
      notificationsCreated = written.notices;
    }
    await client.query("COMMIT");
    return { processed: expired.rowCount, notificationsCreated, skipped: false };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}

// 2026-12-23 (round 10): the lazy expiry that list reads, submissions, validations, status
// changes and reschedules run first. processExpiredRequests opens its own transaction (BEGIN,
// try-lock, SELECT ... FOR UPDATE, COMMIT: 4 statements) even when nothing has expired, which is
// almost always. This asks first, in one read-only statement, and runs processExpiredRequests
// only when a request is due. The question is the original's condition (an active request whose borrow date
// is before today in Manila) asked as "is the earliest borrow date of an active status before
// today": each min() reads one entry of borrow_requests_status_dates_idx (status, borrow_date, ...).
// An EXISTS over the same condition was measured and rejected: the planner expects a match and
// chooses a sequential scan that stops at the first one, so when none is due (the usual case) it
// reads the whole table (100,000 requests: 16 ms against 0.04 ms). When none is due the original
// would also have found none: it reads the same committed rows. A request that becomes due between
// the two is expired by the next call, as one that becomes due just after the original's SELECT
// is. The nightly job keeps calling processExpiredRequests directly.
const EXPIRY_DUE_PROBE = `SELECT LEAST(
    (SELECT min(borrow_date) FROM public.borrow_requests WHERE status = 'Pending'),
    (SELECT min(borrow_date) FROM public.borrow_requests WHERE status = 'Validated'),
    (SELECT min(borrow_date) FROM public.borrow_requests WHERE status = 'Approved')
  ) < (now() AT TIME ZONE 'Asia/Manila')::date AS due`;

async function expireDueRequests(databasePool = pool) {
  // One connection checkout and one statement, as pool.query would send; through connect() so
  // that the connection is the same kind the original takes.
  const client = await databasePool.connect();
  let due;
  try { due = (await client.query(EXPIRY_DUE_PROBE)).rows[0]?.due === true; } finally { client.release(); }
  if (!due) return { processed: 0, notificationsCreated: 0, skipped: false };
  return processExpiredRequests(databasePool);
}

const processExpiredClaims = processExpiredRequests;

async function processInspectionAlerts(databasePool = pool) {
  const client = await databasePool.connect();
  try {
    await client.query("BEGIN");
    const lock = await client.query("SELECT pg_try_advisory_xact_lock(hashtextextended('preventive-inspection-alerts', 0)) AS acquired");
    if (!lock.rows[0]?.acquired) { await client.query("ROLLBACK"); return { processed: 0, notificationsCreated: 0, skipped: true }; }
    const due = await client.query(
      `SELECT asset.id, asset.asset_number, inventory.item_name, asset.next_inspection_date::text,
              (asset.next_inspection_date-(now() AT TIME ZONE 'Asia/Manila')::date)::integer AS days_remaining,
              (now() AT TIME ZONE 'Asia/Manila')::date::text AS notification_date
         FROM public.inventory_assets asset JOIN public.inventory inventory ON inventory.id=asset.inventory_id
        WHERE asset.status='available' AND asset.next_inspection_date IS NOT NULL
          AND asset.next_inspection_date <= (now() AT TIME ZONE 'Asia/Manila')::date+7
        ORDER BY asset.next_inspection_date, asset.id`
    );
    let notificationsCreated = 0;
    for (const asset of due.rows) {
      if (asset.days_remaining > 0 && ![1, 3, 7].includes(asset.days_remaining)) continue;
      const overdue = asset.days_remaining < 0;
      const title = overdue ? "Equipment inspection overdue" : asset.days_remaining === 0 ? "Equipment inspection due today" : "Equipment inspection approaching";
      const timing = overdue ? `${Math.abs(asset.days_remaining)} day(s) overdue` : asset.days_remaining === 0 ? "due today" : `due in ${asset.days_remaining} day(s)`;
      const notices = await client.query(
        `INSERT INTO public.notifications (recipient_user_id,type,title,message,related_path,entity_type,entity_id,notification_key)
         SELECT profile.user_id,'asset_inspection_due',$1,$2,'/admin/inventory','inventory_asset',$3,
                'inspection:' || $3 || ':' || $4 || ':' || profile.user_id
           FROM public.profiles profile WHERE profile.role='admin' AND profile.is_active=true
         ON CONFLICT (notification_key) WHERE notification_key IS NOT NULL DO NOTHING RETURNING id`,
        [title, `${asset.asset_number} (${asset.item_name}) is ${timing}. It cannot be issued once due.`, String(asset.id), asset.notification_date]
      );
      notificationsCreated += notices.rowCount;
    }
    await client.query("COMMIT");
    return { processed: due.rowCount, notificationsCreated, skipped: false };
  } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
}

async function runOverdueMonitoring(req, res, next) {
  if (!authorizedCronRequest(req.get("authorization"))) {
    return res.status(401).json({ error: "INVALID_CRON_AUTHORIZATION", message: "Scheduled job authorization is invalid." });
  }
  try {
    const expiredRequests = await processExpiredRequests();
    const upcoming = await processUpcomingDeadlines();
    const overdue = await processOverdueBorrowings();
    const inspections = await processInspectionAlerts();
    return res.json({ expiredRequests, upcoming, overdue, inspections });
  } catch (error) {
    return next(error);
  }
}

module.exports = { authorizedCronRequest, EXPIRE_REQUESTS, EXPIRY_DUE_PROBE, expireDueRequests, processExpiredClaims, processExpiredRequests, processInspectionAlerts, processUpcomingDeadlines, processOverdueBorrowings, runOverdueMonitoring };
