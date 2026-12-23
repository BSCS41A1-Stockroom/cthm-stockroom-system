"use strict";
// Round 14 (2026-12-23): support for the receipt-and-calendar benchmark (benchmarks/receiptTail.js)
// and its equivalence test (integration/receiptTail.test.js). Builds on round 12's tables
// (submissionTailSupport.js: borrow_requests, notifications and audit_logs with the live
// definitions, the live profile indexes) and gives what a release and a return write here the
// live definitions (read with BEGIN READ ONLY on 2026-12-23, evidence/live-receipts.json):
//   - transaction_receipts: receipt_number with its sequence, verification_code (pgcrypto's
//     gen_random_bytes; when the database has no pgcrypto it is created in the benchmark schema
//     and dropped with it), created_by, snapshot, the live checks, unique keys and foreign keys,
//     and the BEFORE UPDATE OR DELETE immutability trigger (migration 024);
//   - borrowing_returns (migration 008 and idempotency_key), one row per synthetic return batch;
//   - borrowing_asset_assignments.return_id and condition_note (the return receipt's snapshot
//     reads them);
//   - calendar_events: the live defaults, checks and foreign keys.
// Checks and foreign keys are added NOT VALID: they apply to the rows a run writes, as live.
// Foreign keys to auth.users point to profiles (the benchmark has no auth schema).
// Each run prepares one request (an approved request without a receipt, chosen once) inside the
// open transaction, untimed: its K items, the calendar rows an earlier step left, and for a
// return the return batch and its lines; the ROLLBACK removes it all again.

const st = require('./submissionTailSupport');
const an = require('./auditNoticesSupport');

const tables = [...st.tables, 'transaction_receipts', 'borrowing_returns', 'calendar_events', 'borrowing_asset_assignments'];
const SEQUENCES = ['calendar_events', 'transaction_receipts', 'audit_logs', 'borrowing_returns', 'borrow_request_items', 'notifications'];

