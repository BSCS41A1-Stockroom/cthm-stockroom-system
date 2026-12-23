"use strict";
// Round 8 (2026-12-23): support for the hand-over benchmark (benchmarks/handover.js) and its
// equivalence test (integration/handover.test.js). Builds on the round 7 write-path schema
// (borrowWritePathSupport.js: inventory.updated_at, low_stock_threshold and the two live
// inventory triggers) and adds the columns the release code writes on serialized assets.
// Each run builds its own request inside the open transaction (untimed), so every run starts
// from the same rows and the ROLLBACK removes it again.

const wp = require('./borrowWritePathSupport');

const tables = ['inventory', 'inventory_assets', 'borrow_requests', 'borrow_request_items', 'borrowing_asset_assignments', 'notifications'];

async function prepareHandoverTables(client, identifier) {
  const s = identifier;
  await wp.prepareWritePathTables(client, identifier);
  await client.query(`ALTER TABLE ${s}.inventory_assets ADD COLUMN current_borrow_request_id bigint,
    ADD COLUMN current_borrower_user_id uuid, ADD COLUMN updated_at timestamptz`);
  await client.query(`ALTER TABLE ${s}.borrowing_asset_assignments ADD COLUMN released_by uuid`);
  await vacuumHandoverTables(client, identifier);
}

async function vacuumHandoverTables(client, identifier) {
  for (const t of tables) await client.query(`VACUUM (ANALYZE) ${identifier}.${t}`);
}

// Untimed setup, inside the caller's open transaction: a request in `status` for `items`
// ([{inventoryId, quantity}]), with its units reserved (or, for 'Borrowed', lent) on the
// inventory rows, and those rows given enough stock that a release is allowed. The request's
// item rows are then locked, as the handlers do before the code under test runs.
async function buildRequest(raw, identifier, {requestId, status, items, borrowDate, returnDate, userId, stock = 100000}) {
  const s = identifier;
  await raw.query(`INSERT INTO ${s}.borrow_requests (id, student_name, user_id, status, borrow_date, return_date, created_at, department_id)
    VALUES ($1, 'Benchmark student', $2, $3, $4, $5, now(), 1)`, [requestId, userId, status, borrowDate, returnDate]);
  await raw.query(`INSERT INTO ${s}.borrow_request_items (request_id, inventory_id, quantity)
    SELECT $1, inventory_id, quantity FROM unnest($2::bigint[], $3::integer[]) WITH ORDINALITY AS i(inventory_id, quantity, ord) ORDER BY ord`,
  [requestId, items.map(i => i.inventoryId), items.map(i => i.quantity)]);
  const counter = status === 'Borrowed' ? 'borrowed_quantity' : 'reserved_quantity';
  await raw.query(`UPDATE ${s}.inventory SET quantity = inventory.quantity + $3::integer,
      ${counter} = coalesce(inventory.${counter}, 0) + held.quantity
    FROM (SELECT inventory_id, sum(quantity)::integer AS quantity FROM unnest($1::bigint[], $2::integer[]) AS i(inventory_id, quantity)
      GROUP BY inventory_id) held WHERE inventory.id = held.inventory_id`,
  [items.map(i => i.inventoryId), items.map(i => i.quantity), stock]);
  return (await raw.query(`SELECT inventory_id, quantity FROM ${s}.borrow_request_items WHERE request_id = $1 ORDER BY inventory_id FOR UPDATE`,
    [requestId])).rows;
}

async function marks(raw, identifier) {
  const s = identifier;
  return (await raw.query(`SELECT (SELECT coalesce(max(id), 0) FROM ${s}.notifications)::text AS notifications,
    (SELECT coalesce(max(id), 0) FROM ${s}.borrowing_asset_assignments)::text AS assignments`)).rows[0];
}

// What a run changed, in the open transaction, without generated ids; now() checked as a boolean.
async function handoverSnapshot(raw, identifier, before, inventoryIds, assetIds = []) {
  const s = identifier;
  const inventory = (await raw.query(`SELECT id::text, reserved_quantity, borrowed_quantity, updated_at = now() AS updated_now
    FROM ${s}.inventory WHERE id = ANY($1::bigint[]) ORDER BY id`, [inventoryIds])).rows;
  const assets = (await raw.query(`SELECT id::text, status, current_borrow_request_id::text, current_borrower_user_id,
      updated_at = now() AS updated_now FROM ${s}.inventory_assets WHERE id = ANY($1::bigint[]) ORDER BY id`, [assetIds])).rows;
  const assignments = (await raw.query(`SELECT request_id::text, inventory_id::text, asset_id::text, released_by
    FROM ${s}.borrowing_asset_assignments WHERE id > $1 ORDER BY id`, [before.assignments])).rows;
  const notifications = (await raw.query(`SELECT recipient_user_id, type, title, message, related_path, entity_type, entity_id
    FROM ${s}.notifications WHERE id > $1 ORDER BY id`, [before.notifications])).rows;
  return {inventory, assets, assignments, notifications};
}

module.exports = {tables, prepareHandoverTables, vacuumHandoverTables, buildRequest, marks, handoverSnapshot, benchClient: wp.benchClient};
