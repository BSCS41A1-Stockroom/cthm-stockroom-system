"use strict";

const { AUDIT_INSERT, auditValues } = require("./auditLog");
const { NOTIFY_ALL, noticesJson } = require("./notifications");

// Round 12 (2026-12-23): an action's audit entry and its notices in one statement. Handlers wrote
// the audit row (writeAuditLog) and then the notices (notifyAll): two round trips, one after the
// other, with nothing in between. This sends the same audit row and the same notices (NOTIFY_ALL:
// the same recipients and conditions, in notice order, missing targets skipped) as one statement.
// The two tables share nothing, so running both inserts in one statement changes no row; both are
// checked before anything is sent, and an error rolls the caller's transaction back as before.
// One notice goes through NOTIFY_ALL too: the round trip is shared, so its own statement would
// save nothing.
const AUDIT_WITH_NOTICES = `WITH audited AS (
  ${AUDIT_INSERT}
     VALUES ($2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11::jsonb)
)
${NOTIFY_ALL}`;

async function auditWithNotices(client, actor, entry, notices) {
  if (!client) throw new TypeError("An audit client, action, and entity type are required.");
  const values = auditValues(actor, entry);
  await client.query(AUDIT_WITH_NOTICES, [noticesJson(notices), ...values]);
}

module.exports = { AUDIT_WITH_NOTICES, auditWithNotices };
