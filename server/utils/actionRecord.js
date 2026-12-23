"use strict";

const { AUDIT_INSERT, auditValues, writeAuditLog } = require("./auditLog");
const { NOTIFY_ALL, notificationValues, noticesJson, targetKind } = require("./notifications");

// Round 12 (2026-12-23): an action's audit entry and its notices in one statement. Handlers wrote
// the audit row (writeAuditLog) and then the notices (notifyAll): two round trips, one after the
// other, with nothing in between. This sends the same audit row and the same notices (NOTIFY_ALL:
// the same recipients and conditions, in notice order, missing targets skipped) as one statement.
// The two tables share nothing, so running both inserts in one statement changes no row; both are
// checked before anything is sent, and an error rolls the caller's transaction back as before.
// Round 13 (2026-12-23), used by ten more handlers, by what is left once missing targets are
// skipped:
//   - no notice: the action wrote only its audit row, one statement; that statement
//     (writeAuditLog's) is sent unchanged;
//   - one notice to one user: the audit row and notifyUser's single-row VALUES in one statement.
//     Through NOTIFY_ALL it cost about 0.3 ms more on the server (JSON decoding and a plan for
//     every target kind; measured 2026-12-23), for no fewer round trips;
//   - otherwise: the audit row and NOTIFY_ALL.
const AUDIT_WITH_NOTICES = `WITH audited AS (
  ${AUDIT_INSERT}
     VALUES ($2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11::jsonb)
)
${NOTIFY_ALL}`;

const AUDIT_WITH_USER_NOTICE = `WITH audited AS (
  ${AUDIT_INSERT}
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10::jsonb)
)
INSERT INTO public.notifications
    (recipient_user_id, type, title, message, related_path, entity_type, entity_id)
  VALUES ($11, $12, $13, $14, $15, $16, $17)`;

async function auditWithNotices(client, actor, entry, notices) {
  if (!client) throw new TypeError("An audit client, action, and entity type are required.");
  const values = auditValues(actor, entry);
  const kept = notices.filter((notice) => targetKind(notice.to));
  if (!kept.length) return writeAuditLog(client, actor, entry);
  if (kept.length === 1 && targetKind(kept[0].to) === "user") {
    await client.query(AUDIT_WITH_USER_NOTICE, [...values, kept[0].to.user, ...notificationValues(kept[0].entry)]);
    return;
  }
  await client.query(AUDIT_WITH_NOTICES, [noticesJson(kept), ...values]);
}

module.exports = { AUDIT_WITH_NOTICES, AUDIT_WITH_USER_NOTICE, auditWithNotices };
