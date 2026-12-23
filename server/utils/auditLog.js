"use strict";

const AUDIT_INSERT = `INSERT INTO public.audit_logs
      (actor_user_id, actor_email, actor_name, actor_role, action, entity_type,
       entity_id, old_values, new_values, metadata)`;

// The audit row's ten values, in AUDIT_INSERT's column order. Throws before anything is sent
// when the entry is incomplete.
function auditValues(actor, entry) {
  if (!entry?.action || !entry?.entityType) {
    throw new TypeError("An audit client, action, and entity type are required.");
  }
  return [
    actor?.id ?? null,
    actor?.email ?? null,
    actor?.full_name ?? null,
    actor?.role ?? null,
    entry.action,
    entry.entityType,
    entry.entityId == null ? null : String(entry.entityId),
    entry.oldValues == null ? null : JSON.stringify(entry.oldValues),
    entry.newValues == null ? null : JSON.stringify(entry.newValues),
    JSON.stringify(entry.metadata ?? {}),
  ];
}

async function writeAuditLog(client, actor, entry) {
  if (!client) {
    throw new TypeError("An audit client, action, and entity type are required.");
  }
  await client.query(
    `${AUDIT_INSERT}
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10::jsonb)`,
    auditValues(actor, entry)
  );
}

module.exports = { AUDIT_INSERT, auditValues, writeAuditLog };
