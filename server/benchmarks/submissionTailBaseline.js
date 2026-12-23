"use strict";

// Round 12 (2026-12-23): the original write tail of a submission, copied unchanged from
// controllers/borrowController.js withValidation at commit b2edb7e (lines 1071-1156), for the
// benchmark (benchmarks/submissionTail.js) and the equivalence test
// (integration/submissionTail.test.js). Seven statements after the checks: the request, the
// borrower's signature, the professor authorization, the items and their reservations (two
// statements, round 7), the audit entry and the notices (one statement, round 10).
const { writeAuditLog } = require("../utils/auditLog");
const { notifyAll } = require("../utils/notifications");
const { reserveRequestItems } = require("../controllers/borrowController");

async function originalPersistSubmission(client, request, validationOptions, borrowerSignature) {
    const requestResult = await client.query(
      `INSERT INTO borrow_requests
        (
          student_name,
          student_id,
          borrow_date,
          return_date,
          purpose,
          status,
          user_id,
          department_id,
          section_id,
          assigned_professor_user_id
          ,replaces_request_id
          ,start_time
          ,end_time
        )
      VALUES
        (
          $1,
          $2,
          $3::date,
          $4::date,
          $5,
          $6,
          $7,
          $8,
          $9,
          $10::uuid,
          $11::bigint,
          $12::time,
          $13::time
        )
      RETURNING *`,
      [
        request.studentName.trim(),
        request.studentId.trim(),
        request.borrowDate,
        request.returnDate,
        request.purpose.trim(),
        "Pending",
        validationOptions.userId ?? null,
        request.departmentId,
        request.sectionId,
        request.assignedProfessorId,
        validationOptions.replacesRequestId ?? null,
        request.startTime,
        request.endTime,
      ]
    );
    const savedRequest = requestResult.rows[0];
    if (borrowerSignature) {
      await client.query(`INSERT INTO public.borrow_request_student_signatures
        (request_id,student_user_id,student_name,signature_image,signature_mime_type,signature_hash,consented_at)
        VALUES ($1,$2,$3,$4,$5,$6,now())`,[savedRequest.id,validationOptions.userId,borrowerSignature.full_name,
        borrowerSignature.image_data,borrowerSignature.mime_type,borrowerSignature.image_hash]);
    }
    const authorizationResult = await client.query(
      `INSERT INTO public.borrow_request_authorizations (request_id) VALUES ($1) RETURNING review_token`,
      [savedRequest.id]
    );
    savedRequest.authorization_token = authorizationResult.rows[0].review_token;

    await reserveRequestItems(client, savedRequest.id, request.items);

    await writeAuditLog(client, validationOptions.actor, {
      action: "borrowing_submitted",
      entityType: "borrowing_request",
      entityId: savedRequest.id,
      newValues: { ...savedRequest, items: request.items },
    });
    await notifyAll(client, [
      { to: { user: request.assignedProfessorId }, entry: {
        type: "borrowing_submitted",
        title: "New borrowing request",
        message: `${savedRequest.student_name} submitted a borrowing request for ${savedRequest.borrow_date}.`,
        relatedPath: "/professor/requests",
        entityType: "borrowing_request",
        entityId: savedRequest.id,
      } },
      { to: { roles: ["admin"] }, entry: {
        type: "borrowing_submitted", title: "New borrowing request",
        message: `${savedRequest.student_name} submitted a borrowing request for ${savedRequest.borrow_date}.`,
        relatedPath: "/admin/requests", entityType: "borrowing_request", entityId: savedRequest.id,
      } },
    ]);
    return savedRequest;
}

module.exports = { originalPersistSubmission };
