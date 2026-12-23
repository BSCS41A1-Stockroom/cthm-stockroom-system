"use strict";
// Round 8 (2026-12-23): the original statement-per-item code, kept unchanged so the benchmark
// (benchmarks/handover.js) and the equivalence test (integration/handover.test.js) can run it.
//
// originalStatusInventoryLoop: the inventory loop of updateBorrowRequestStatus
// (controllers/borrowController.js) at commit 05ef765, byte for byte between the marker
// comments. It ran inline in the request handler; here it is wrapped in a function whose
// arguments carry the handler variables it reads (req, request, requestId, nextStatus,
// itemsResult, scannedAssets, consumedAssetIds, releaseReturnDate) and whose `res` returns the
// refusal as { status, body } instead of sending it. A refusal also sends ROLLBACK, as it did.
//
// originalReleaseReservedItems: the per-item loop that gave reserved units back, as in
// cancelBorrowRequest at 05ef765. Three other copies (professor rejection, reschedule, request
// expiry) differed only in the error text, which is passed in here, and in whether the quantity
// went through Number(); both forms bind the same integer.
const { loadInventoryCommitment, usableInventoryQuantity } = require("../utils/inventoryCommitments");
const { inventoryDeltas } = require("../controllers/borrowController");

async function originalStatusInventoryLoop(client, {
  requestId, request, nextStatus, items, scannedAssets, consumedAssetIds, releaseReturnDate, userId,
}) {
  const req = { user: { id: userId } };
  const itemsResult = { rows: items };
  const res = { status: (status) => ({ json: (body) => ({ status, body }) }) };
  // --- original (05ef765) ---
    for (const item of itemsResult.rows) {
      const lockedInventory = await client.query(
        `SELECT *
           FROM inventory
          WHERE id = $1
          FOR UPDATE`,
        [item.inventory_id]
      );

      if (!lockedInventory.rowCount) {
        throw new Error(
          `Inventory item '${item.inventory_id}' no longer exists.`
        );
      }

      if (nextStatus === "Borrowed") {
        const commitment =
          await loadInventoryCommitment(
            client,
            item.inventory_id,
            requestId
          );

        const required =
          commitment.borrowed +
          Number(item.quantity);

        if (
          !commitment.valid ||
          !Number.isSafeInteger(required)
        ) {
          await client.query("ROLLBACK");

          return res.status(409).json({
            error: "INVALID_COMMITMENT_DATA",
            message:
              "Existing borrowing commitments are inconsistent. The release was not processed.",
          });
        }

        if (
          usableInventoryQuantity(
            lockedInventory.rows[0]
          ) < required
        ) {
          await client.query("ROLLBACK");

          return res.status(409).json({
            error:
              "INSUFFICIENT_INVENTORY_AT_RELEASE",
            message:
              `Inventory item '${item.inventory_id}' no longer has enough physical units for release.`,
          });
        }

        if (
          lockedInventory.rows[0].tracking_type ===
          "serialized"
        ) {
          const matchingAssets =
            scannedAssets.filter(
              (asset) =>
                String(asset.inventory_id) ===
                String(item.inventory_id)
            );

          if (
            matchingAssets.length !==
            Number(item.quantity)
          ) {
            await client.query("ROLLBACK");

            return res.status(409).json({
              error:
                "SERIALIZED_ASSET_COUNT_MISMATCH",
              message:
                `Scan exactly ${item.quantity} serialized asset(s) for '${lockedInventory.rows[0].item_name}'.`,
            });
          }

          const unavailable =
            matchingAssets.find(
              (asset) =>
                asset.status !== "available" ||
                !["good", "fair"].includes(
                  asset.condition
                ) ||
                (
                  asset.next_inspection_date &&
                  String(
                    asset.next_inspection_date
                  ).slice(0, 10) <=
                    releaseReturnDate
                )
            );

          if (unavailable) {
            await client.query("ROLLBACK");

            return res.status(409).json({
              error: "ASSET_NOT_AVAILABLE",
              message:
                `${unavailable.asset_number} is borrowed, under maintenance, retired, due for inspection, or not in releasable condition.`,
            });
          }

          for (const asset of matchingAssets) {
            consumedAssetIds.add(
              String(asset.id)
            );

            await client.query(
              `INSERT INTO public.borrowing_asset_assignments
                (
                  request_id,
                  inventory_id,
                  asset_id,
                  released_by
                )
               VALUES ($1,$2,$3,$4)`,
              [
                requestId,
                item.inventory_id,
                asset.id,
                req.user.id,
              ]
            );

            const assigned =
              await client.query(
                `UPDATE public.inventory_assets
                    SET status='borrowed',
                        current_borrow_request_id=$1,
                        current_borrower_user_id=$2,
                        updated_at=now()
                  WHERE id=$3
                    AND status='available'
                    AND (
                      next_inspection_date IS NULL
                      OR next_inspection_date > $4::date
                    )
               RETURNING id`,
                [
                  requestId,
                  request.user_id,
                  asset.id,
                  releaseReturnDate,
                ]
              );

            if (!assigned.rowCount) {
              throw new Error(
                `Serialized asset '${asset.asset_number}' changed while it was being released.`
              );
            }
          }
        }
      }

      const delta = inventoryDeltas(
        request.status,
        nextStatus,
        Number(item.quantity)
      );

      const inventoryResult =
        await client.query(
          `UPDATE inventory
              SET reserved_quantity =
                    reserved_quantity + $1,
                  borrowed_quantity =
                    borrowed_quantity + $2,
                  updated_at = now()
            WHERE id = $3
              AND reserved_quantity + $1 >= 0
              AND borrowed_quantity + $2 >= 0
          RETURNING id`,
          [
            delta.reserved,
            delta.borrowed,
            item.inventory_id,
          ]
        );

      if (!inventoryResult.rowCount) {
        throw new Error(
          `Inventory counters are inconsistent for item '${item.inventory_id}'.`
        );
      }
    }

  // --- end original ---
  return null;
}

async function originalReleaseReservedItems(client, items, inconsistent) {
    for (const item of items) {
      const released = await client.query(
        `UPDATE public.inventory SET reserved_quantity=reserved_quantity-$1,updated_at=now()
          WHERE id=$2 AND reserved_quantity >= $1 RETURNING id`,
        [Number(item.quantity), item.inventory_id]
      );
      if (!released.rowCount) throw new Error(inconsistent(item.inventory_id));
    }
}

module.exports = { originalStatusInventoryLoop, originalReleaseReservedItems };
