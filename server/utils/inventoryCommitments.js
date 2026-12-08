"use strict";

// The SQL lives in peakDemandQueries.js: "events" is the optimized version the app runs;
// "baseline" is the original, kept for the benchmarks.
const { queries: peakDemandQueries } = require("./peakDemandQueries");

function usableInventoryQuantity(item) {
  return Number(item.quantity ?? 0) + Number(item.additional_qty ?? 0)
    - Number(item.replaces ?? 0) - Number(item.missing ?? 0)
    - Number(item.breakage ?? 0) - Number(item.defective ?? 0)
    - Number(item.total_loss ?? 0);
}

async function loadInventoryCommitment(client, inventoryId, excludeRequestId = null) {
  const result = await client.query(peakDemandQueries.events, [inventoryId, excludeRequestId]);
  const row = result.rows[0] ?? {};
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

module.exports = { loadInventoryCommitment, usableInventoryQuantity };