async function prepareReceiptTables(client, identifier) {
  const s = identifier;
  const q = (sql) => client.query(sql);
  await st.prepareSubmissionTables(client, identifier);

  const ext = (await q(`SELECT extnamespace::regnamespace::text AS schema FROM pg_extension WHERE extname = 'pgcrypto'`)).rows[0];
  let cryptoSchema = ext?.schema;
  if (!cryptoSchema) { await q(`CREATE EXTENSION pgcrypto SCHEMA ${s}`); cryptoSchema = s; }

  // borrowing_returns: one row per synthetic return batch (return_id = request id x 10 + 1).
  await q(`CREATE TABLE ${s}.borrowing_returns (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, request_id bigint NOT NULL,
    processed_by uuid, remarks text CONSTRAINT borrowing_returns_remarks_check CHECK (remarks IS NULL OR length(remarks) <= 1000),
    created_at timestamptz NOT NULL DEFAULT now(), idempotency_key uuid)`);
  await q(`INSERT INTO ${s}.borrowing_returns (id, request_id, created_at) OVERRIDING SYSTEM VALUE
    SELECT return_id, min(request_id), min(created_at) FROM ${s}.borrowing_return_items GROUP BY return_id ORDER BY return_id`);
  await q(`SELECT setval(pg_get_serial_sequence('${s}.borrowing_returns', 'id'), (SELECT max(id) FROM ${s}.borrowing_returns))`);
  await q(`ALTER TABLE ${s}.borrowing_returns
    ADD CONSTRAINT borrowing_returns_request_id_fkey FOREIGN KEY (request_id) REFERENCES ${s}.borrow_requests(id) ON DELETE CASCADE NOT VALID,
    ADD CONSTRAINT borrowing_returns_processed_by_fkey FOREIGN KEY (processed_by) REFERENCES ${s}.profiles(user_id) ON DELETE SET NULL NOT VALID`);

  // transaction_receipts as migration 024 defines it.
  await q(`CREATE SEQUENCE ${s}.transaction_receipt_number_seq`);
  await q(`ALTER TABLE ${s}.transaction_receipts
    ADD COLUMN receipt_number text DEFAULT ((('RCT-'::text || to_char((now() AT TIME ZONE 'Asia/Manila'::text), 'YYYY'::text)) || '-'::text)
      || lpad((nextval('${s}.transaction_receipt_number_seq'::regclass))::text, 8, '0'::text)),
    ADD COLUMN verification_code text DEFAULT encode(${cryptoSchema}.gen_random_bytes(16), 'hex'::text),
    ADD COLUMN created_by uuid, ADD COLUMN snapshot jsonb, ALTER COLUMN created_at SET DEFAULT now()`);
  await q(`UPDATE ${s}.transaction_receipts SET snapshot = jsonb_build_object('requestId', request_id, 'items', '[]'::jsonb)`);
  await q(`ALTER TABLE ${s}.transaction_receipts ALTER COLUMN receipt_number SET NOT NULL, ALTER COLUMN verification_code SET NOT NULL,
    ALTER COLUMN snapshot SET NOT NULL,
    ADD CONSTRAINT transaction_receipts_receipt_number_key UNIQUE (receipt_number),
    ADD CONSTRAINT transaction_receipts_verification_code_key UNIQUE (verification_code),
    ADD CONSTRAINT transaction_receipts_receipt_type_check CHECK (receipt_type = ANY (ARRAY['claim'::text, 'return'::text])) NOT VALID,
    ADD CONSTRAINT transaction_receipt_reference CHECK (((receipt_type = 'claim'::text) AND (return_id IS NULL))
      OR ((receipt_type = 'return'::text) AND (return_id IS NOT NULL))) NOT VALID,
    ADD CONSTRAINT transaction_receipts_request_id_fkey FOREIGN KEY (request_id) REFERENCES ${s}.borrow_requests(id) ON DELETE RESTRICT NOT VALID,
    ADD CONSTRAINT transaction_receipts_return_id_fkey FOREIGN KEY (return_id) REFERENCES ${s}.borrowing_returns(id) ON DELETE RESTRICT NOT VALID,
    ADD CONSTRAINT transaction_receipts_created_by_fkey FOREIGN KEY (created_by) REFERENCES ${s}.profiles(user_id) ON DELETE SET NULL NOT VALID`);
  await q(`CREATE FUNCTION ${s}.prevent_receipt_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
    begin raise exception 'Transaction receipts are immutable' using errcode='55000'; end $$`);
  await q(`CREATE TRIGGER transaction_receipts_immutable BEFORE UPDATE OR DELETE ON ${s}.transaction_receipts
    FOR EACH ROW EXECUTE FUNCTION ${s}.prevent_receipt_mutation()`);

  // What the return receipt's snapshot reads: the lines' condition note (as round 9 adds it, with
  // the live check; created_at defaults to now(), as live) and the asset assignments' return columns.
  await q(`ALTER TABLE ${s}.borrowing_return_items ADD COLUMN condition_note text, ALTER COLUMN created_at SET DEFAULT now(),
    ADD CONSTRAINT borrowing_return_items_condition_note_check CHECK (condition_note IS NULL OR length(condition_note) <= 500)`);
  await q(`ALTER TABLE ${s}.borrowing_asset_assignments ADD COLUMN return_id bigint, ADD COLUMN condition_note text`);

  // calendar_events: the live defaults, checks and foreign keys.
  await q(`ALTER TABLE ${s}.calendar_events ALTER COLUMN event_type SET DEFAULT 'activity', ALTER COLUMN created_at SET DEFAULT now(),
    ALTER COLUMN updated_at SET DEFAULT now(),
    ADD CONSTRAINT calendar_events_event_type_check CHECK (event_type = ANY (ARRAY['activity'::text, 'holiday'::text, 'reminder'::text,
      'borrowing'::text, 'return_due'::text, 'return_partial'::text, 'return_completed'::text])) NOT VALID,
    ADD CONSTRAINT calendar_events_title_check CHECK (length(TRIM(BOTH FROM title)) > 0) NOT VALID,
    ADD CONSTRAINT calendar_event_time_pair CHECK (((start_time IS NULL) AND (end_time IS NULL))
      OR ((start_time IS NOT NULL) AND (end_time IS NOT NULL) AND (start_time < end_time))) NOT VALID,
    ADD CONSTRAINT calendar_events_borrow_request_id_fkey FOREIGN KEY (borrow_request_id) REFERENCES ${s}.borrow_requests(id) ON DELETE CASCADE NOT VALID,
    ADD CONSTRAINT calendar_events_borrowing_return_id_fkey FOREIGN KEY (borrowing_return_id) REFERENCES ${s}.borrowing_returns(id) ON DELETE CASCADE NOT VALID,
    ADD CONSTRAINT calendar_events_room_id_fkey FOREIGN KEY (room_id) REFERENCES ${s}.laboratory_rooms(id) ON DELETE RESTRICT NOT VALID`);
  await vacuumReceiptTables(client, identifier);
  return {cryptoSchema: cryptoSchema === s ? 'benchmark schema' : cryptoSchema};
}

