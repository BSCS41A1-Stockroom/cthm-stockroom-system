"use strict";

// The SQL lives in peakDemandQueries.js: "events" is the optimized version the app runs;
// "baseline" is the original, kept for the benchmarks.
const { queries: peakDemandQueries, byInventory } = require("./peakDemandQueries");

function usableInventoryQuantity(item) {
  return Number(item.quantity ?? 0) + Number(item.additional_qty ?? 0)
    - Number(item.replaces ?? 0) - Number(item.missing ?? 0)
    - Number(item.breakage ?? 0) - Number(item.defective ?? 0)
    - Number(item.total_loss ?? 0);
}

function commitmentFromRow(row = {}) {
  const borrowed = Number(row.borrowed ?? 0);
  const scheduledPeak = Number(row.scheduled_peak ?? 0);
  const valid = Number.isSafeInteger(borrowed) && borrowed >= 0
    && Number.isSafeInteger(scheduledPeak) && scheduledPeak >= 0
    && row.has_invalid_quantity !== true;
  return Object.freeze({
    borrowed,
    scheduledPeak,
    requiredCapacity: valid ? borrowed + scheduledPeak : Number.NaN,
    valid,
  });
}

async function loadInventoryCommitment(client, inventoryId, excludeRequestId = null) {
  const result = await client.query(peakDemandQueries.events, [inventoryId, excludeRequestId]);
  return commitmentFromRow(result.rows[0]);
}

// Round 8 (2026-12-23): the commitments of several items in one statement, as a Map from the
// inventory id (as a string) to what loadInventoryCommitment returns for that id. One distinct
// id runs the single-item query unchanged.
async function loadInventoryCommitments(client, inventoryIds, excludeRequestId = null) {
  const ids = [...new Set(inventoryIds.map(String))];
  if (!ids.length) return new Map();
  if (ids.length === 1) return new Map([[ids[0], await loadInventoryCommitment(client, ids[0], excludeRequestId)]]);
  const result = await client.query(byInventory, [ids, excludeRequestId]);
  return new Map(result.rows.map((row) => [String(row.inventory_id), commitmentFromRow(row)]));
}

module.exports = { loadInventoryCommitment, loadInventoryCommitments, usableInventoryQuantity };
