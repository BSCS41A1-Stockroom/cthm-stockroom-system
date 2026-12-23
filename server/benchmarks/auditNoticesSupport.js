"use strict";
// Round 13 (2026-12-23): support for the audit-and-notices benchmark (benchmarks/auditNotices.js)
// and its equivalence test (integration/auditNotices.test.js). The tables are round 12's
// (submissionTailSupport.js: notifications and audit_logs with the live checks and foreign keys,
// the live profile indexes); the live database has no triggers on either table (read with BEGIN
// READ ONLY on 2026-12-23).
// actionShapes gives each changed handler's audit entry and notices as the handler builds them
// (same fields, texts, targets and conditions), for fictional users of the synthetic profiles:
// student 5, professor 5 and staff 5 (all department 6), admin 0.

const crypto = require('node:crypto');

const uuid = (seed) => {
  const h = crypto.createHash('md5').update(seed).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};
const person = (kind, k, role, email) => ({id: uuid(`${kind}-${k}`), email, full_name: `${kind[0].toUpperCase()}${kind.slice(1)} ${k}`, role});
const student = person('student', 5, 'student', 'student5@example.test');
const professor = person('professor', 5, 'professor', 'professor5@example.test');
const staff = person('staff', 5, 'staff', 'staff5@example.test');
const admin = person('admin', 0, 'admin', 'admin0@example.test');
const DEPARTMENT = 6;
const br = (id) => `BR-${String(id).padStart(3, '0')}`;
const HASH = 'a'.repeat(64);
const DOCUMENT = 'b'.repeat(64);

function cancellation(name, {withdrawal, status}) {
  const requestId = '4101';
  const nextStatus = withdrawal ? 'Withdrawn' : 'Cancelled';
  const reason = withdrawal ? 'Schedule changed (fictional)' : 'Laboratory closed for maintenance (fictional)';
  const request = {status, user_id: student.id, assigned_professor_user_id: professor.id, department_id: String(DEPARTMENT)};
  const notice = {
    type: `borrowing_${nextStatus.toLowerCase()}`, title: `Borrowing request ${nextStatus.toLowerCase()}`,
    message: `${br(requestId)} was ${nextStatus.toLowerCase()}. Reason: ${reason}`, relatedPath: '/admin/requests',
    entityType: 'borrowing_request', entityId: requestId,
  };
  return {name, site: 'cancelBorrowRequest', actor: withdrawal ? student : staff,
    entry: {action: withdrawal ? 'borrowing_withdrawn' : 'borrowing_cancelled', entityType: 'borrowing_request', entityId: requestId,
      oldValues: {status: request.status}, newValues: {status: nextStatus, reason},
      metadata: {previousStage: request.status, cancellationType: withdrawal ? 'withdrawn' : 'cancelled'}},
    notices: [
      ...(!withdrawal ? [{to: {user: request.user_id}, entry: {...notice, relatedPath: '/my-requests'}}] : []),
      ...(request.status === 'Pending' ? [{to: {user: request.assigned_professor_user_id}, entry: {...notice, relatedPath: '/professor/requests'}}] : []),
      ...(request.status === 'Validated' ? [{to: {departmentId: request.department_id, role: 'staff'}, entry: notice},
        {to: {roles: ['admin']}, entry: notice}] : []),
    ]};
}

function release(name, {manualReleaseReason}) {
  const requestId = '4102';
  const nextStatus = 'Borrowed';
  const assets = ['A-010-01', 'A-010-02'];
  const body = {transactionSource: manualReleaseReason ? 'manual' : 'qr', identityVerified: true};
  const manualReleaseNotice = manualReleaseReason ? [{to: {roles: ['admin']}, entry: {
    type: 'manual_release', title: 'Items released without QR',
    message: `${br(requestId)} was released by ${staff.full_name} without the borrower's QR. Reason: ${manualReleaseReason}`,
    relatedPath: '/admin/requests', entityType: 'borrowing_request', entityId: requestId,
  }}] : [];
  return {name, site: 'updateBorrowRequestStatus', actor: staff,
    entry: {action: 'borrowing_claimed', entityType: 'borrowing_request', entityId: requestId, oldValues: {status: 'Approved'},
      newValues: {status: nextStatus, reason: undefined, transactionSource: body.transactionSource === 'manual' ? 'manual' : 'qr',
        identityVerified: body.identityVerified === true, serializedAssets: assets},
      metadata: {transactionSource: body.transactionSource === 'manual' ? 'manual' : 'qr', identityVerified: body.identityVerified === true,
        assetCount: assets.length, staffId: staff.id, staffName: staff.full_name, borrowerId: student.id, departmentId: String(DEPARTMENT),
        manualReason: manualReleaseReason}},
    notices: [...manualReleaseNotice, {to: {user: student.id}, entry: {
      type: `borrowing_${nextStatus.toLowerCase()}`, title: `Borrowing request ${nextStatus.toLowerCase()}`,
      message: `Your borrowing request ${br(requestId)} is now ${nextStatus.toLowerCase()}.`,
      relatedPath: '/my-requests', entityType: 'borrowing_request', entityId: requestId}}]};
}

