"use strict";

function notificationValues(entry) {
  if (!entry?.type || !entry?.title || !entry?.message) throw new TypeError("Notification type, title, and message are required.");
  return [entry.type, entry.title, entry.message, entry.relatedPath ?? null, entry.entityType ?? null,
    entry.entityId == null ? null : String(entry.entityId)];
}

async function notifyUser(client, recipientUserId, entry) {
  if (!recipientUserId) return;
  await client.query(
    `INSERT INTO public.notifications
      (recipient_user_id, type, title, message, related_path, entity_type, entity_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [recipientUserId, ...notificationValues(entry)]
  );
}

async function notifyRoles(client, roles, entry) {
  if (!Array.isArray(roles) || roles.length === 0) return;
  await client.query(
    `INSERT INTO public.notifications
      (recipient_user_id, type, title, message, related_path, entity_type, entity_id)
     SELECT user_id, $2, $3, $4, $5, $6, $7 FROM public.profiles WHERE role = ANY($1::text[]) AND is_active = true`,
    [roles, ...notificationValues(entry)]
  );
}

async function notifyDepartmentRole(client, departmentId, role, entry) {
  if (!departmentId || !role) return;
  await client.query(
    `INSERT INTO public.notifications
      (recipient_user_id, type, title, message, related_path, entity_type, entity_id)
     SELECT user_id, $3, $4, $5, $6, $7, $8 FROM public.profiles
      WHERE department_id=$1 AND role=$2 AND is_active=true`,
    [departmentId, role, ...notificationValues(entry)]
  );
}

// 2026-12-23 (round 10): several notices of one action in one statement. An action that told the
// student, the department's staff and the admins sent one INSERT per notice, each a round trip.
// notifyAll takes the same notices, in order, each with one target:
//   { to: { user: id } | { roles: [...] } | { departmentId, role }, entry }
// and skips a notice whose target is missing exactly as notifyUser, notifyRoles and
// notifyDepartmentRole do. One remaining notice keeps its original statement; two or more go as
// one INSERT ... SELECT that finds the same recipients with the same conditions, in notice order.
// (Within one role's recipients the order is the plan's, in both versions.) Each notice is read
// into typed columns once (jsonb_to_recordset), so the profile scans compare plain values, as the
// original statements do; reading the JSON inside the scan's filter cost about 0.8 ms more per
// action on 20,000 profiles (measured, 2026-12-23).
const NOTIFY_ALL = `INSERT INTO public.notifications
    (recipient_user_id, type, title, message, related_path, entity_type, entity_id)
  SELECT recipient.user_id, notice.type, notice.title, notice.message,
         notice."relatedPath", notice."entityType", notice."entityId"
    FROM ROWS FROM (jsonb_to_recordset($1::jsonb) AS (kind text, "user" uuid, roles text[], "departmentId" bigint, role text,
           type text, title text, message text, "relatedPath" text, "entityType" text, "entityId" text))
         WITH ORDINALITY AS notice(kind, "user", roles, "departmentId", role, type, title, message, "relatedPath", "entityType", "entityId", ord)
    CROSS JOIN LATERAL (
      SELECT notice."user" AS user_id WHERE notice.kind = 'user'
      UNION ALL
      SELECT profile.user_id FROM public.profiles profile
       WHERE notice.kind = 'roles' AND profile.is_active = true AND profile.role = ANY (notice.roles)
      UNION ALL
      SELECT profile.user_id FROM public.profiles profile
       WHERE notice.kind = 'department' AND profile.is_active = true
         AND profile.department_id = notice."departmentId" AND profile.role = notice.role
    ) recipient
   ORDER BY notice.ord`;

const targetKind = (to = {}) => ("user" in to ? (to.user ? "user" : null)
  : "roles" in to ? (Array.isArray(to.roles) && to.roles.length ? "roles" : null)
    : (to.departmentId && to.role ? "department" : null));

// NOTIFY_ALL's JSON rows for notices whose target is present (checked by targetKind); throws on an
// incomplete entry before anything is sent.
function noticeRows(kept) {
  return kept.map(({ to, entry }) => {
    const [type, title, message, relatedPath, entityType, entityId] = notificationValues(entry);
    const kind = targetKind(to);
    return { kind, user: kind === "user" ? String(to.user) : undefined, roles: kind === "roles" ? to.roles : undefined,
      departmentId: kind === "department" ? String(to.departmentId) : undefined, role: kind === "department" ? to.role : undefined,
      type, title, message, relatedPath, entityType, entityId };
  });
}

// Round 12: NOTIFY_ALL's parameter for any notices, skipping missing targets as notifyAll does.
const noticesJson = (notices) => JSON.stringify(noticeRows(notices.filter((notice) => targetKind(notice.to))));

async function notifyAll(client, notices) {
  const kept = notices.filter((notice) => targetKind(notice.to));
  if (kept.length === 1) {
    const [{ to, entry }] = kept;
    const kind = targetKind(to);
    if (kind === "user") return notifyUser(client, to.user, entry);
    if (kind === "roles") return notifyRoles(client, to.roles, entry);
    return notifyDepartmentRole(client, to.departmentId, to.role, entry);
  }
  if (!kept.length) return;
  await client.query(NOTIFY_ALL, [JSON.stringify(noticeRows(kept))]);
}

module.exports = { NOTIFY_ALL, notificationValues, noticesJson, notifyAll, notifyDepartmentRole, notifyRoles, notifyUser, targetKind };