// The live indexes these tables have beyond the index states' sets (applyIndexState drops every
// plain index, so they are re-created after it), plus round 12's.
async function receiptIndexes(client, identifier) {
  const s = identifier;
  await st.submissionIndexes(client, identifier);
  for (const sql of [
    `CREATE INDEX IF NOT EXISTS borrowing_returns_request_idx ON ${s}.borrowing_returns (request_id, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS borrowing_asset_assignments_return_idx ON ${s}.borrowing_asset_assignments (return_id) WHERE return_id IS NOT NULL`,
  ]) await client.query(sql);
  await vacuumReceiptTables(client, identifier);
}

async function vacuumReceiptTables(client, identifier, {analyze = true} = {}) {
  for (const t of tables) await client.query(`VACUUM ${analyze ? '(ANALYZE) ' : ''}${identifier}.${t}`);
}

// Identity values (and the receipt-number sequence) before any run, and a reset to them before
// each run, so both versions write the same ids and receipt numbers.
async function sequenceBase(client, identifier) {
  const base = {};
  for (const t of SEQUENCES) base[t] = (await client.query(`SELECT coalesce(max(id), 0)::text AS n FROM ${identifier}.${t}`)).rows[0].n;
  base.receiptNumber = (await client.query(`SELECT last_value::text AS n, is_called FROM ${identifier}.transaction_receipt_number_seq`)).rows[0];
  return base;
}
async function resetSequences(client, identifier, base) {
  for (const t of SEQUENCES) {
    const empty = base[t] === '0';
    await client.query(`SELECT setval(pg_get_serial_sequence($1, 'id'), $2::bigint, $3::boolean)`, [`${identifier}.${t}`, empty ? '1' : base[t], !empty]);
  }
  await client.query(`SELECT setval('${identifier}.transaction_receipt_number_seq', $1::bigint, $2::boolean)`, [base.receiptNumber.n, base.receiptNumber.is_called]);
}

// The request every run uses: an approved request that has no receipt and no return yet.
async function chooseRequest(client, identifier) {
  const s = identifier;
  return (await client.query(`SELECT r.id::text FROM ${s}.borrow_requests r WHERE r.status = 'Approved'
      AND NOT EXISTS (SELECT 1 FROM ${s}.transaction_receipts t WHERE t.request_id = r.id)
      AND NOT EXISTS (SELECT 1 FROM ${s}.borrowing_return_items i WHERE i.request_id = r.id)
    ORDER BY r.id LIMIT 1`)).rows[0].id;
}

const {student, staff} = an.people;
const ITEM_QUANTITY = 2;