function actionShapes() {
  const id = '4100';
  return [
    {name: 'custodian verification', site: 'verifyCustodianRequest', actor: staff,
      entry: {action: 'borrowing_custodian_verified', entityType: 'borrowing_request', entityId: id, newValues: {verifiedBy: staff.full_name, signatureHash: HASH}},
      notices: [{to: {user: student.id}, entry: {type: 'custodian_verified', title: 'Request verified by stockroom', message: `${br(id)} is awaiting final Custodian Head approval.`, relatedPath: '/my-requests', entityType: 'borrowing_request', entityId: id}},
        {to: {roles: ['admin']}, entry: {type: 'custodian_head_approval_ready', title: 'Request ready for final approval', message: `${br(id)} was verified by ${staff.full_name}.`, relatedPath: '/admin/requests', entityType: 'borrowing_request', entityId: id}}]},
    {name: 'custodian head approval', site: 'approveCustodianRequest', actor: admin,
      entry: {action: 'borrowing_custodian_approved', entityType: 'borrowing_request', entityId: id, newValues: {approvedBy: admin.full_name, signatureHash: HASH, documentHash: DOCUMENT}},
      notices: [{to: {user: student.id}, entry: {type: 'request_approved', title: 'Request ready for claim', message: `${br(id)} received final Custodian Head approval and is ready for claim.`, relatedPath: '/my-requests', entityType: 'borrowing_request', entityId: id}}]},
    {name: 'professor authorization', site: 'authorizeRequest', actor: professor,
      entry: {action: 'borrowing_professor_authorized', entityType: 'borrowing_request', entityId: id, newValues: {professorName: professor.full_name, signatureHash: HASH, documentHash: DOCUMENT}},
      notices: [{to: {roles: ['admin']}, entry: {type: 'professor_authorized', title: 'Professor authorization completed', message: `${br(id)} is awaiting department custodian review.`, relatedPath: '/admin/requests', entityType: 'borrowing_request', entityId: id}},
        {to: {departmentId: String(DEPARTMENT), role: 'staff'}, entry: {type: 'custodian_review_ready', title: 'Request ready for custodian review', message: `${br(id)} was authorized by ${professor.full_name}.`, relatedPath: '/admin/requests', entityType: 'borrowing_request', entityId: id}},
        {to: {user: student.id}, entry: {type: 'professor_authorized', title: 'Professor authorization completed', message: `Your request ${br(id)} is awaiting custodian verification and approval.`, relatedPath: '/my-requests', entityType: 'borrowing_request', entityId: id}}]},
    {name: 'professor rejection', site: 'rejectAuthorizationRequest', actor: professor,
      entry: {action: 'borrowing_professor_rejected', entityType: 'borrowing_request', entityId: id, newValues: {reason: 'Wrong section (fictional)'}},
      notices: [{to: {user: student.id}, entry: {type: 'request_rejected', title: 'Borrowing request rejected', message: `Your request ${br(id)} was rejected by the assigned professor. Reason: Wrong section (fictional)`, relatedPath: '/my-requests', entityType: 'borrowing_request', entityId: id}}]},
    cancellation('withdrawal, pending', {withdrawal: true, status: 'Pending'}),
    cancellation('withdrawal, validated', {withdrawal: true, status: 'Validated'}),
    cancellation('staff cancellation, pending', {withdrawal: false, status: 'Pending'}),
    cancellation('staff cancellation, validated', {withdrawal: false, status: 'Validated'}),
    release('release with QR', {manualReleaseReason: null}),
    release('release without QR', {manualReleaseReason: 'Borrower forgot the QR card (fictional)'}),
    {name: 'accountability case opened', site: 'recordReturnItems', actor: staff,
      entry: {action: 'accountability_case_created', entityType: 'accountability_case', entityId: '77', newValues: {caseNumber: 'AC-2026-0077', requestId: '4103', incidentType: 'damaged', affectedQuantity: 1}},
      notices: [{to: {user: student.id}, entry: {type: 'accountability_created', title: 'Accountability case opened', message: 'AC-2026-0077 was opened for 1 damaged unit(s). Review the case details and coordinate with the stockroom.', relatedPath: '/my-accountability', entityType: 'accountability_case', entityId: '77'}}]},
    {name: 'return processed', site: 'processBorrowingReturn', actor: staff,
      entry: {action: 'borrowing_return_processed', entityType: 'borrowing_request', entityId: '4103', oldValues: {status: 'Borrowed'},
        newValues: {status: 'Returned', complete: true, returnId: '901', items: [{inventoryId: '3', goodQuantity: 1, damagedQuantity: 1, missingQuantity: 0, conditionNote: 'Cracked handle'}], remarks: '', transactionSource: 'qr_return'},
        metadata: {transactionSource: 'qr_return', returnedUnits: 2, complete: true, returnedAssets: 0, missingAssets: 0, staffId: staff.id, staffName: staff.full_name, borrowerId: student.id, departmentId: String(DEPARTMENT), idempotencyKey: 'return-4103-1'}},
      notices: [{to: {user: student.id}, entry: {type: 'borrowing_returned', title: 'Borrowing return completed', message: 'All items for BR-4103 have been accounted for.', relatedPath: '/my-requests', entityType: 'borrowing_request', entityId: '4103'}}]},
    {name: 'account QR revoked', site: 'mutateManagedQr', actor: staff,
      entry: {action: 'account_qr_revoked', entityType: 'user_profile', entityId: student.id, oldValues: {qrStatus: 'active'}, newValues: {qrStatus: 'revoked'}, metadata: {reason: 'Card reported lost (fictional)'}},
      notices: [{to: {user: student.id}, entry: {type: 'account_qr_revoked', title: 'Account QR revoked', message: 'Your account QR was revoked: Card reported lost (fictional)', relatedPath: '/my-qr', entityType: 'user_profile', entityId: student.id}}]},
    {name: 'account QR printed (no notice)', site: 'mutateManagedQr', actor: staff,
      entry: {action: 'account_qr_print_prepared', entityType: 'user_profile', entityId: student.id, oldValues: {qrStatus: 'active'}, newValues: {qrStatus: 'active'}, metadata: {}},
      notices: []},
    {name: 'accountability case closed', site: 'updateCase', actor: staff,
      entry: {action: 'accountability_case_closed', entityType: 'accountability_case', entityId: '77', oldValues: {status: 'under_review'}, newValues: {status: 'resolved', resolutionType: 'payment_recorded', resolutionNote: 'Paid at the cashier (fictional)', amount: 250}},
      notices: [{to: {user: student.id}, entry: {type: 'accountability_resolved', title: 'Accountability case closed', message: 'AC-2026-0077 has been resolved. You may borrow again if no other open cases remain.', relatedPath: '/my-accountability', entityType: 'accountability_case', entityId: '77'}}]},
  ];
}

// Every new notification and audit row in id order, created_at compared with now().
async function written(client, identifier, base) {
  const s = identifier;
  const rows = async (sql, values) => (await client.query(sql, values)).rows;
  return {
    notifications: await rows(`SELECT id::text, recipient_user_id, type, title, message, related_path, entity_type, entity_id, read_at, notification_key,
      created_at = now() AS created_now FROM ${s}.notifications WHERE id > $1 ORDER BY id`, [base.notifications]),
    audit: await rows(`SELECT id::text, actor_user_id, actor_email, actor_name, actor_role, action, entity_type, entity_id, old_values, new_values, metadata,
      created_at = now() AS created_now FROM ${s}.audit_logs WHERE id > $1 ORDER BY id`, [base.audit_logs]),
  };
}

module.exports = {actionShapes, written, people: {student, professor, staff, admin}, DEPARTMENT};
