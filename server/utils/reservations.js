"use strict";

// Round 8 (2026-12-23): give a request's reserved units back to inventory.
// `items` are the request's borrow_request_items rows ({ inventory_id, quantity }) in the order
// the callers read them (ORDER BY inventory_id). `inconsistent(inventoryId)` builds the error the
// caller has always thrown when an item has fewer reserved units than the request holds.
//
// The original code (kept in benchmarks/handoverBaseline.js) sent one UPDATE per item. Two or
// more items now go in one statement that:
//   - takes the row locks in inventory id order first (the MATERIALIZED CTE with ORDER BY ...
//     FOR UPDATE), as the per-item UPDATEs did, so it cannot deadlock with them or with any other
//     path that locks inventory rows in id order;
//   - subtracts each item's total (an item listed twice is subtracted twice, as before) only where
//     enough units are reserved, so a short item is left unchanged and reported.
// The UPDATE re-reads each row after the lock (READ COMMITTED re-check), so a change committed
// while it waited is counted. One item keeps the original single-row UPDATE.
const RELEASE_RESERVED_ITEMS = `WITH wanted AS (
    SELECT inventory_id, sum(quantity)::integer AS quantity
      FROM unnest($1::bigint[], $2::integer[]) AS item(inventory_id, quantity)
     GROUP BY inventory_id
  ), locked AS MATERIALIZED (
    SELECT inventory.id, wanted.quantity
      FROM public.inventory
      JOIN wanted ON wanted.inventory_id = inventory.id
     ORDER BY inventory.id
       FOR UPDATE OF inventory
  )
  UPDATE public.inventory
     SET reserved_quantity = inventory.reserved_quantity - locked.quantity,
         updated_at = now()
    FROM locked
   WHERE inventory.id = locked.id
     AND inventory.reserved_quantity >= locked.quantity
  RETURNING inventory.id::text AS id`;

async function releaseReservedItems(client, items, inconsistent) {
  if (!items.length) return;
  if (items.length === 1) {
    const [item] = items;
    const released = await client.query(
      `UPDATE public.inventory SET reserved_quantity=reserved_quantity-$1,updated_at=now()
        WHERE id=$2 AND reserved_quantity >= $1 RETURNING id`,
      [Number(item.quantity), item.inventory_id]
    );
    if (!released.rowCount) throw new Error(inconsistent(item.inventory_id));
    return;
  }
  const released = await client.query(RELEASE_RESERVED_ITEMS, [
    items.map((item) => item.inventory_id),
    items.map((item) => Number(item.quantity)),
  ]);
  const done = new Set(released.rows.map((row) => row.id));
  // The first item, in the callers' order, that the per-item loop would have stopped at.
  const short = items.find((item) => !done.has(String(item.inventory_id)));
  if (short) throw new Error(inconsistent(short.inventory_id));
}

module.exports = { releaseReservedItems, RELEASE_RESERVED_ITEMS };