// Untimed, inside the run's open transaction: the request released (or borrowed, for a return)
// with K items of 2 units, and the rows the earlier steps left: the approval's borrowing event
// (a release), or the release's borrowing event and return deadline plus this return's batch and
// lines (a return; complete: every unit back, otherwise 1 of each item's 2).
// Returns what the handler has in hand at this point, as the handler has it.
async function prepareRun(raw, identifier, {requestId, kind, k}) {
  const s = identifier;
  const q = (sql, values) => raw.query(sql, values);
  await q(`UPDATE ${s}.borrow_requests SET status = 'Borrowed', student_name = $2, student_id = 'S000005', user_id = $3,
      borrow_date = '2027-01-14', return_date = '2027-01-15', purpose = 'Laboratory activity (fictional)' WHERE id = $1`,
  [requestId, student.full_name, student.id]);
  await q(`DELETE FROM ${s}.borrow_request_items WHERE request_id = $1`, [requestId]);
  await q(`INSERT INTO ${s}.borrow_request_items (request_id, inventory_id, quantity)
    SELECT $1, n, $3 FROM generate_series(1, $2::int) n ORDER BY n`, [requestId, k, ITEM_QUANTITY]);
  await q(`DELETE FROM ${s}.calendar_events WHERE borrow_request_id = $1`, [requestId]);
  await q(`INSERT INTO ${s}.calendar_events (title, event_date, event_type, description, borrow_request_id)
    VALUES ('Borrowing: ' || $2::text, '2027-01-14', 'borrowing', 'Laboratory activity (fictional)', $1::bigint)`, [requestId, student.full_name]);
  const request = (await q(`SELECT * FROM ${s}.borrow_requests WHERE id = $1 FOR UPDATE`, [requestId])).rows[0];
  const itemsResult = await q(`SELECT inventory_id, quantity FROM ${s}.borrow_request_items WHERE request_id = $1 ORDER BY inventory_id FOR UPDATE`, [requestId]);
  if (kind === 'release') return {kind, requestId, request, itemsResult};

  await q(`INSERT INTO ${s}.calendar_events (title, event_date, event_type, description, borrow_request_id)
    VALUES ('Return due: BR-' || $1::text, '2027-01-15', 'return_due', 'Return all outstanding items by this date.', $1::bigint)`, [requestId]);
  const complete = kind === 'return-complete';
  const returnId = (await q(`INSERT INTO ${s}.borrowing_returns (request_id, processed_by, remarks, idempotency_key)
    VALUES ($1::bigint, $2, 'Returned at the counter (fictional)', md5($1::text || '-return')::uuid) RETURNING id`, [requestId, staff.id])).rows[0].id;
  const lines = itemsResult.rows.map((item) => ({inventoryId: item.inventory_id, goodQuantity: complete ? ITEM_QUANTITY : 1, damagedQuantity: 0, missingQuantity: 0}));
  await q(`INSERT INTO ${s}.borrowing_return_items (return_id, request_id, inventory_id, good_quantity, damaged_quantity, missing_quantity)
    SELECT $1, $2, inventory_id, good, 0, 0 FROM unnest($3::bigint[], $4::int[]) WITH ORDINALITY AS l(inventory_id, good, ord) ORDER BY ord`,
  [returnId, requestId, lines.map((l) => l.inventoryId), lines.map((l) => l.goodQuantity)]);
  // As processBorrowingReturn builds them.
  const returnedUnits = lines.reduce((sum, l) => sum + l.goodQuantity + l.damagedQuantity + l.missingQuantity, 0);
  const returnedItems = lines.map((l) => `item #${l.inventoryId}: ${l.goodQuantity} good, ${l.damagedQuantity} damaged, ${l.missingQuantity} missing`).join('; ');
  return {kind, requestId, request, itemsResult, complete, returnId, returnedUnits, returnedItems};
}

// What a run wrote or changed, in its open transaction: the request's calendar rows, the new
// receipts (the random verification code checked for its form) and the new audit rows; now()
// compared as booleans.
async function written(raw, identifier, base, requestId) {
  const s = identifier;
  const rows = async (sql, values) => (await raw.query(sql, values)).rows;
  return {
    calendar: await rows(`SELECT to_jsonb(e) - 'created_at' - 'updated_at' AS row, e.created_at = now() AS created_now, e.updated_at = now() AS updated_now
      FROM ${s}.calendar_events e WHERE borrow_request_id = $1 ORDER BY id`, [requestId]),
    receipts: await rows(`SELECT to_jsonb(t) - 'created_at' - 'verification_code' AS row, t.verification_code ~ '^[0-9a-f]{32}$' AS code_ok,
      t.created_at = now() AS created_now FROM ${s}.transaction_receipts t WHERE id > $1 ORDER BY id`, [base.transaction_receipts]),
    audit: await rows(`SELECT id::text, actor_user_id, actor_email, actor_name, actor_role, action, entity_type, entity_id, old_values, new_values, metadata,
      created_at = now() AS created_now FROM ${s}.audit_logs WHERE id > $1 ORDER BY id`, [base.audit_logs]),
  };
}

module.exports = {tables, prepareReceiptTables, receiptIndexes, vacuumReceiptTables, sequenceBase, resetSequences, chooseRequest, prepareRun,
  written, people: {student, staff}, ITEM_QUANTITY};
