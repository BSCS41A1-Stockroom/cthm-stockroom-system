"use strict";

// Audit-log page used by listAuditLogs in controllers/auditController.js
// (GET /api/audit-logs: admin Audit Trail page, every page change and filter change).
// baseline: the original SQL, copied exactly from auditController.js (lines 20-31 before
// 2026-12-22). Kept for the benchmarks; do not edit it.
const baseline = `SELECT id, actor_user_id, actor_email, actor_name, actor_role, action,
              entity_type, entity_id, old_values, new_values, metadata, created_at,
              count(*) over()::integer AS total_count
         FROM public.audit_logs
        WHERE ($1 = '' OR action = $1)
          AND ($2 = '' OR entity_type = $2)
          AND ($3 = '' OR actor_name ILIKE '%' || $3 || '%'
               OR actor_email ILIKE '%' || $3 || '%'
               OR entity_id ILIKE '%' || $3 || '%')
        ORDER BY created_at DESC, id DESC
        LIMIT $4 OFFSET $5`;

// optimized: the version the app runs since 2026-12-22. Same 25 rows, same total_count.
// "count(*) over()" makes PostgreSQL build every matching row, including the large
// old_values/new_values/metadata JSON, and keep all of them until the count is known;
// only then can LIMIT/OFFSET apply. Here the page is read in index order and stops after
// OFFSET+25 rows, and the total is a separate count that touches no JSON columns.
// The filters are repeated word for word, so both parts select the same rows.
const optimized = `SELECT id, actor_user_id, actor_email, actor_name, actor_role, action,
              entity_type, entity_id, old_values, new_values, metadata, created_at,
              (SELECT count(*) FROM public.audit_logs counted
                WHERE ($1 = '' OR counted.action = $1)
                  AND ($2 = '' OR counted.entity_type = $2)
                  AND ($3 = '' OR counted.actor_name ILIKE '%' || $3 || '%'
                       OR counted.actor_email ILIKE '%' || $3 || '%'
                       OR counted.entity_id ILIKE '%' || $3 || '%'))::integer AS total_count
         FROM public.audit_logs
        WHERE ($1 = '' OR action = $1)
          AND ($2 = '' OR entity_type = $2)
          AND ($3 = '' OR actor_name ILIKE '%' || $3 || '%'
               OR actor_email ILIKE '%' || $3 || '%'
               OR entity_id ILIKE '%' || $3 || '%')
        ORDER BY created_at DESC, id DESC
        LIMIT $4 OFFSET $5`;

// optimizedSearch: used when a search text is given. Every row must then be tested with
// three ILIKEs to count the matches, so a second, index-ordered pass for the page would
// scan the table twice. Instead one pass keeps only (id, created_at) of matching rows,
// counts them, sorts that narrow list for the page, and fetches only those 25 full rows
// by primary key. Same filters, same ordering (created_at, id is unique), same result.
const optimizedSearch = `WITH matched AS MATERIALIZED (
         SELECT id, created_at FROM public.audit_logs
          WHERE ($1 = '' OR action = $1)
            AND ($2 = '' OR entity_type = $2)
            AND ($3 = '' OR actor_name ILIKE '%' || $3 || '%'
                 OR actor_email ILIKE '%' || $3 || '%'
                 OR entity_id ILIKE '%' || $3 || '%')
       ), page AS (
         SELECT id FROM matched ORDER BY created_at DESC, id DESC LIMIT $4 OFFSET $5
       )
       SELECT logs.id, logs.actor_user_id, logs.actor_email, logs.actor_name, logs.actor_role, logs.action,
              logs.entity_type, logs.entity_id, logs.old_values, logs.new_values, logs.metadata, logs.created_at,
              (SELECT count(*) FROM matched)::integer AS total_count
         FROM page JOIN public.audit_logs logs ON logs.id = page.id
        ORDER BY logs.created_at DESC, logs.id DESC`;

const queries = Object.freeze({ baseline, optimized, optimizedSearch });
// Parameter order is unchanged: [action, entityType, search, pageSize, offset].
function auditQueryFor(values) {
  return values[2] ? queries.optimizedSearch : queries.optimized;
}
module.exports = { queries, auditQueryFor };
