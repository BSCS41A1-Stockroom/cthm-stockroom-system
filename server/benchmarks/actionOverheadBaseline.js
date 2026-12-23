"use strict";
// Round 10 (2026-12-23): the original behaviour, kept for the benchmark, the equivalence test and
// the demo.
//   - Lazy expiry: the handlers called processExpiredRequests() (controllers/overdueController.js,
//     unchanged; the nightly job still calls it) directly. Since round 11 that function is
//     set-based (its per-request original is benchmarks/expiryBatchBaseline.js); originalExpiry
//     still calls the current one, so this pair isolates round 10's change, the probe.
//   - Notices: the handlers called notifyUser, notifyRoles and notifyDepartmentRole
//     (utils/notifications.js, unchanged) once per notice, in order. originalNotices makes those
//     same calls for the same notices, in the same order.
const { processExpiredRequests } = require('../controllers/overdueController');
const { notifyDepartmentRole, notifyRoles, notifyUser } = require('../utils/notifications');

const originalExpiry = (databasePool) => processExpiredRequests(databasePool);

async function originalNotices(client, notices) {
  for (const { to = {}, entry } of notices) {
    if ('user' in to) await notifyUser(client, to.user, entry);
    else if ('roles' in to) await notifyRoles(client, to.roles, entry);
    else await notifyDepartmentRole(client, to.departmentId, to.role, entry);
  }
}

module.exports = { originalExpiry, originalNotices };
