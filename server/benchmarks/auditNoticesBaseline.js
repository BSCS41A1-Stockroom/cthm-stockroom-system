"use strict";
// Round 13 (2026-12-23): the original behaviour, kept for the benchmark, the equivalence test and
// the demo. At commit 3aae964 these handlers wrote an action's audit entry (writeAuditLog) and then
// its notices, two statements back to back with nothing in between:
//   controllers/authorizationController.js
//     verifyCustodianRequest     writeAuditLog, then notifyAll (the borrower, the admins)
//     approveCustodianRequest    writeAuditLog, then notifyUser (the borrower)
//     authorizeRequest           writeAuditLog, then notifyAll (the admins, the department's staff, the borrower)
//     rejectAuthorizationRequest writeAuditLog, then notifyUser (the borrower)
//   controllers/borrowController.js
//     cancelBorrowRequest        writeAuditLog, then notifyAll (1 to 4 notices by who cancels and the stage)
//     updateBorrowRequestStatus  writeAuditLog, then notifyAll (the admins when released without QR, the borrower)
//     recordReturnItems          per accountability case: writeAuditLog, then notifyUser (the borrower)
//     processBorrowingReturn     writeAuditLog, then notifyUser (the borrower)
//   controllers/qrController.js
//     mutateManagedQr            writeAuditLog, then notifyUser unless printing (the student)
//   controllers/accountabilityController.js
//     updateCase                 writeAuditLog, then notifyUser (the borrower)
// notifyUser with a recipient sends the same statement as notifyAll with that one notice (notifyAll
// hands a single remaining notice to notifyUser), and nothing without one, so every pair above is
// originalAuditThenNotices with the handler's audit entry and notices. utils/auditLog.js and
// utils/notifications.js are unchanged.
const { writeAuditLog } = require("../utils/auditLog");
const { notifyAll } = require("../utils/notifications");

async function originalAuditThenNotices(client, actor, entry, notices) {
  await writeAuditLog(client, actor, entry);
  await notifyAll(client, notices);
}

module.exports = { originalAuditThenNotices };
