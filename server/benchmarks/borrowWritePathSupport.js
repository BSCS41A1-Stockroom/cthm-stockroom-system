"use strict";
// Round 7 (2026-12-23): support for the borrowing write-path benchmark and its equivalence test.
// Builds on the synthetic app schema (appQuerySupport.js) and adds what the round 7 code writes
// or reads: inventory.updated_at and low_stock_threshold (live default 5), calendar_closures.
// source_kind, the live created_at default of notifications, and the two live row triggers on
// inventory (read from the live database, read-only, on 2026-12-23):
//   inventory_low_notification_trigger: public.notify_low_inventory() from migration 007, copied
//     unchanged except that it writes to the benchmark schema;
//   inventory_audit_trigger: public.audit_inventory_change() from migration 006. It writes
//     nothing for API writes (auth.uid() is null on the API's connection), so only that test is
//     reproduced: auth.uid() reads the request.jwt claim settings, which are unset here.
// Both versions update the same inventory rows once each, so the triggers fire equally often in
// both; they are here so the timings include their cost, as on the live database.

const tables = ['inventory', 'borrow_request_items', 'notifications'];

async function prepareWritePathTables(client, identifier) {
  const s = identifier;
  await client.query(`ALTER TABLE ${s}.inventory ADD COLUMN updated_at timestamptz,
    ADD COLUMN low_stock_threshold integer NOT NULL DEFAULT 5`);
  await client.query(`ALTER TABLE ${s}.calendar_closures ADD COLUMN source_kind text`);
  await client.query(`ALTER TABLE ${s}.notifications ALTER COLUMN created_at SET DEFAULT now()`);
  await client.query(`CREATE FUNCTION ${s}.notify_low_inventory() RETURNS trigger LANGUAGE plpgsql AS $$
declare
  old_available integer;
  new_available integer;
begin
  new_available := greatest(0, coalesce(new.quantity, 0) + coalesce(new.additional_qty, 0)
    - coalesce(new.replaces, 0) - coalesce(new.missing, 0) - coalesce(new.breakage, 0)
    - coalesce(new.defective, 0) - coalesce(new.total_loss, 0)
    - coalesce(new.reserved_quantity, 0) - coalesce(new.borrowed_quantity, 0));
  if tg_op = 'UPDATE' then
    old_available := greatest(0, coalesce(old.quantity, 0) + coalesce(old.additional_qty, 0)
      - coalesce(old.replaces, 0) - coalesce(old.missing, 0) - coalesce(old.breakage, 0)
      - coalesce(old.defective, 0) - coalesce(old.total_loss, 0)
      - coalesce(old.reserved_quantity, 0) - coalesce(old.borrowed_quantity, 0));
  end if;

  if new_available <= new.low_stock_threshold
     and (tg_op = 'INSERT' or old_available > old.low_stock_threshold) then
    insert into ${s}.notifications
      (recipient_user_id, type, title, message, related_path, entity_type, entity_id)
    select user_id, 'low_inventory', 'Low inventory alert',
      new.item_name || ' has ' || new_available || ' available unit(s) remaining.',
      case when role = 'admin' then '/admin/inventory' else '/admin' end,
      'inventory', new.id::text
    from ${s}.profiles where role in ('professor', 'admin');
  end if;
  return new;
end;
$$`);
  await client.query(`CREATE TRIGGER inventory_low_notification_trigger AFTER INSERT OR UPDATE ON ${s}.inventory
    FOR EACH ROW EXECUTE FUNCTION ${s}.notify_low_inventory()`);
  await client.query(`CREATE FUNCTION ${s}.audit_inventory_change() RETURNS trigger LANGUAGE plpgsql AS $$
declare
  actor_id uuid := coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid;
begin
  if actor_id is null then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  raise exception 'benchmark: unexpected authenticated inventory write';
end;
$$`);
  await client.query(`CREATE TRIGGER inventory_audit_trigger AFTER INSERT OR UPDATE OR DELETE ON ${s}.inventory
    FOR EACH ROW EXECUTE FUNCTION ${s}.audit_inventory_change()`);
  await vacuumWritePathTables(client, identifier);
}

async function vacuumWritePathTables(client, identifier) {
  for (const t of tables) await client.query(`VACUUM (ANALYZE) ${identifier}.${t}`);
}

// A pooled connection for the write-path functions: unqualified names (inventory,
// borrow_request_items) resolve to the benchmark schema through search_path and "public." is
// re-pointed; every statement is counted.
async function benchClient(pool, identifier) {
  const client = await pool.connect();
  await client.query(`SET search_path TO ${identifier}`);
  const run = {statements: 0};
  const rewrite = (sql) => sql.replaceAll('public.', identifier + '.');
  return {
    run,
    raw: client,
    async query(sql, values) { run.statements += 1; return client.query(rewrite(sql), values); },
    release() { return client.query('RESET search_path').finally(() => client.release()); },
  };
}

async function marks(client, identifier) {
  const s = identifier;
  return (await client.query(`SELECT (SELECT coalesce(max(id), 0) FROM ${s}.notifications)::text AS notifications,
    (SELECT coalesce(max(id), 0) FROM ${s}.borrow_request_items)::text AS borrow_request_items`)).rows[0];
}

// Advisory locks this session holds (inside the open transaction).
async function heldAdvisoryLocks(client) {
  return (await client.query(`SELECT classid::text, objid::text, objsubid, mode, granted FROM pg_locks
    WHERE locktype = 'advisory' AND pid = pg_backend_pid() ORDER BY classid, objid, objsubid`)).rows;
}

// What a run wrote, in the open transaction, without ids and with now() checked as a boolean.
// Item rows are listed in id order (the order the request's items were written); inventory
// rows by id; notifications in id order (the order each recipient sees them) and, for the
// trigger's low-stock alerts, also as a sorted multiset.
async function writeSnapshot(client, identifier, before, inventoryIds = []) {
  const s = identifier;
  const items = (await client.query(`SELECT request_id::text, inventory_id::text, quantity FROM ${s}.borrow_request_items
    WHERE id > $1 ORDER BY id`, [before.borrow_request_items])).rows;
  const inventory = (await client.query(`SELECT id::text, reserved_quantity, updated_at = now() AS updated_now FROM ${s}.inventory
    WHERE id = ANY($1::bigint[]) ORDER BY id`, [inventoryIds])).rows;
  const notifications = (await client.query(`SELECT recipient_user_id, type, title, message, related_path, entity_type, entity_id,
      read_at, created_at = now() AS created_now, notification_key FROM ${s}.notifications WHERE id > $1 ORDER BY id`,
  [before.notifications])).rows;
  const notificationSet = [...notifications].map(n => JSON.stringify(n)).sort();
  return {items, inventory, notifications, notificationSet};
}

module.exports = {tables, prepareWritePathTables, vacuumWritePathTables, benchClient, marks, heldAdvisoryLocks, writeSnapshot};
