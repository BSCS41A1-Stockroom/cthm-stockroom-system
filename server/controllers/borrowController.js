"use strict";

const pool = require("../config/db");
const { queries: borrowListQueries } = require("../utils/borrowRequestListQueries");
const { queryFor, commitmentParameters } = require("../utils/commitmentQueries");
const {
  availableQuantity,
  isValidDate,
  validateBorrowingRequest,
  validateBorrowingRequestShape,
} = require("../algorithms/borrowingValidation");
const {
  DEFAULT_POLICY,
  validateBorrowingRequest: validateBorrowingPolicy,
} = require("../algorithms/csp");
const {
  ACTIVE_BORROWING_STATUSES,
  detectBorrowingConflicts,
} = require("../algorithms/conflictDetection");
const { writeAuditLog } = require("../utils/auditLog");
const { notifyRoles } = require("../utils/notifications");
const { auditWithNotices } = require("../utils/actionRecord");
const { loadInventoryCommitments, usableInventoryQuantity } = require("../utils/inventoryCommitments");
const { releaseReservedItems } = require("../utils/reservations");
const { parseAssetQr, verifyClaimTicket, verifyReturnTicket } = require("../utils/qrCredential");
const { expireDueRequests } = require("./overdueController");
const { createTransactionReceipt } = require("../utils/transactionReceipt");
const { archiveBorrowingDocument } = require("../utils/borrowingDocumentArchive");
const { findClosure } = require("../utils/calendarClosures");

// ============================================================
// FIX #1: Enhanced audit logging helper
// ============================================================
async function auditTransactionAttempt(client, actor, action, requestId, details, error = null) {
  try {
    // Rejection paths roll the transaction back before reaching here.  Use the
    // shared pool in that case so the attempt itself is still auditable.
    await writeAuditLog(client || pool, actor, {
      action,
      entityType: "borrowing_request",
      entityId: requestId,
      metadata: {
        ...details,
        success: !error,
        errorCode: error?.code,
        errorMessage: error?.message,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (auditError) {
    console.error(`Audit logging failed for ${action}:`, auditError);
    // Don't throw - audit failure shouldn't block the transaction
  }
}

const RESERVED_STATUSES = new Set(["Pending", "Validated", "Approved"]);
const BORROWED_STATUSES = new Set(["Borrowed"]);
const STATUS_TRANSITIONS = Object.freeze({
  Pending: new Set(["Rejected"]),
  Validated: new Set(["Approved", "Rejected"]),
  Approved: new Set(["Borrowed", "Rejected"]),
  Borrowed: new Set(),
  Rejected: new Set(),
  Returned: new Set(),
});

async function loadTransactionSignature(client, userId) {
  const result = await client.query(`SELECT profile.full_name,
      -- The signature of the current role: a former custodian now acting as admin signs as admin.
      CASE WHEN profile.role='admin' THEN admin.image_data ELSE custodian.image_data END AS image_data,
      CASE WHEN profile.role='admin' THEN admin.mime_type ELSE custodian.mime_type END AS mime_type,
      CASE WHEN profile.role='admin' THEN admin.image_hash ELSE custodian.image_hash END AS image_hash
    FROM public.profiles profile
    LEFT JOIN public.custodian_signatures custodian ON custodian.custodian_user_id=profile.user_id
    LEFT JOIN public.admin_signatures admin ON admin.admin_user_id=profile.user_id
    WHERE profile.user_id=$1
      AND profile.role IN ('staff','admin')
      AND profile.is_active=true`, [userId]);
  return result.rows[0] ?? null;
}

function inventoryDeltas(previousStatus, nextStatus, quantity) {
  return {
    reserved: (RESERVED_STATUSES.has(nextStatus) ? quantity : 0)
      - (RESERVED_STATUSES.has(previousStatus) ? quantity : 0),
    borrowed: (BORROWED_STATUSES.has(nextStatus) ? quantity : 0)
      - (BORROWED_STATUSES.has(previousStatus) ? quantity : 0),
  };
}

function normalizeRequest(body) {
  const source = body && typeof body === "object" ? body : {};

  const normalizeQuantity = (value) => {
    if (typeof value === "number") return value;

    if (
      typeof value === "string" &&
      /^\d+$/.test(value.trim())
    ) {
      return Number(value.trim());
    }

    return Number.NaN;
  };

  return {
    studentName:
      source.studentName ??
      source.student_name,

    studentId:
      source.studentId ??
      source.student_id,

    borrowDate:
      source.borrowDate ??
      source.borrow_date,

    returnDate:
      source.returnDate ??
      source.return_date,
    startTime: source.startTime ?? source.start_time ?? null,
    endTime: source.endTime ?? source.end_time ?? null,

    purpose:
      source.purpose,

    departmentId: source.departmentId ?? source.department_id,
    sectionId: source.sectionId ?? source.section_id,
    assignedProfessorId: source.assignedProfessorId ?? source.assigned_professor_user_id,

    items:
      Array.isArray(source.items)
        ? source.items.map((item) => ({
            inventoryId:
              item?.inventoryId ??
              item?.inventory_id,

            quantity:
              normalizeQuantity(
                item?.quantity
              ),
          }))
        : [],
  };
}

function serializeBorrowRequest(request) {
  const items = Array.isArray(request.items) ? request.items : [];
  const returnedUnits = items.reduce((sum, item) => sum + Number(item.accountedQuantity ?? 0), 0);
  const status = String(request.status ?? "").toLowerCase();
  const documentState = ["withdrawn", "cancelled", "rejected", "expired"].includes(status) ? "closed"
    : status === "returned" ? "finalized"
    : status === "borrowed" && returnedUnits > 0 ? "partially_returned"
      : status === "borrowed" ? "released"
        : status === "approved" ? "approved" : "authorization_in_progress";
  return {
    id: request.id,
    studentName: request.student_name,
    studentId: request.student_id,
    borrowDate: request.borrow_date,
    returnDate: request.return_date,
    startTime: request.start_time?.slice(0, 5) ?? null,
    endTime: request.end_time?.slice(0, 5) ?? null,
    purpose: request.purpose,
    departmentId: request.department_id ?? null,
    departmentName: request.department_name ?? null,
    departmentCode: request.department_code ?? null,
    sectionId: request.section_id ?? null,
    sectionName: request.section_name ?? null,
    assignedProfessorId: request.assigned_professor_user_id ?? null,
    assignedProfessorName: request.assigned_professor_name ?? null,
    status,
    requestedAt: request.created_at,
    actualReturnedAt: request.actual_returned_at ?? null,
    overdue: Boolean(request.overdue),
    calendarDisruption: request.calendar_disruption ?? null,
    replacesRequestId: request.replaces_request_id ?? null,
    authorizationStatus: request.authorization_status ?? null,
    authorizationToken: ["withdrawn", "cancelled"].includes(status) ? null : request.authorization_token ?? null,
    authorizedBy: request.professor_name ?? null,
    authorizedAt: request.authorized_at ?? null,
    custodianVerifiedBy: request.custodian_verified_name ?? null,
    custodianVerifiedAt: request.custodian_verified_at ?? null,
    custodianApprovedBy: request.custodian_approved_name ?? null,
    custodianApprovedAt: request.custodian_approved_at ?? null,
    releasedBy: request.released_name ?? null,
    releasedAt: request.released_at ?? null,
    returnedBy: request.returned_name ?? null,
    returnedAt: request.returned_at ?? null,
    documentState,
    cancellationType: request.cancellation_type ?? null,
    cancellationReason: request.cancellation_reason ?? null,
    cancelledAt: request.cancelled_at ?? null,
    cancelledBy: request.cancelled_by_name ?? null,
    items,
  };
}

function normalizeReturn(body) {
  const source =
    body && typeof body === "object"
      ? body
      : {};

  const integer = (value) =>
    typeof value === "number" &&
    Number.isInteger(value)
      ? value
      : typeof value === "string" &&
          /^\d+$/.test(value.trim())
        ? Number(value)
        : Number.NaN;

  return {
    // "qr_return" only when the client says so (and it must then carry a return ticket).
    transactionSource:
      source.transactionSource === "qr_return"
        ? "qr_return"
        : "manual_return",

    remarks:
      typeof source.remarks === "string"
        ? source.remarks.trim()
        : "",

    idempotencyKey:
      typeof (
        source.idempotencyKey ??
        source.idempotency_key
      ) === "string"
        ? (
            source.idempotencyKey ??
            source.idempotency_key
          ).trim()
        : "",

    items:
      Array.isArray(source.items)
        ? source.items.map((item) => ({
            inventoryId:
              item?.inventoryId ??
              item?.inventory_id,

            goodQuantity:
              integer(
                item?.goodQuantity ??
                item?.good_quantity ??
                0
              ),

            damagedQuantity:
              integer(
                item?.damagedQuantity ??
                item?.damaged_quantity ??
                0
              ),

            missingQuantity:
              integer(
                item?.missingQuantity ??
                item?.missing_quantity ??
                0
              ),

            conditionNote:
              typeof (
                item?.conditionNote ??
                item?.condition_note
              ) === "string"
                ? (
                    item.conditionNote ??
                    item.condition_note
                  ).trim()
                : "",
          }))
        : [],

    assets:
      Array.isArray(source.assets)
        ? source.assets.map((asset) => ({
            token:
              typeof asset?.token === "string"
                ? asset.token.trim()
                : "",

            condition:
              typeof asset?.condition === "string"
                ? asset.condition.trim().toLowerCase()
                : "",

            conditionNote:
              typeof (
                asset?.conditionNote ??
                asset?.condition_note
              ) === "string"
                ? (
                    asset.conditionNote ??
                    asset.condition_note
                  ).trim()
                : "",
          }))
        : [],

    missingAssets:
      Array.isArray(
        source.missingAssets ??
        source.missing_assets
      )
        ? (
            source.missingAssets ??
            source.missing_assets
          ).map((asset) => ({
            assetId:
              asset?.assetId ??
              asset?.asset_id,

            reason:
              typeof asset?.reason === "string"
                ? asset.reason.trim()
                : "",
          }))
        : [],
  };
}

function returnErrors(returnData) {
  const errors = [];
  if (returnData.idempotencyKey && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(returnData.idempotencyKey)) {
    errors.push("Return submission identifier is invalid.");
  }
  if (returnData.remarks.length > 1000) errors.push("Return remarks cannot exceed 1000 characters.");
  if (!returnData.items.length) errors.push("At least one returned item is required.");
  const ids = new Set();
  let total = 0;
  for (const item of returnData.items) {
    const id = String(item.inventoryId ?? "").trim();
    if (!/^\d+$/.test(id)) errors.push("Every returned item must have a valid inventory ID.");
    if (ids.has(id)) errors.push(`Inventory item '${id}' appears more than once.`);
    ids.add(id);
    for (const [label, quantity] of [["good", item.goodQuantity], ["damaged", item.damagedQuantity], ["missing", item.missingQuantity]]) {
      if (!Number.isSafeInteger(quantity) || quantity < 0) errors.push(`${label} quantity for item '${id}' must be a non-negative whole number.`);
    }
    if (item.conditionNote.length > 500) errors.push(`Condition note for item '${id}' cannot exceed 500 characters.`);
    if ((item.damagedQuantity > 0 || item.missingQuantity > 0) && item.conditionNote.length < 5) {
      errors.push(`A condition note of at least 5 characters is required for damaged or missing inventory item '${id}'.`);
    }
    total += item.goodQuantity + item.damagedQuantity + item.missingQuantity;
  }
  if (returnData.items.length && total <= 0) errors.push("At least one unit must be accounted for.");
  const assetTokens = new Set();
  for (const asset of returnData.assets) {
    if (!asset.token) errors.push("Every serialized return must include its asset QR.");
    if (assetTokens.has(asset.token)) errors.push("The same serialized asset QR appears more than once.");
    assetTokens.add(asset.token);
    if (!["good", "fair", "damaged"].includes(asset.condition)) errors.push("Serialized return condition must be good, fair, or damaged.");
    if (asset.conditionNote.length > 500) errors.push("Serialized asset condition notes cannot exceed 500 characters.");
    if (asset.condition === "damaged" && asset.conditionNote.length < 5) errors.push("A condition note of at least 5 characters is required for a damaged serialized asset.");
  }
  const missingAssetIds = new Set();
  for (const asset of returnData.missingAssets) {
    const id = String(asset.assetId ?? "");
    if (!/^[1-9]\d*$/.test(id)) errors.push("Every missing serialized asset must have a valid asset ID.");
    if (missingAssetIds.has(id)) errors.push(`Serialized asset '${id}' is reported missing more than once.`);
    missingAssetIds.add(id);
    if (asset.reason.length < 5 || asset.reason.length > 500) errors.push(`Missing-asset reason for '${id}' must contain 5 to 500 characters.`);
  }
  return errors;
}

function authenticatedStudentRequest(body, user) {
  return {
    ...(body && typeof body === "object" ? body : {}),
    studentName: user.full_name,
    studentId: user.student_id,
  };
}

const POLICY_REASON_CODES = Object.freeze({
  inventory_capacity: "INSUFFICIENT_INVENTORY",
  time_overlap: "TIME_OVERLAP",
  duplicate_request: "DUPLICATE_BORROWING_REQUEST",
  borrowing_limit: "BORROWING_LIMIT_EXCEEDED",
  lead_time: "LEAD_TIME_NOT_MET",
  return_outstanding: "OUTSTANDING_BORROWING",
  status: "ACTIVE_REQUEST_CONFLICT",
  availability_date: "INVENTORY_DATE_UNAVAILABLE",
});

function getBorrowingPolicy(_req, res) {
  return res.json({
    maxItemsPerRequest: DEFAULT_POLICY.maxItemsPerRequest,
    maxQuantityPerRequest: DEFAULT_POLICY.maxQuantityPerStudent,
    leadTimeDays: DEFAULT_POLICY.leadTimeDays,
  });
}

async function getAssignmentOptions(req, res, next) {
  try {
    const [departments, sections, professors, rooms] = await Promise.all([
      pool.query(`SELECT id,code,name FROM public.academic_departments WHERE is_active=true ORDER BY name,id`),
      pool.query(`SELECT id,department_id,name FROM public.academic_sections WHERE is_active=true ORDER BY name,id`),
      pool.query(`SELECT profile.user_id,profile.department_id,profile.full_name,
          array_agg(distinct assignment.section_id order by assignment.section_id) AS section_ids,
          jsonb_agg(jsonb_build_object(
            'sectionId',assignment.section_id,
            'academicYear',assignment.academic_year,
            'term',assignment.term
          ) ORDER BY assignment.section_id,assignment.academic_year,assignment.term) AS assignments
        FROM public.profiles profile
        JOIN public.professor_section_assignments assignment
          ON assignment.professor_user_id=profile.user_id AND assignment.is_active=true
        WHERE profile.role='professor' AND profile.is_active=true AND profile.department_id IS NOT NULL
        GROUP BY profile.user_id,profile.department_id,profile.full_name
        ORDER BY profile.full_name,profile.user_id`),
      pool.query(`SELECT id,department_id,name,room_type FROM public.laboratory_rooms
        WHERE is_active=true AND ($1::boolean=false OR department_id=$2) ORDER BY department_id,name,id`,
        [req.user.role === "staff", req.user.department_id]),
    ]);
    return res.json({
      departments: departments.rows.map((row) => ({ id: row.id, code: row.code, name: row.name })),
      sections: sections.rows.map((row) => ({ id: row.id, departmentId: row.department_id, name: row.name })),
      professors: professors.rows.map((row) => ({
        id: row.user_id,
        departmentId: row.department_id,
        sectionIds: row.section_ids,
        assignments: row.assignments,
        fullName: row.full_name,
      })),
      rooms: rooms.rows.map((row) => ({ id: row.id, departmentId: row.department_id, name: row.name, roomType: row.room_type })),
    });
  } catch (error) { return next(error); }
}

async function validateAcademicAssignment(client, request) {
  const departmentId = String(request.departmentId ?? "");
  const sectionId = String(request.sectionId ?? "");
  const professorId = String(request.assignedProfessorId ?? "");
  if (!/^[1-9]\d*$/.test(departmentId) || !/^[1-9]\d*$/.test(sectionId)
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(professorId)) {
    return { code: "ACADEMIC_ASSIGNMENT_REQUIRED", message: "Select a valid department, section, and assigned professor." };
  }
  const result = await client.query(`SELECT department.id
    FROM public.academic_departments AS department
    JOIN public.academic_sections AS section ON section.department_id=department.id AND section.id=$2 AND section.is_active=true
    JOIN public.profiles AS professor ON professor.department_id=department.id AND professor.user_id=$3::uuid
      AND professor.role='professor' AND professor.is_active=true
    JOIN public.professor_section_assignments AS assignment ON assignment.professor_user_id=professor.user_id
      AND assignment.section_id=section.id AND assignment.is_active=true
    WHERE department.id=$1 AND department.is_active=true
    FOR KEY SHARE OF department,section,professor`, [departmentId, sectionId, professorId]);
  return result.rowCount ? null : {
    code: "INVALID_ACADEMIC_ASSIGNMENT",
    message: "The selected professor does not have an active teaching assignment for this department and section.",
  };
}

function validateClaimWindow(returnDate, today) {
  const returned = String(returnDate ?? "").slice(0, 10);
  if (returned < today) {
    return {
      error: "CLAIM_WINDOW_EXPIRED",
      message: "This request has passed its return deadline and can no longer be released.",
    };
  }
  return null;
}

function validatePolicyConstraints({
  request,
  inventory = [],
  existingBorrowings = [],
  existingRequests = [],
  inventoryAvailability = {},
  policy = {},
  now = new Date(),
  outstandingBorrowingId = null,
  accountabilityCaseNumber = null,
}) {
  const reservedByInventoryId = new Map(existingBorrowings.map((entry) => [
    String(entry.inventoryId),
    Number(entry.quantity),
  ]));
  const inventoryCapacity = Object.fromEntries(inventory.map((item) => {
    const inventoryId = String(item.id);
    const remaining = availableQuantity(item) - (reservedByInventoryId.get(inventoryId) ?? 0);
    return [inventoryId, remaining];
  }));
  const policyRequest = {
    id: "new-borrowing-request",
    studentId: request.studentId.trim().toLowerCase(),
    borrowDate: request.borrowDate,
    returnDate: request.returnDate,
    startTime: request.startTime,
    endTime: request.endTime,
    purpose: request.purpose,
    status: "pending",
    items: request.items.map((item) => ({
      itemId: String(item.inventoryId),
      quantity: item.quantity,
    })),
  };
  const policyExistingRequests = existingRequests.map((existing) => ({
    id: String(existing.id),
    studentId: String(existing.studentId).trim().toLowerCase(),
    borrowDate: existing.borrowDate,
    returnDate: existing.returnDate,
    startTime: existing.startTime,
    endTime: existing.endTime,
    purpose: existing.purpose,
    status: existing.status,
    items: existing.items.map((item) => ({
      itemId: String(item.inventoryId),
      quantity: Number(item.quantity),
    })),
  }));
  const result = validateBorrowingPolicy({
    request: policyRequest,
    existingRequests: policyExistingRequests,
    inventory: inventoryCapacity,
    inventoryAvailability,
    policy,
    now,
  });

  const reasons = result.violations.map((violation) => ({
    code: POLICY_REASON_CODES[violation.constraint] ?? "BORROWING_POLICY_VIOLATION",
    constraint: violation.constraint,
    message: violation.message,
  }));
  if (outstandingBorrowingId != null && !reasons.some((reason) => reason.constraint === "return_outstanding")) {
    reasons.push({
      code: "OUTSTANDING_BORROWING",
      constraint: "return_outstanding",
      message: `Student has an outstanding borrowing (request '${outstandingBorrowingId}'). All borrowed items must be returned before submitting another request.`,
    });
  }
  if (accountabilityCaseNumber) {
    reasons.push({
      code: "UNRESOLVED_ACCOUNTABILITY",
      constraint: "accountability",
      message: `Resolve accountability case '${accountabilityCaseNumber}' with the stockroom before submitting another request.`,
    });
  }

  return Object.freeze({
    valid: result.valid && outstandingBorrowingId == null && !accountabilityCaseNumber,
    checkedConstraints: result.checkedConstraints,
    reasons: Object.freeze(reasons),
  });
}

// Rules from migration 014 (one waiting request per account; the live database never got its
// unique index, so it is enforced here) and from the department stockroom model (a request only
// takes items kept in its own department's rooms; rooms with no department are shared).
async function checkRequestRules(client, request, userId) {
  if (userId) {
    // Same lock loadValidationContext takes, so two submissions by one student run one at a time.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`user:${userId}`]);
    const waiting = await client.query(
      `SELECT id FROM public.borrow_requests
        WHERE user_id=$1::uuid AND status IN ('Pending','Validated','Approved')
        ORDER BY created_at,id LIMIT 1`, [userId]);
    if (waiting.rowCount) {
      return {
        code: "ACTIVE_REQUEST_EXISTS",
        message: `You already have request BR-${String(waiting.rows[0].id).padStart(3, "0")} waiting for review or claim. Withdraw it, or claim it first, before submitting another.`,
      };
    }
  }
  const departmentId = String(request.departmentId ?? "");
  const inventoryIds = [...new Set(request.items.map((item) => String(item.inventoryId)).filter(Boolean))];
  if (/^[1-9]\d*$/.test(departmentId) && inventoryIds.length) {
    const foreign = await client.query(
      `SELECT inventory.id,inventory.item_name FROM public.inventory
         JOIN public.laboratory_rooms room ON room.id=inventory.room_id
        WHERE inventory.id::text = ANY($1::text[])
          AND room.department_id IS NOT NULL AND room.department_id <> $2::bigint
        ORDER BY inventory.id LIMIT 1`, [inventoryIds, departmentId]);
    if (foreign.rowCount) {
      return {
        code: "ITEM_OUTSIDE_DEPARTMENT",
        inventoryId: String(foreign.rows[0].id),
        message: `${foreign.rows[0].item_name} is kept by another department's stockroom and cannot be requested here.`,
      };
    }
  }
  return null;
}

async function loadValidationContext(client, request, userId = null) {
  const inventoryIds = [...new Set(request.items.map((item) => String(item.inventoryId)).filter(Boolean))];
  if (inventoryIds.length === 0) return {
    inventory: [], existingBorrowings: [], existingRequests: [], inventoryAvailability: {},
  };

  await client.query(
    `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
    [userId ? `user:${userId}` : `student:${request.studentId.trim().toLowerCase()}`]
  );

  const accountabilityResult = userId ? await client.query(
    `SELECT case_number FROM public.accountability_cases
      WHERE user_id=$1::uuid AND status IN ('open','under_review')
      ORDER BY created_at,id LIMIT 1`, [userId]
  ) : { rows: [] };

  const inventoryResult = await client.query(
    `SELECT inventory.id, inventory.item_name, inventory.quantity, inventory.additional_qty, inventory.replaces, inventory.missing,
            inventory.breakage,
            inventory.defective + CASE WHEN inventory.tracking_type='serialized' THEN
              (SELECT count(*)::integer FROM public.inventory_assets asset WHERE asset.inventory_id=inventory.id AND asset.status='available' AND asset.next_inspection_date IS NOT NULL AND asset.next_inspection_date <= $2::date)
              ELSE 0 END AS defective,
            inventory.total_loss
      FROM inventory
      WHERE inventory.id::text = ANY($1::text[])
      ORDER BY inventory.id
      FOR UPDATE`,
    [inventoryIds, request.returnDate]
  );

  const reservationsResult = await client.query(
    // perCandidateIndexed: the perCandidate query (LEFT JOIN LATERAL, chosen by the 2026-12-08
    // benchmarks) with an index-usable item filter, chosen by the 2026-12-22 benchmarks.
    // Identical results in every equivalence test. The original SQL stays in
    // commitmentQueries.js as the "baseline" strategy for comparison.
    queryFor("perCandidateIndexed"),
    commitmentParameters(inventoryIds, request)
  );

  const outstandingResult = await client.query(
    `SELECT request.id
       FROM public.borrow_requests request
      WHERE (($1::uuid IS NOT NULL AND request.user_id = $1::uuid)
        OR (request.user_id IS NULL AND lower(trim(request.student_id)) = $2))
        AND (request.status = 'Borrowed' OR (request.status = 'Approved'
          AND request.borrow_date >= (now() AT TIME ZONE 'Asia/Manila')::date))
      ORDER BY request.id
      LIMIT 1`,
    [userId, request.studentId.trim().toLowerCase()]
  );

  const conflictsResult = await client.query(
    `SELECT br.id, br.student_id, br.borrow_date, br.return_date, br.start_time, br.end_time, br.purpose, br.status,
            bri.inventory_id, bri.quantity
       FROM borrow_requests br
       LEFT JOIN borrow_request_items bri ON bri.request_id = br.id
      WHERE (($1::uuid IS NOT NULL AND br.user_id = $1::uuid)
        OR (br.user_id IS NULL AND lower(trim(br.student_id)) = $2))
        AND br.status = ANY($3::text[])
        AND (br.status = 'Borrowed' OR br.borrow_date >= (now() AT TIME ZONE 'Asia/Manila')::date)
      ORDER BY br.id, bri.inventory_id`,
    [userId, request.studentId.trim().toLowerCase(), ACTIVE_BORROWING_STATUSES]
  );

  const unavailabilityResult = await client.query(
    `SELECT inventory_id, start_date::text AS start_date, end_date::text AS end_date, reason
       FROM public.inventory_unavailability
      WHERE inventory_id::text = ANY($1::text[])
        AND start_date <= $2::date
        AND end_date >= $3::date
      ORDER BY inventory_id, start_date, end_date`,
    [inventoryIds, request.returnDate, request.borrowDate]
  );

  const requestsById = new Map();
  for (const row of conflictsResult.rows) {
    if (!requestsById.has(String(row.id))) {
      requestsById.set(String(row.id), {
        id: row.id,
        studentId: row.student_id,
        borrowDate: row.borrow_date,
        returnDate: row.return_date,
        startTime: row.start_time?.slice(0, 5) ?? null,
        endTime: row.end_time?.slice(0, 5) ?? null,
        purpose: row.purpose,
        status: row.status,
        items: [],
      });
    }
    if (row.inventory_id != null) {
      requestsById.get(String(row.id)).items.push({
        inventoryId: row.inventory_id,
        quantity: Number(row.quantity),
      });
    }
  }

  const inventoryAvailability = {};
  for (const row of unavailabilityResult.rows) {
    const inventoryId = String(row.inventory_id);
    inventoryAvailability[inventoryId] ||= [];
    inventoryAvailability[inventoryId].push({
      startDate: String(row.start_date).slice(0, 10),
      endDate: String(row.end_date).slice(0, 10),
      reason: row.reason,
    });
  }

  return {
    inventory: inventoryResult.rows,
    existingBorrowings: reservationsResult.rows.map((row) => ({
      inventoryId: row.inventory_id,
      quantity: row.has_invalid_quantity ? Number.NaN : Number(row.quantity),
    })),
    existingRequests: [...requestsById.values()],
    inventoryAvailability,
    outstandingBorrowingId: outstandingResult.rows[0]?.id ?? null,
    accountabilityCaseNumber: accountabilityResult.rows[0]?.case_number ?? null,
  };
}

// Round 7 (2026-12-23): the request's items in one INSERT and their reservations in one
// UPDATE, instead of an INSERT and an UPDATE per item. The original per-item loop is kept in
// benchmarks/borrowWritePathBaseline.js. loadValidationContext has already locked these
// inventory rows FOR UPDATE in id order, so the single UPDATE adds no new lock ordering. Items
// keep their order (WITH ORDINALITY); a repeated inventory id is summed, exactly as two
// per-item updates added it twice. A request of one item (most requests) keeps the original's
// two single-row statements: batching saves no round trip there, and the plain statements are
// cheaper for the server to plan (measured 0.46 against 0.64 ms locally).
async function reserveRequestItems(client, requestId, items) {
  if (!items.length) return;
  if (items.length === 1) {
    const [item] = items;
    await client.query(
      `INSERT INTO borrow_request_items (request_id, inventory_id, quantity)
       VALUES ($1, $2, $3)`,
      [requestId, item.inventoryId, item.quantity]
    );
    await client.query(
      `UPDATE inventory
          SET reserved_quantity = reserved_quantity + $1,
              updated_at = now()
        WHERE id = $2`,
      [item.quantity, item.inventoryId]
    );
    return;
  }
  const inventoryIds = items.map((item) => item.inventoryId);
  const quantities = items.map((item) => item.quantity);
  await client.query(
    `INSERT INTO borrow_request_items (request_id, inventory_id, quantity)
     SELECT $1::bigint, item.inventory_id, item.quantity
       FROM unnest($2::bigint[], $3::integer[]) WITH ORDINALITY AS item(inventory_id, quantity, ord)
      ORDER BY item.ord`,
    [requestId, inventoryIds, quantities]
  );
  await client.query(
    `UPDATE inventory
        SET reserved_quantity = reserved_quantity + item.quantity,
            updated_at = now()
       FROM (SELECT inventory_id, sum(quantity)::integer AS quantity
               FROM unnest($1::bigint[], $2::integer[]) AS item(inventory_id, quantity)
              GROUP BY inventory_id) item
      WHERE inventory.id = item.inventory_id`,
    [inventoryIds, quantities]
  );
}

// Round 8 (2026-12-23): the inventory side of a staff status change (a release, or a rejection
// that gives the reserved units back). The original loop (benchmarks/handoverBaseline.js) sent,
// per item, a row lock, at release the item's commitment query, and a counter UPDATE: 2 or 3
// statements an item. Two or more items now take:
//   1. the row locks in one statement, in inventory id order as before;
//   2. at release, every item's commitment in one statement (loadInventoryCommitments; the same
//      numbers as the per-item query, and read after the locks, as before);
//   3. the per-item checks, in item order, with the same responses; serialized assets are written
//      per asset, unchanged; the counter guard (no count below zero) is checked here on the locked
//      rows, item by item, so an inconsistent item still stops the loop where it did;
//   4. one UPDATE of all the counters (each row is already locked).
// One item runs the original three statements. Returns null, or { status, body } for a refusal;
// the caller rolls back and sends it.
async function applyStatusInventory(client, {
  requestId, request, nextStatus, items, scannedAssets, consumedAssetIds, releaseReturnDate, userId,
}) {
  const ids = [...new Set(items.map((item) => String(item.inventory_id)))];
  const lockedById = new Map();
  if (ids.length === 1) {
    const locked = await client.query(
      `SELECT *
         FROM inventory
        WHERE id = $1
        FOR UPDATE`,
      [items[0].inventory_id]
    );
    if (locked.rowCount) lockedById.set(ids[0], locked.rows[0]);
  } else if (ids.length) {
    const locked = await client.query(
      `SELECT *
         FROM inventory
        WHERE id = ANY($1::bigint[])
        ORDER BY id
        FOR UPDATE`,
      [ids]
    );
    for (const row of locked.rows) lockedById.set(String(row.id), row);
  }

  // As before, an item whose row is gone stops the loop before its commitment is used.
  const commitments = nextStatus === "Borrowed"
    ? await loadInventoryCommitments(client, ids.filter((id) => lockedById.has(id)), requestId)
    : new Map();

  const counters = new Map();
  for (const item of items) {
    const id = String(item.inventory_id);
    const lockedRow = lockedById.get(id);
    if (!lockedRow) {
      throw new Error(
        `Inventory item '${item.inventory_id}' no longer exists.`
      );
    }

    if (nextStatus === "Borrowed") {
      const commitment = commitments.get(id);
      const required = commitment.borrowed + Number(item.quantity);

      if (!commitment.valid || !Number.isSafeInteger(required)) {
        return { status: 409, body: {
          error: "INVALID_COMMITMENT_DATA",
          message:
            "Existing borrowing commitments are inconsistent. The release was not processed.",
        } };
      }

      if (usableInventoryQuantity(lockedRow) < required) {
        return { status: 409, body: {
          error: "INSUFFICIENT_INVENTORY_AT_RELEASE",
          message:
            `Inventory item '${item.inventory_id}' no longer has enough physical units for release.`,
        } };
      }

      if (lockedRow.tracking_type === "serialized") {
        const matchingAssets = scannedAssets.filter(
          (asset) => String(asset.inventory_id) === String(item.inventory_id)
        );

        if (matchingAssets.length !== Number(item.quantity)) {
          return { status: 409, body: {
            error: "SERIALIZED_ASSET_COUNT_MISMATCH",
            message:
              `Scan exactly ${item.quantity} serialized asset(s) for '${lockedRow.item_name}'.`,
          } };
        }

        const unavailable = matchingAssets.find(
          (asset) =>
            asset.status !== "available" ||
            !["good", "fair"].includes(asset.condition) ||
            (
              asset.next_inspection_date &&
              String(asset.next_inspection_date).slice(0, 10) <= releaseReturnDate
            )
        );

        if (unavailable) {
          return { status: 409, body: {
            error: "ASSET_NOT_AVAILABLE",
            message:
              `${unavailable.asset_number} is borrowed, under maintenance, retired, due for inspection, or not in releasable condition.`,
          } };
        }

        for (const asset of matchingAssets) {
          consumedAssetIds.add(String(asset.id));

          await client.query(
            `INSERT INTO public.borrowing_asset_assignments
              (
                request_id,
                inventory_id,
                asset_id,
                released_by
              )
             VALUES ($1,$2,$3,$4)`,
            [requestId, item.inventory_id, asset.id, userId]
          );

          const assigned = await client.query(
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
            [requestId, request.user_id, asset.id, releaseReturnDate]
          );

          if (!assigned.rowCount) {
            throw new Error(
              `Serialized asset '${asset.asset_number}' changed while it was being released.`
            );
          }
        }
      }
    }

    // The original UPDATE's guard, on the locked row and the changes before it.
    const delta = inventoryDeltas(request.status, nextStatus, Number(item.quantity));
    const counter = counters.get(id) ?? {
      reserved: Number(lockedRow.reserved_quantity),
      borrowed: Number(lockedRow.borrowed_quantity),
      deltaReserved: 0,
      deltaBorrowed: 0,
    };
    if (counter.reserved + delta.reserved < 0 || counter.borrowed + delta.borrowed < 0) {
      throw new Error(
        `Inventory counters are inconsistent for item '${item.inventory_id}'.`
      );
    }
    counter.reserved += delta.reserved;
    counter.borrowed += delta.borrowed;
    counter.deltaReserved += delta.reserved;
    counter.deltaBorrowed += delta.borrowed;
    counters.set(id, counter);
  }

  const changes = [...counters.entries()];
  if (changes.length === 1) {
    const [[id, counter]] = changes;
    const inventoryResult = await client.query(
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
      [counter.deltaReserved, counter.deltaBorrowed, id]
    );
    if (!inventoryResult.rowCount) {
      throw new Error(`Inventory counters are inconsistent for item '${id}'.`);
    }
  } else if (changes.length) {
    const inventoryResult = await client.query(
      `UPDATE inventory
          SET reserved_quantity = inventory.reserved_quantity + change.reserved,
              borrowed_quantity = inventory.borrowed_quantity + change.borrowed,
              updated_at = now()
         FROM unnest($1::bigint[], $2::integer[], $3::integer[]) AS change(id, reserved, borrowed)
        WHERE inventory.id = change.id
          AND inventory.reserved_quantity + change.reserved >= 0
          AND inventory.borrowed_quantity + change.borrowed >= 0
      RETURNING inventory.id`,
      [
        changes.map(([id]) => id),
        changes.map(([, counter]) => counter.deltaReserved),
        changes.map(([, counter]) => counter.deltaBorrowed),
      ]
    );
    if (inventoryResult.rowCount !== changes.length) {
      throw new Error("Inventory counters are inconsistent for this request.");
    }
  }
  return null;
}

// Round 12 (2026-12-23): a valid submission's writes in two statements instead of seven. The
// original (benchmarks/submissionTailBaseline.js) sent, after the checks, one statement each for
// the request, the borrower's signature, the professor authorization, the items and their
// reservations (round 7), the audit entry and the notices (round 10). Now:
//   1. SAVE_SUBMISSION writes the request, signature, authorization, items (in submission order)
//      and reservations as one statement. It returns the request row as the original
//      INSERT ... RETURNING * did, plus the authorization's review token. loadValidationContext has
//      locked the inventory rows FOR UPDATE in id order, as before; the foreign keys are checked
//      at the end of the statement, when the request row exists. A repeated inventory id is summed,
//      as before.
//   2. auditWithNotices writes the audit entry and the two notices together. The audit entry
//      records the returned row as JavaScript serializes it (ids as text, timestamps as ISO
//      strings), so it needs the row first and stays a second statement.
// The low-stock trigger still fires on the reservation, in statement 1, before the submission's
// notices, so all notices keep their id order. Reschedule shares this path.
const SAVE_SUBMISSION = `WITH saved AS (
  INSERT INTO borrow_requests
    (student_name, student_id, borrow_date, return_date, purpose, status, user_id, department_id,
     section_id, assigned_professor_user_id, replaces_request_id, start_time, end_time)
  VALUES ($1, $2, $3::date, $4::date, $5, $6, $7, $8, $9, $10::uuid, $11::bigint, $12::time, $13::time)
  RETURNING *
), signed AS (
  INSERT INTO public.borrow_request_student_signatures
    (request_id, student_user_id, student_name, signature_image, signature_mime_type, signature_hash, consented_at)
  SELECT saved.id, $15::uuid, $16::text, $17::bytea, $18::text, $19::text, now() FROM saved WHERE $14::boolean
), authz AS (
  INSERT INTO public.borrow_request_authorizations (request_id) SELECT saved.id FROM saved RETURNING review_token
), items AS (
  INSERT INTO borrow_request_items (request_id, inventory_id, quantity)
  SELECT saved.id, item.inventory_id, item.quantity
    FROM saved CROSS JOIN unnest($20::bigint[], $21::integer[]) WITH ORDINALITY AS item(inventory_id, quantity, ord)
   ORDER BY item.ord
), reserved AS (
  UPDATE inventory
     SET reserved_quantity = reserved_quantity + item.quantity,
         updated_at = now()
    FROM (SELECT inventory_id, sum(quantity)::integer AS quantity
            FROM unnest($20::bigint[], $21::integer[]) AS item(inventory_id, quantity)
           GROUP BY inventory_id) item
   WHERE inventory.id = item.inventory_id
)
SELECT saved.*, authz.review_token AS authorization_token FROM saved CROSS JOIN authz`;

async function persistSubmission(client, request, validationOptions, borrowerSignature) {
  const requestResult = await client.query(SAVE_SUBMISSION, [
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
    Boolean(borrowerSignature),
    borrowerSignature ? validationOptions.userId : null,
    borrowerSignature?.full_name ?? null,
    borrowerSignature?.image_data ?? null,
    borrowerSignature?.mime_type ?? null,
    borrowerSignature?.image_hash ?? null,
    request.items.map((item) => item.inventoryId),
    request.items.map((item) => item.quantity),
  ]);
  const savedRequest = requestResult.rows[0];

  const message = `${savedRequest.student_name} submitted a borrowing request for ${savedRequest.borrow_date}.`;
  await auditWithNotices(client, validationOptions.actor, {
    action: "borrowing_submitted",
    entityType: "borrowing_request",
    entityId: savedRequest.id,
    newValues: { ...savedRequest, items: request.items },
  }, [
    { to: { user: request.assignedProfessorId }, entry: {
      type: "borrowing_submitted", title: "New borrowing request", message,
      relatedPath: "/professor/requests", entityType: "borrowing_request", entityId: savedRequest.id,
    } },
    { to: { roles: ["admin"] }, entry: {
      type: "borrowing_submitted", title: "New borrowing request", message,
      relatedPath: "/admin/requests", entityType: "borrowing_request", entityId: savedRequest.id,
    } },
  ]);
  return savedRequest;
}

async function withValidation(body, persist, databasePool = pool, validationOptions = {}) {
  const request = normalizeRequest(body);
  const shapeErrors = validateBorrowingRequestShape(request);
  if (shapeErrors.length > 0) {
    return {
      request,
      validation: {
        valid: false,
        status: "Rejected",
        reasons: shapeErrors,
        assignment: null,
        checkedConstraints: [],
      },
    };
  }

  const client = await databasePool.connect();

  try {
    await client.query("BEGIN");
    let borrowerSignature = null;
    if (persist && validationOptions.requireStudentSignature) {
      if (validationOptions.studentConsent !== true) {
        await client.query("ROLLBACK");
        return { request, validation: { valid:false,status:"Rejected",reasons:[{ code:"BORROWER_CONSENT_REQUIRED",message:"Confirm that the borrowing information is correct and consent to applying your saved signature." }],assignment:null,checkedConstraints:[],conflicts:[] } };
      }
      const signatureResult = await client.query(`SELECT signature.image_data,signature.mime_type,signature.image_hash,profile.full_name
        FROM public.student_signatures signature JOIN public.profiles profile ON profile.user_id=signature.student_user_id
        WHERE signature.student_user_id=$1 AND profile.role='student' AND profile.is_active=true FOR UPDATE OF signature`,[validationOptions.userId]);
      borrowerSignature = signatureResult.rows[0] ?? null;
      if (!borrowerSignature) {
        await client.query("ROLLBACK");
        return { request, validation: { valid:false,status:"Rejected",reasons:[{ code:"BORROWER_SIGNATURE_REQUIRED",message:"Set up your borrower signature in Profile & Security before submitting a request." }],assignment:null,checkedConstraints:[],conflicts:[] } };
      }
    }
    if (validationOptions.requireAcademicAssignment) {
      const assignmentError = await validateAcademicAssignment(client, request);
      if (assignmentError) {
        await client.query("ROLLBACK");
        return { request, validation: { valid: false, status: "Rejected", reasons: [assignmentError], assignment: null, checkedConstraints: [], conflicts: [] } };
      }
    }
    if (validationOptions.beforeValidation) await validationOptions.beforeValidation(client, request);
    const closedDate = await findClosure(client, request, request.departmentId);
    if (closedDate) {
      await client.query("ROLLBACK");
      return { request, validation: {
        valid: false, status: "Rejected", assignment: null, conflicts: [],
        checkedConstraints: ["calendar_closure"],
        reasons: [{ code: "CALENDAR_DATE_CLOSED", message: `The borrowing or return date falls on ${closedDate.title}. Choose an open date.` }],
      } };
    }
    const rulesError = await checkRequestRules(client, request, validationOptions.userId ?? null);
    if (rulesError) {
      await client.query("ROLLBACK");
      return { request, validation: { valid: false, status: "Rejected", reasons: [rulesError], assignment: null, checkedConstraints: [], conflicts: [] } };
    }
    const context = await loadValidationContext(client, request, validationOptions.userId ?? null);
    const cspValidation = validateBorrowingRequest({ request, ...context });
    const policyValidation = validatePolicyConstraints({
      request,
      ...context,
      inventoryAvailability: validationOptions.inventoryAvailability ?? context.inventoryAvailability,
      policy: validationOptions.policy,
      now: validationOptions.now,
      outstandingBorrowingId: context.outstandingBorrowingId,
      accountabilityCaseNumber: context.accountabilityCaseNumber,
    });
    const conflicts = detectBorrowingConflicts({
      request,
      existingRequests: context.existingRequests,
      validation: cspValidation,
    });
    const newConflictReasons = conflicts.filter((conflict) =>
      !cspValidation.reasons.some((reason) => reason.code === conflict.code
        && reason.inventoryId === conflict.inventoryId)
    );
    const newPolicyReasons = policyValidation.reasons.filter((policyReason) =>
      !cspValidation.reasons.some((reason) => reason.code === policyReason.code)
      && !newConflictReasons.some((reason) => reason.code === policyReason.code)
    );
    const valid = cspValidation.valid && policyValidation.valid && conflicts.length === 0;
    const validation = Object.freeze({
      ...cspValidation,
      valid,
      status: valid ? "Validated" : "Rejected",
      reasons: Object.freeze([
        ...cspValidation.reasons,
        ...newConflictReasons,
        ...newPolicyReasons,
      ]),
      assignment: valid ? cspValidation.assignment : null,
      checkedConstraints: Object.freeze([
        ...new Set([...cspValidation.checkedConstraints, ...policyValidation.checkedConstraints]),
      ]),
      conflicts,
    });

    if (!validation.valid || !persist) {
      await client.query("ROLLBACK");
      return { request, validation };
    }

    const savedRequest = await persistSubmission(client, request, validationOptions, borrowerSignature);

    await client.query("COMMIT");
    return { request: savedRequest, validation };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function validateBorrowRequest(req, res, next) {
  try {
    await expireDueRequests();
    const result = await withValidation(
      authenticatedStudentRequest(req.body, req.user),
      false,
      pool,
      { userId: req.user.id, actor: req.user, requireAcademicAssignment: true }
    );
    return res.status(result.validation.valid ? 200 : 422).json(result);
  } catch (error) {
    return next(error);
  }
}

async function listBorrowRequests(req, res, next) {
  try {
    await expireDueRequests();
    const studentOnly = req.user.role === "student";
    const result = await pool.query(
      borrowListQueries.optimized /* optimized 2026-12-22; original: borrowListQueries.baseline */,
      [studentOnly, req.user.id, req.user.role === "professor", ["staff", "department_head"].includes(req.user.role), req.user.department_id]
    );

    return res.json({ requests: result.rows.map(serializeBorrowRequest) });
  } catch (error) {
    return next(error);
  }
}

async function cancelBorrowRequest(req, res, next) {
  const requestId = req.params.id;
  const withdrawal = req.user.role === "student";
  const reasonInput = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";

  if (!/^[1-9]\d*$/.test(String(requestId ?? ""))) {
    return res.status(400).json({ error: "INVALID_REQUEST_ID", message: "Borrowing request ID is invalid." });
  }
  if (!withdrawal && (reasonInput.length < 5 || reasonInput.length > 500)) {
    return res.status(422).json({ error: "CANCELLATION_REASON_REQUIRED", message: "Provide a cancellation reason between 5 and 500 characters." });
  }
  if (withdrawal && reasonInput.length > 500) {
    return res.status(422).json({ error: "INVALID_WITHDRAWAL_REASON", message: "The withdrawal reason cannot exceed 500 characters." });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const found = await client.query("SELECT * FROM public.borrow_requests WHERE id=$1 FOR UPDATE", [requestId]);
    if (!found.rowCount) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "REQUEST_NOT_FOUND", message: "Borrowing request was not found." });
    }

    const request = found.rows[0];
    if (withdrawal && String(request.user_id) !== String(req.user.id)) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "REQUEST_NOT_FOUND", message: "Borrowing request was not found." });
    }
    if (req.user.role === "staff" && String(request.department_id) !== String(req.user.department_id)) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "REQUEST_NOT_FOUND", message: "Borrowing request was not found in your department." });
    }
    if (!["Pending", "Validated"].includes(request.status)) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "REQUEST_NOT_CANCELLABLE", message: "Only pending or validated requests can be withdrawn or cancelled." });
    }

    const items = await client.query(
      "SELECT inventory_id,quantity FROM public.borrow_request_items WHERE request_id=$1 ORDER BY inventory_id FOR UPDATE",
      [requestId]
    );
    await releaseReservedItems(client, items.rows, (id) => `Inventory counters are inconsistent for item '${id}'.`);

    const nextStatus = withdrawal ? "Withdrawn" : "Cancelled";
    const reason = reasonInput || "Withdrawn by student.";
    const updated = await client.query(
      `UPDATE public.borrow_requests SET status=$1,cancelled_by=$2,cancelled_at=now(),
         cancellation_reason=$3,cancellation_type=$4,updated_at=now() WHERE id=$5 RETURNING *`,
      [nextStatus, req.user.id, reason, withdrawal ? "withdrawn" : "cancelled", requestId]
    );
    await client.query(
      `UPDATE public.borrow_request_authorizations SET status='rejected',rejected_at=coalesce(rejected_at,now()),
         rejection_reason=$2,updated_at=now() WHERE request_id=$1`,
      [requestId, reason]
    );
    await client.query("DELETE FROM public.calendar_events WHERE borrow_request_id=$1", [requestId]);
    const notice = {
      type: `borrowing_${nextStatus.toLowerCase()}`,
      title: `Borrowing request ${nextStatus.toLowerCase()}`,
      message: `BR-${String(requestId).padStart(3, "0")} was ${nextStatus.toLowerCase()}. Reason: ${reason}`,
      relatedPath: "/admin/requests",
      entityType: "borrowing_request", entityId: requestId,
    };
    // Round 13: the audit entry and its notices in one statement (utils/actionRecord.js).
    await auditWithNotices(client, req.user, {
      action: withdrawal ? "borrowing_withdrawn" : "borrowing_cancelled",
      entityType: "borrowing_request", entityId: requestId,
      oldValues: { status: request.status }, newValues: { status: nextStatus, reason },
      metadata: { previousStage: request.status, cancellationType: withdrawal ? "withdrawn" : "cancelled" },
    }, [
      ...(!withdrawal ? [{ to: { user: request.user_id }, entry: { ...notice, relatedPath: "/my-requests" } }] : []),
      ...(request.status === "Pending" ? [{ to: { user: request.assigned_professor_user_id }, entry: { ...notice, relatedPath: "/professor/requests" } }] : []),
      ...(request.status === "Validated" ? [{ to: { departmentId: request.department_id, role: "staff" }, entry: notice },
        { to: { roles: ["admin"] }, entry: notice }] : []),
    ]);

    await client.query("COMMIT");
    return res.json({ request: updated.rows[0] });
  } catch (error) {
    await client.query("ROLLBACK");
    return next(error);
  } finally {
    client.release();
  }
}

// ============================================================
// FIX #2: Enhanced updateBorrowRequestStatus with proper audit
// ============================================================
async function updateBorrowRequestStatus(req, res, next) {
  const requestId = req.params.id;
  const nextStatus = req.body?.status;

  if (!/^[1-9]\d*$/.test(String(requestId ?? ""))) {
    return res.status(400).json({
      error: "INVALID_REQUEST_ID",
      message: "Borrowing request ID is invalid.",
    });
  }

  try {
    await expireDueRequests();
  } catch (error) {
    return next(error);
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const requestResult = await client.query(
      `SELECT *
         FROM borrow_requests
        WHERE id = $1
        FOR UPDATE`,
      [requestId]
    );

    if (requestResult.rowCount === 0) {
      await client.query("ROLLBACK");

      // FIX: Audit access denial
      await auditTransactionAttempt(null, req.user, "claim_attempt", requestId, {
        transactionMethod: req.body?.transactionSource,
        statusAttempt: nextStatus,
      }, { code: "REQUEST_NOT_FOUND", message: "Request not found" });

      return res.status(404).json({
        error: "REQUEST_NOT_FOUND",
        message: "Borrowing request was not found.",
      });
    }

    const request = requestResult.rows[0];

    if (
      req.user.role === "staff" &&
      String(request.department_id) !== String(req.user.department_id)
    ) {
      await client.query("ROLLBACK");

      // FIX: Audit unauthorized access
      await auditTransactionAttempt(null, req.user, "claim_attempt", requestId, {
        attemptedAction: "cross_department_access",
        userDepartment: req.user.department_id,
        requestDepartment: request.department_id,
      }, { code: "UNAUTHORIZED_DEPARTMENT" });

      return res.status(404).json({
        error: "REQUEST_NOT_FOUND",
        message: "Borrowing request was not found in your department.",
      });
    }

    if (
      req.user.role === "professor" &&
      String(request.assigned_professor_user_id ?? "") !==
        String(req.user.id)
    ) {
      await writeAuditLog(client, req.user, {
        action: "borrowing_assignment_access_denied",
        entityType: "borrowing_request",
        entityId: requestId,
        metadata: {
          attemptedStatus: nextStatus,
          reason: request.assigned_professor_user_id
            ? "NOT_ASSIGNED_PROFESSOR"
            : "PROFESSOR_NOT_ASSIGNED",
        },
      });

      await client.query("COMMIT");

      return res
        .status(
          request.assigned_professor_user_id ? 403 : 409
        )
        .json({
          error: request.assigned_professor_user_id
            ? "NOT_ASSIGNED_PROFESSOR"
            : "PROFESSOR_NOT_ASSIGNED",

          message: request.assigned_professor_user_id
            ? "This request is assigned to another professor."
            : "This request has no assigned professor.",
        });
    }

    if (nextStatus === "Approved") {
      await client.query("ROLLBACK");

      return res.status(409).json({
        error: "CUSTODIAN_WORKFLOW_REQUIRED",
        message:
          "Complete custodian verification and approval instead of changing this status directly.",
      });
    }

    if (nextStatus === "Borrowed") {
      const closure = await findClosure(client, request, request.department_id);
      if (closure) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "CALENDAR_DATE_CLOSED", message: `This request is affected by ${closure.title}. Arrange a new date before release.` });
      }
    }

    // Every rejection needs a reason the student can read, whoever rejects.
    const rejectionReason = String(req.body?.reason ?? "").trim();
    if (
      nextStatus === "Rejected" &&
      (rejectionReason.length < 5 || rejectionReason.length > 500)
    ) {
      await client.query("ROLLBACK");

      return res.status(422).json({
        error: "REJECTION_REASON_REQUIRED",
        message:
          "Provide a rejection reason between 5 and 500 characters.",
      });
    }

    const allowed = STATUS_TRANSITIONS[request.status];

    if (!allowed || !allowed.has(nextStatus)) {
      await client.query("ROLLBACK");

      // FIX: Audit invalid transition
      await auditTransactionAttempt(null, req.user, "status_change_attempt", requestId, {
        currentStatus: request.status,
        attemptedStatus: nextStatus,
        allowedTransitions: Array.from(allowed || []),
      }, { code: "INVALID_TRANSITION" });

      return res.status(409).json({
        error: "INVALID_STATUS_TRANSITION",
        message: `Cannot change a borrowing request from '${request.status}' to '${nextStatus}'.`,
      });
    }

    let releaseDateKey = null;
    let releaseReturnDate = null;
    let releasingSignature = null;
    let manualReleaseReason = null;

    if (nextStatus === "Borrowed") {
      if (!["staff", "admin"].includes(req.user.role)) {
        await client.query("ROLLBACK");

        await auditTransactionAttempt(null, req.user, "claim_attempt", requestId, {
          attemptedAction: "unauthorized_release",
          userRole: req.user.role,
        }, { code: "STAFF_RELEASE_REQUIRED" });

        return res.status(403).json({
          error: "TRANSACTION_PROCESSOR_REQUIRED",
          message:
            "An active Staff or Admin account must process and release the items.",
        });
      }

      const transactionSource =
        req.body?.transactionSource === "manual"
          ? "manual"
          : "qr";

      if (req.body?.identityVerified !== true) {
        await client.query("ROLLBACK");

        await auditTransactionAttempt(null, req.user, "claim_attempt", requestId, {
          transactionMethod: transactionSource,
          identityVerified: false,
        }, { code: "IDENTITY_VERIFICATION_REQUIRED" });

        return res.status(403).json({
          error: "IDENTITY_VERIFICATION_REQUIRED",
          message:
            "Confirm the borrower's identity before releasing items.",
        });
      }

      // Releasing without the borrower's QR is allowed (forgotten or damaged card), but must say why.
      if (transactionSource === "manual") {
        manualReleaseReason = String(req.body?.manualReason ?? "").trim();
        if (manualReleaseReason.length < 5 || manualReleaseReason.length > 500) {
          await client.query("ROLLBACK");

          await auditTransactionAttempt(null, req.user, "claim_attempt", requestId, {
            transactionMethod: "manual",
          }, { code: "MANUAL_REASON_REQUIRED" });

          return res.status(422).json({
            error: "MANUAL_REASON_REQUIRED",
            message:
              "Explain why the items are released without the borrower's QR (5 to 500 characters).",
          });
        }
      }

      if (transactionSource === "qr") {
        let claim;

        try {
          claim = verifyClaimTicket(
            req.body?.claimToken,
            {
              requestId,
              staffId: req.user.id,
            }
          );
        } catch (error) {
          await client.query("ROLLBACK");

          if (error.code === "QR_NOT_CONFIGURED") {
            return res.status(503).json({
              error: error.code,
              message: error.message,
            });
          }

          throw error;
        }

        if (
          !claim ||
          claim.userId !== request.user_id
        ) {
          await client.query("ROLLBACK");

          await auditTransactionAttempt(null, req.user, "claim_attempt", requestId, {
            transactionMethod: "qr",
            claimValid: !!claim,
            userIdMatch: claim?.userId === request.user_id,
          }, { code: "VERIFIED_QR_REQUIRED" });

          return res.status(403).json({
            error: "VERIFIED_QR_REQUIRED",
            message:
              "Scan the borrower's current account QR before releasing items.",
          });
        }

        const qrState = await client.query(
          `SELECT
             is_active,
             qr_status,
             qr_version,
             qr_revoked_at
             FROM public.profiles
            WHERE user_id = $1`,
          [request.user_id]
        );

        const qrProfile = qrState.rows[0];

        if (
          !qrProfile ||
          !qrProfile.is_active ||
          qrProfile.qr_status !== "active" ||
          qrProfile.qr_revoked_at ||
          qrProfile.qr_version !== claim.qrVersion
        ) {
          await client.query("ROLLBACK");

          await auditTransactionAttempt(null, req.user, "claim_attempt", requestId, {
            transactionMethod: "qr",
            qrStatus: qrProfile?.qr_status,
            qrActive: qrProfile?.is_active,
            qrVersionMatch: qrProfile?.qr_version === claim.qrVersion,
          }, { code: "QR_NO_LONGER_ACTIVE" });

          return res.status(409).json({
            error: "QR_NO_LONGER_ACTIVE",
            message:
              "The borrower's QR was revoked, replaced, or deactivated. Scan the currently issued QR again.",
          });
        }
      }

      const returnDate =
        request.return_date.toISOString?.().slice(0, 10) ||
        String(request.return_date).slice(0, 10);

      releaseReturnDate = returnDate;

      const todayParts =
        new Intl.DateTimeFormat("en-CA", {
          timeZone: "Asia/Manila",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).formatToParts(new Date());

      const today = Object.fromEntries(
        todayParts.map((part) => [
          part.type,
          part.value,
        ])
      );

      releaseDateKey =
        `${today.year}-${today.month}-${today.day}`;

      const claimWindowError =
        validateClaimWindow(
          returnDate,
          releaseDateKey
        );

      if (claimWindowError) {
        await client.query("ROLLBACK");

        await auditTransactionAttempt(null, req.user, "claim_attempt", requestId, {
          returnDate,
          todayDate: releaseDateKey,
        }, { code: "CLAIM_WINDOW_EXPIRED" });

        return res.status(409).json(
          claimWindowError
        );
      }

      // Items go out on or after the borrow date, never before it (Manila calendar day).
      const borrowDateKey = String(request.borrow_date ?? "").slice(0, 10);
      if (borrowDateKey > releaseDateKey) {
        await client.query("ROLLBACK");

        await auditTransactionAttempt(null, req.user, "claim_attempt", requestId, {
          borrowDate: borrowDateKey,
          todayDate: releaseDateKey,
        }, { code: "CLAIM_NOT_YET_OPEN" });

        return res.status(409).json({
          error: "CLAIM_NOT_YET_OPEN",
          message: `This request is for ${borrowDateKey}. Items can be released from that day.`,
        });
      }

      releasingSignature =
        await loadTransactionSignature(
          client,
          req.user.id
        );

      if (!releasingSignature?.image_data) {
        await client.query("ROLLBACK");

        await auditTransactionAttempt(null, req.user, "claim_attempt", requestId, {
          signaturePresent: false,
        }, { code: "SIGNATURE_REQUIRED" });

        return res.status(409).json({
          error: "SIGNATURE_REQUIRED",
          message:
            "Save your transaction signature before releasing items.",
        });
      }
    }

    const itemsResult = await client.query(
      `SELECT inventory_id, quantity
         FROM borrow_request_items
        WHERE request_id = $1
        ORDER BY inventory_id
        FOR UPDATE`,
      [requestId]
    );

    let scannedAssets = [];
    const consumedAssetIds = new Set();

    if (nextStatus === "Borrowed") {
      const tokens = Array.isArray(req.body?.assetTokens)
        ? req.body.assetTokens
        : [];

      if (tokens.length > 500) {
        await client.query("ROLLBACK");

        return res.status(422).json({
          error: "TOO_MANY_ASSET_SCANS",
          message:
            "Too many serialized assets were submitted at once.",
        });
      }

      const parsed = tokens.map(parseAssetQr);

      if (parsed.some((entry) => !entry)) {
        await client.query("ROLLBACK");

        return res.status(400).json({
          error: "INVALID_ASSET_QR",
          message:
            "One or more serialized asset QR codes are invalid.",
        });
      }

      const publicIds = parsed.map(
        (entry) => entry.publicId
      );

      if (
        new Set(publicIds).size !==
        publicIds.length
      ) {
        await client.query("ROLLBACK");

        return res.status(409).json({
          error: "DUPLICATE_ASSET_SCAN",
          message:
            "The same serialized asset was scanned more than once.",
        });
      }

      if (publicIds.length) {
        const assetsResult = await client.query(
          `SELECT *
             FROM public.inventory_assets
            WHERE qr_public_id = ANY($1::uuid[])
            ORDER BY id
            FOR UPDATE`,
          [publicIds]
        );

        if (
          assetsResult.rowCount !==
          publicIds.length
        ) {
          await client.query("ROLLBACK");

          return res.status(404).json({
            error: "ASSET_NOT_FOUND",
            message:
              "One or more scanned assets are unknown.",
          });
        }

        const versionById = new Map(
          parsed.map((entry) => [
            entry.publicId.toLowerCase(),
            entry.version,
          ])
        );

        if (
          assetsResult.rows.some(
            (asset) =>
              versionById.get(
                String(asset.qr_public_id).toLowerCase()
              ) !== asset.qr_version
          )
        ) {
          await client.query("ROLLBACK");

          return res.status(409).json({
            error: "ASSET_QR_OUTDATED",
            message:
              "One or more asset QR codes have been replaced.",
          });
        }

        scannedAssets = assetsResult.rows;
      }
    }

    const inventoryRefusal = await applyStatusInventory(client, {
      requestId, request, nextStatus, items: itemsResult.rows, scannedAssets, consumedAssetIds, releaseReturnDate, userId: req.user.id,
    });
    if (inventoryRefusal) {
      await client.query("ROLLBACK");
      return res.status(inventoryRefusal.status).json(inventoryRefusal.body);
    }

    const updatedResult = await client.query(
      `UPDATE borrow_requests
          SET status = $1,
              approved_by =
                CASE
                  WHEN $1='Approved'
                  THEN $3
                  ELSE approved_by
                END,
              approved_at =
                CASE
                  WHEN $1='Approved'
                  THEN now()
                  ELSE approved_at
                END,
              released_by =
                CASE
                  WHEN $1='Borrowed'
                  THEN $3
                  ELSE released_by
                END,
              released_at =
                CASE
                  WHEN $1='Borrowed'
                  THEN now()
                  ELSE released_at
                END,
              borrower_identity_verified =
                CASE
                  WHEN $1='Borrowed'
                  THEN true
                  ELSE borrower_identity_verified
                END,
              updated_at = now()
        WHERE id = $2
      RETURNING *`,
      [
        nextStatus,
        requestId,
        req.user.id,
      ]
    );

    if (nextStatus === "Approved") {
      await client.query(
        `INSERT INTO calendar_events
          (
            title,
            event_date,
            event_type,
            description,
            borrow_request_id
          )
         VALUES ($1, $2, 'borrowing', $3, $4)
         ON CONFLICT (
           borrow_request_id,
           event_type
         )
         WHERE
           borrow_request_id IS NOT NULL
           AND event_type IN (
             'borrowing',
             'return_due'
           )
         DO UPDATE SET
           title = excluded.title,
           event_date = excluded.event_date,
           description = excluded.description,
           updated_at = now()`,
        [
          `Borrowing: ${request.student_name}`,
          request.borrow_date,
          `${
            request.purpose ||
            "Equipment borrowing"
          } (Return: ${
            request.return_date
              .toISOString?.()
              .slice(0, 10) ||
            request.return_date
          })`,
          requestId,
        ]
      );
    }

    if (nextStatus === "Borrowed") {
      const extra = scannedAssets.find(
        (asset) =>
          !consumedAssetIds.has(
            String(asset.id)
          )
      );

      if (extra) {
        await client.query("ROLLBACK");

        return res.status(409).json({
          error: "ASSET_NOT_REQUESTED",
          message:
            `${extra.asset_number} does not belong to this borrowing request.`,
        });
      }

      await client.query(
        `INSERT INTO public.borrowing_transaction_signatures
          (
            request_id,
            transaction_type,
            staff_user_id,
            staff_name,
            signature_image,
            signature_mime_type,
            signature_hash
          )
         VALUES (
           $1,
           'release',
           $2,
           $3,
           $4,
           $5,
           $6
         )`,
        [
          requestId,
          req.user.id,
          releasingSignature.full_name,
          releasingSignature.image_data,
          releasingSignature.mime_type,
          releasingSignature.image_hash,
        ]
      );
    }

    if (nextStatus === "Borrowed") {
      await client.query(
        `INSERT INTO calendar_events
          (
            title,
            event_date,
            event_type,
            description,
            borrow_request_id
          )
         VALUES (
           $1,
           (now() AT TIME ZONE 'Asia/Manila')::date,
           'borrowing',
           $2,
           $3
         )
         ON CONFLICT (
           borrow_request_id,
           event_type
         )
         WHERE
           borrow_request_id IS NOT NULL
           AND event_type IN (
             'borrowing',
             'return_due'
           )
         DO UPDATE SET
           title = excluded.title,
           event_date = excluded.event_date,
           description = excluded.description,
           updated_at = now()`,
        [
          `Borrowed: BR-${String(
            requestId
          ).padStart(3, "0")}`,

          `${request.student_name} borrowed ${
            itemsResult.rows
              .map(
                (item) =>
                  `item #${item.inventory_id} × ${item.quantity}`
              )
              .join("; ")
          }. Return due ${
            request.return_date
              .toISOString?.()
              .slice(0, 10) ||
            request.return_date
          }.`,
          requestId,
        ]
      );

      await client.query(
        `INSERT INTO calendar_events
          (
            title,
            event_date,
            event_type,
            description,
            borrow_request_id
          )
         VALUES (
           $1,
           $2::date,
           'return_due',
           $3,
           $4
         )
         ON CONFLICT (
           borrow_request_id,
           event_type
         )
         WHERE
           borrow_request_id IS NOT NULL
           AND event_type IN (
             'borrowing',
             'return_due'
           )
         DO UPDATE SET
           event_date = excluded.event_date,
           updated_at = now()`,
        [
          `Return due: BR-${String(
            requestId
          ).padStart(3, "0")}`,
          request.return_date,
          "Return all outstanding items by this date.",
          requestId,
        ]
      );
    }

    if (nextStatus === "Rejected") {
      await client.query(
        `DELETE FROM calendar_events
          WHERE borrow_request_id = $1`,
        [requestId]
      );

      if (request.status === "Pending") {
        await client.query(
          `UPDATE public.borrow_request_authorizations
              SET status='rejected',
                  professor_user_id=$2,
                  professor_name=$3,
                  rejected_at=now(),
                  rejection_reason=$4,
                  updated_at=now()
            WHERE request_id=$1
              AND status='awaiting'`,
          [
            requestId,
            req.user.id,
            req.user.full_name,
            String(
              req.body?.reason ??
                "Request rejected during review."
            ).slice(0, 500),
          ]
        );
      }
    }

    // ========================================================
    // FIX #3: Comprehensive audit logging for claim/release
    // ========================================================
    // Round 13: written with the notices below, in one statement (utils/actionRecord.js).
    const auditEntry = {
      action: nextStatus === "Borrowed" ? "borrowing_claimed" : "borrowing_status_changed",
      entityType: "borrowing_request",
      entityId: requestId,
      oldValues: {
        status: request.status,
      },
      newValues: {
        status: nextStatus,
        reason: nextStatus === "Rejected" ? rejectionReason : undefined,
        transactionSource:
          nextStatus === "Borrowed"
            ? (
                req.body?.transactionSource ===
                "manual"
                  ? "manual"
                  : "qr"
              )
            : null,
        identityVerified:
          nextStatus === "Borrowed"
            ? req.body?.identityVerified === true
            : null,
        serializedAssets:
          nextStatus === "Borrowed"
            ? scannedAssets.map(
                (asset) =>
                  asset.asset_number
              )
            : [],
      },
      metadata: {
        transactionSource:
          nextStatus === "Borrowed"
            ? (req.body?.transactionSource === "manual" ? "manual" : "qr")
            : null,
        identityVerified:
          nextStatus === "Borrowed"
            ? req.body?.identityVerified === true
            : null,
        assetCount:
          scannedAssets.length,
        staffId: req.user.id,
        staffName: req.user.full_name,
        borrowerId: request.user_id,
        departmentId: request.department_id,
        manualReason: manualReleaseReason,
      },
    };

    // The Custodian Head sees every release made without the borrower's QR.
    // Round 10: that notice and the borrower's go in one statement (notifyAll); round 13: with
    // the audit entry too.
    const manualReleaseNotice = manualReleaseReason ? [{ to: { roles: ["admin"] }, entry: {
      type: "manual_release",
      title: "Items released without QR",
      message: `BR-${String(requestId).padStart(3, "0")} was released by ${req.user.full_name} without the borrower's QR. Reason: ${manualReleaseReason}`,
      relatedPath: "/admin/requests",
      entityType: "borrowing_request",
      entityId: requestId,
    } }] : [];

    await auditWithNotices(client, req.user, auditEntry, [...manualReleaseNotice, { to: { user: request.user_id }, entry: {
      type: `borrowing_${String(
        nextStatus
      ).toLowerCase()}`,

      title:
        nextStatus === "Approved"
          ? "Borrowing request ready for claim"
          : `Borrowing request ${String(
              nextStatus
            ).toLowerCase()}`,

      message:
        nextStatus === "Approved"
          ? `Your borrowing request BR-${String(
              requestId
            ).padStart(
              3,
              "0"
            )} is approved and ready for claim.`
          : `Your borrowing request BR-${String(
              requestId
            ).padStart(
              3,
              "0"
            )} is now ${String(
              nextStatus
            ).toLowerCase()}.${nextStatus === "Rejected" ? ` Reason: ${rejectionReason}` : ""}`,

      relatedPath: "/my-requests",
      entityType: "borrowing_request",
      entityId: requestId,
    } }]);

    const receipt =
      nextStatus === "Borrowed"
        ? await createTransactionReceipt(
            client,
            {
              requestId,
              receiptType: "claim",
              createdBy: req.user.id,
              transactionMethod: manualReleaseReason ? "manual" : "qr",
              manualReason: manualReleaseReason,
            }
          )
        : null;

    if (nextStatus === "Borrowed") {
      await archiveBorrowingDocument(
        client,
        {
          requestId,
          state: "released",
          actorId: req.user.id,
        }
      );
    }

    if (receipt) {
      await writeAuditLog(
        client,
        req.user,
        {
          action:
            "transaction_receipt_created",
          entityType:
            "transaction_receipt",
          entityId: receipt.id,
          newValues: {
            receiptNumber:
              receipt.receipt_number,
            receiptType:
              "claim",
            requestId,
          },
        }
      );
    }

    await client.query("COMMIT");

    return res.json({
      request: updatedResult.rows[0],
      receipt,
    });
  } catch (error) {
    await client.query("ROLLBACK");
    return next(error);
  } finally {
    client.release();
  }
}

// Round 9 (2026-12-23): record a return's items. The original loop (kept in
// benchmarks/returnPathBaseline.js) sent, per item, an INSERT of the return line and an UPDATE
// of the inventory counters (2K statements), then the item's accountability cases. Two or more
// items now go as one INSERT (in submission order, so the lines get their ids in the same order)
// and one UPDATE, then the same cases in the same order:
//   - the inventory rows were locked FOR UPDATE in id order earlier in the handler, so the one
//     UPDATE takes no new row lock and cannot change the lock order;
//   - each row keeps the original guard (enough units borrowed); an item that fails it is
//     reported by the same message, naming the first such item in submission order;
//   - a return never lowers an item's usable stock (it changes by the good units), so the
//     low-stock trigger on inventory never fires here, whatever order the UPDATE visits rows in.
// Item ids are distinct (returnErrors rejects a repeated item). One item keeps the original
// statements. `previous` (units already accounted for per item) is updated as before.
const RECORD_RETURN_ITEMS = `INSERT INTO borrowing_return_items
    (return_id, request_id, inventory_id, good_quantity, damaged_quantity, missing_quantity, condition_note)
  SELECT $1, $2, item.inventory_id, item.good_quantity, item.damaged_quantity, item.missing_quantity, item.condition_note
    FROM unnest($3::bigint[], $4::integer[], $5::integer[], $6::integer[], $7::text[])
      WITH ORDINALITY AS item(inventory_id, good_quantity, damaged_quantity, missing_quantity, condition_note, ord)
   ORDER BY item.ord`;
const RETURN_INVENTORY_COUNTERS = `UPDATE inventory
    SET borrowed_quantity = inventory.borrowed_quantity - change.accounted,
        breakage = COALESCE(inventory.breakage, 0) + change.damaged,
        missing = COALESCE(inventory.missing, 0) + change.missing,
        updated_at = now()
   FROM unnest($1::bigint[], $2::integer[], $3::integer[], $4::integer[]) AS change(id, accounted, damaged, missing)
  WHERE inventory.id = change.id AND inventory.borrowed_quantity >= change.accounted
  RETURNING inventory.id::text AS id`;

async function recordReturnItems(client, { requestId, returnId, request, user, items, previous }) {
  const accountedOf = (item) => item.goodQuantity + item.damagedQuantity + item.missingQuantity;
  if (items.length === 1) {
    const [item] = items;
    await client.query(
      `INSERT INTO borrowing_return_items
        (return_id, request_id, inventory_id, good_quantity, damaged_quantity, missing_quantity, condition_note)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [returnId, requestId, item.inventoryId, item.goodQuantity, item.damagedQuantity, item.missingQuantity, item.conditionNote || null]
    );
    const inventoryResult = await client.query(
      `UPDATE inventory SET borrowed_quantity = borrowed_quantity - $1,
          breakage = COALESCE(breakage, 0) + $2, missing = COALESCE(missing, 0) + $3, updated_at = now()
        WHERE id = $4 AND borrowed_quantity >= $1 RETURNING id`,
      [accountedOf(item), item.damagedQuantity, item.missingQuantity, item.inventoryId]
    );
    if (!inventoryResult.rowCount) throw new Error(`Inventory counters are inconsistent for item '${item.inventoryId}'.`);
  } else if (items.length > 1) {
    await client.query(RECORD_RETURN_ITEMS, [returnId, requestId, items.map((item) => item.inventoryId),
      items.map((item) => item.goodQuantity), items.map((item) => item.damagedQuantity), items.map((item) => item.missingQuantity),
      items.map((item) => item.conditionNote || null)]);
    const updated = await client.query(RETURN_INVENTORY_COUNTERS, [items.map((item) => item.inventoryId),
      items.map(accountedOf), items.map((item) => item.damagedQuantity), items.map((item) => item.missingQuantity)]);
    const done = new Set(updated.rows.map((row) => String(row.id)));
    const short = items.find((item) => !done.has(String(item.inventoryId)));
    if (short) throw new Error(`Inventory counters are inconsistent for item '${short.inventoryId}'.`);
  }
  for (const item of items) {
    for (const [incidentType, affectedQuantity] of [["damaged", item.damagedQuantity], ["missing", item.missingQuantity]]) {
      if (affectedQuantity <= 0) continue;
      const accountability = await client.query(
        `INSERT INTO public.accountability_cases
          (request_id,return_id,inventory_id,user_id,incident_type,affected_quantity,description,evidence_notes,opened_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$8)
         ON CONFLICT (return_id,inventory_id,incident_type) WHERE return_id IS NOT NULL DO NOTHING
         RETURNING id,case_number`,
        [requestId,returnId,item.inventoryId,request.user_id,incidentType,affectedQuantity,item.conditionNote,user.id]
      );
      if (accountability.rowCount) {
        // Round 13: the case's audit entry and notice in one statement (utils/actionRecord.js).
        await auditWithNotices(client,user,{ action:"accountability_case_created",entityType:"accountability_case",entityId:accountability.rows[0].id,newValues:{caseNumber:accountability.rows[0].case_number,requestId,incidentType,affectedQuantity} },
          [{ to:{ user:request.user_id },entry:{ type:"accountability_created",title:"Accountability case opened",message:`${accountability.rows[0].case_number} was opened for ${affectedQuantity} ${incidentType} unit(s). Review the case details and coordinate with the stockroom.`,relatedPath:"/my-accountability",entityType:"accountability_case",entityId:accountability.rows[0].id } }]);
      }
    }
    previous.set(String(item.inventoryId), (previous.get(String(item.inventoryId)) ?? 0) + accountedOf(item));
  }
}

// ============================================================
// FIX #4: Enhanced processBorrowingReturn with proper audit
// ============================================================
async function processBorrowingReturn(req, res, next) {
  const requestId = req.params.id;
  if (!/^[1-9]\d*$/.test(String(requestId ?? ""))) {
    return res.status(400).json({ error: "INVALID_REQUEST_ID", message: "Borrowing request ID is invalid." });
  }
  const returnData = normalizeReturn(req.body);
  const errors = returnErrors(returnData);
  if (errors.length) return res.status(422).json({ error: "INVALID_RETURN", reasons: errors });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const requestResult = await client.query(`SELECT * FROM borrow_requests WHERE id = $1 FOR UPDATE`, [requestId]);
    if (!requestResult.rowCount) {
      await client.query("ROLLBACK");
      
      // FIX: Audit return attempt on nonexistent request
      await auditTransactionAttempt(null, req.user, "return_attempt", requestId, {
        transactionMethod: returnData.transactionSource,
      }, { code: "REQUEST_NOT_FOUND" });

      return res.status(404).json({ error: "REQUEST_NOT_FOUND", message: "Borrowing request was not found." });
    }
    if (returnData.idempotencyKey) {
      const duplicateResult = await client.query(
        `SELECT returned.*, request.status AS request_status
           FROM borrowing_returns returned
           JOIN borrow_requests request ON request.id=returned.request_id
          WHERE returned.idempotency_key=$1`, [returnData.idempotencyKey]
      );
      if (duplicateResult.rowCount) {
        await client.query("ROLLBACK");
        const existing = duplicateResult.rows[0];
        if (String(existing.request_id) !== String(requestId)) {
          return res.status(409).json({ error: "RETURN_IDENTIFIER_REUSED", message: "This return submission identifier belongs to another request." });
        }
        return res.json({ return: existing, request: { id: Number(requestId), status: existing.request_status }, complete: existing.request_status === "Returned", duplicate: true });
      }
    }
    const request = requestResult.rows[0];
    if (req.user.role === "staff" && String(request.department_id) !== String(req.user.department_id)) {
      await client.query("ROLLBACK");
      
      // FIX: Audit unauthorized return
      await auditTransactionAttempt(null, req.user, "return_attempt", requestId, {
        attemptedAction: "cross_department_access",
        userDepartment: req.user.department_id,
        requestDepartment: request.department_id,
      }, { code: "UNAUTHORIZED_DEPARTMENT" });

      return res.status(404).json({ error: "REQUEST_NOT_FOUND", message: "Borrowing request was not found in your department." });
    }
    if (request.status !== "Borrowed") {
      await client.query("ROLLBACK");
      
      // FIX: Audit return attempt on non-borrowed request
      await auditTransactionAttempt(null, req.user, "return_attempt", requestId, {
        currentStatus: request.status,
        transactionMethod: returnData.transactionSource,
      }, { code: "REQUEST_NOT_BORROWED" });

      return res.status(409).json({ error: "REQUEST_NOT_BORROWED", message: "Only borrowed requests can be returned." });
    }
    if (returnData.transactionSource === "qr_return") {
      // A QR return must follow a scan of this borrower's current QR by this staff member.
      let ticket = null;
      try { ticket = verifyReturnTicket(req.body?.returnToken, { staffId: req.user.id }); }
      catch (error) { if (error.code !== "QR_NOT_CONFIGURED") throw error; }
      const borrower = ticket && String(ticket.userId) === String(request.user_id)
        ? (await client.query("SELECT qr_version,qr_status,qr_revoked_at FROM public.profiles WHERE user_id=$1", [request.user_id])).rows[0]
        : null;
      if (!borrower || borrower.qr_version !== ticket.qrVersion || borrower.qr_status !== "active" || borrower.qr_revoked_at) {
        await client.query("ROLLBACK");
        await auditTransactionAttempt(null, req.user, "return_attempt", requestId, {
          transactionMethod: "qr_return", ticketValid: Boolean(ticket),
        }, { code: "VERIFIED_QR_REQUIRED" });
        return res.status(403).json({ error: "VERIFIED_QR_REQUIRED", message: "Scan the borrower's current QR again, or record this as a manual return." });
      }
    }
    const receivingSignature = await loadTransactionSignature(client, req.user.id);
    if (!receivingSignature?.image_data) {
      await client.query("ROLLBACK");
      
      // FIX: Audit missing signature
      await auditTransactionAttempt(null, req.user, "return_attempt", requestId, {
        signaturePresent: false,
      }, { code: "SIGNATURE_REQUIRED" });

      return res.status(409).json({ error:"SIGNATURE_REQUIRED",message:"Save your transaction signature before receiving returned items." });
    }

    const requestedResult = await client.query(
      `SELECT inventory_id, quantity FROM borrow_request_items WHERE request_id = $1 ORDER BY inventory_id FOR UPDATE`, [requestId]
    );
    const trackingResult = await client.query(
      `SELECT id, tracking_type FROM inventory WHERE id=ANY($1::bigint[]) ORDER BY id FOR UPDATE`,
      [requestedResult.rows.map((item) => item.inventory_id)]
    );
    const trackingById = new Map(trackingResult.rows.map((item) => [String(item.id), item.tracking_type]));
    for (const item of requestedResult.rows) item.tracking_type = trackingById.get(String(item.inventory_id)) ?? "bulk";
    const totalsResult = await client.query(
      `SELECT inventory_id, SUM(good_quantity + damaged_quantity + missing_quantity)::integer AS accounted
         FROM borrowing_return_items WHERE request_id = $1 GROUP BY inventory_id`, [requestId]
    );
    const requested = new Map(requestedResult.rows.map((item) => [String(item.inventory_id), Number(item.quantity)]));
    const previous = new Map(totalsResult.rows.map((item) => [String(item.inventory_id), Number(item.accounted)]));
    const submittedItems = returnData.items.filter((item) => item.goodQuantity + item.damagedQuantity + item.missingQuantity > 0);
    for (const item of submittedItems) {
      const id = String(item.inventoryId);
      if (!requested.has(id)) {
        await client.query("ROLLBACK");
        return res.status(422).json({ error: "RETURN_ITEM_NOT_REQUESTED", message: `Inventory item '${id}' is not part of this request.` });
      }
      const accounted = item.goodQuantity + item.damagedQuantity + item.missingQuantity;
      const outstanding = requested.get(id) - (previous.get(id) ?? 0);
      if (accounted > outstanding) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "RETURN_QUANTITY_EXCEEDED", message: `Only ${outstanding} unit(s) remain outstanding for inventory item '${id}'.` });
      }
    }

    const parsedReturnAssets = returnData.assets.map((asset) => ({ ...asset, parsed: parseAssetQr(asset.token) }));
    if (parsedReturnAssets.some((asset) => !asset.parsed)) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "INVALID_ASSET_QR", message: "One or more serialized asset QR codes are invalid." });
    }
    let returnedAssetRows = [];
    if (parsedReturnAssets.length) {
      const publicIds = parsedReturnAssets.map((entry) => entry.parsed.publicId);
      if (new Set(publicIds).size !== publicIds.length) { await client.query("ROLLBACK"); return res.status(409).json({ error: "DUPLICATE_ASSET_SCAN", message: "The same serialized asset was scanned more than once." }); }
      const assetResult = await client.query(
        `SELECT asset.*, assignment.id AS assignment_id
           FROM public.inventory_assets asset JOIN public.borrowing_asset_assignments assignment ON assignment.asset_id=asset.id
          WHERE asset.qr_public_id=ANY($1::uuid[]) AND assignment.request_id=$2 AND assignment.returned_at IS NULL
          ORDER BY asset.id FOR UPDATE OF asset, assignment`, [publicIds, requestId]
      );
      if (assetResult.rowCount !== parsedReturnAssets.length) { await client.query("ROLLBACK"); return res.status(409).json({ error: "ASSET_NOT_ASSIGNED", message: "A scanned asset is not an outstanding unit from this request." }); }
      const submittedById = new Map(parsedReturnAssets.map((entry) => [entry.parsed.publicId.toLowerCase(), entry]));
      returnedAssetRows = assetResult.rows.map((row) => ({ ...row, submitted: submittedById.get(String(row.qr_public_id).toLowerCase()) }));
      if (returnedAssetRows.some((row) => row.qr_version !== row.submitted.parsed.version || row.status !== "borrowed" || String(row.current_borrow_request_id) !== String(requestId))) {
        await client.query("ROLLBACK"); return res.status(409).json({ error: "ASSET_RETURN_STATE_INVALID", message: "A scanned asset QR is outdated or its assignment state changed." });
      }
    }
    let missingAssetRows = [];
    if (returnData.missingAssets.length) {
      const missingIds = returnData.missingAssets.map((asset) => String(asset.assetId));
      const missingResult = await client.query(
        `SELECT asset.*, assignment.id AS assignment_id
           FROM public.inventory_assets asset JOIN public.borrowing_asset_assignments assignment ON assignment.asset_id=asset.id
          WHERE asset.id=ANY($1::bigint[]) AND assignment.request_id=$2 AND assignment.returned_at IS NULL
          ORDER BY asset.id FOR UPDATE OF asset, assignment`, [missingIds, requestId]
      );
      if (missingResult.rowCount !== missingIds.length) { await client.query("ROLLBACK"); return res.status(409).json({ error: "MISSING_ASSET_NOT_OUTSTANDING", message: "A selected asset is not an outstanding unit from this request or was already reported." }); }
      const reasonById = new Map(returnData.missingAssets.map((asset) => [String(asset.assetId), asset.reason]));
      missingAssetRows = missingResult.rows.map((row) => ({ ...row, incidentReason: reasonById.get(String(row.id)) }));
      if (missingAssetRows.some((row) => row.status !== "borrowed" || String(row.current_borrow_request_id) !== String(requestId))) {
        await client.query("ROLLBACK"); return res.status(409).json({ error: "MISSING_ASSET_STATE_INVALID", message: "A selected asset is no longer assigned as borrowed for this request." });
      }
      const scannedIds = new Set(returnedAssetRows.map((asset) => String(asset.id)));
      if (missingAssetRows.some((asset) => scannedIds.has(String(asset.id)))) { await client.query("ROLLBACK"); return res.status(409).json({ error: "ASSET_RETURN_CONFLICT", message: "An asset cannot be both scanned as returned and reported missing." }); }
    }
    for (const requestedItem of requestedResult.rows.filter((item) => item.tracking_type === "serialized")) {
      const submitted = submittedItems.find((item) => String(item.inventoryId) === String(requestedItem.inventory_id));
      const assets = returnedAssetRows.filter((asset) => String(asset.inventory_id) === String(requestedItem.inventory_id));
      const missingAssets = missingAssetRows.filter((asset) => String(asset.inventory_id) === String(requestedItem.inventory_id));
      const accounted = submitted ? submitted.goodQuantity + submitted.damagedQuantity + submitted.missingQuantity : 0;
      const good = assets.filter((asset) => ["good", "fair"].includes(asset.submitted.condition)).length;
      const damaged = assets.filter((asset) => asset.submitted.condition === "damaged").length;
      if (accounted !== assets.length + missingAssets.length || (submitted && (submitted.goodQuantity !== good || submitted.damagedQuantity !== damaged || submitted.missingQuantity !== missingAssets.length))) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "SERIALIZED_RETURN_SCAN_MISMATCH", message: "Serialized return totals must match every scanned or explicitly reported missing asset." });
      }
    }

    const returnResult = await client.query(
      `INSERT INTO borrowing_returns (request_id, processed_by, remarks, idempotency_key) VALUES ($1, $2, $3, $4) RETURNING *`,
      [requestId, req.user.id, returnData.remarks || null, returnData.idempotencyKey || null]
    );
    await client.query(`INSERT INTO public.borrowing_transaction_signatures
      (request_id,transaction_type,return_id,staff_user_id,staff_name,signature_image,signature_mime_type,signature_hash)
      VALUES ($1,'return',$2,$3,$4,$5,$6,$7)`,[requestId,returnResult.rows[0].id,req.user.id,receivingSignature.full_name,
      receivingSignature.image_data,receivingSignature.mime_type,receivingSignature.image_hash]);
    await recordReturnItems(client, { requestId, returnId: returnResult.rows[0].id, request, user: req.user, items: submittedItems, previous });
    for (const asset of returnedAssetRows) {
      const damaged = asset.submitted.condition === "damaged";
      await client.query(
        `UPDATE public.borrowing_asset_assignments  SET returned_by=$2, returned_at=now(), return_condition=$3, condition_note=$4, return_id=$5 WHERE id=$1`,
        [asset.assignment_id, req.user.id, asset.submitted.condition, asset.submitted.conditionNote || null, returnResult.rows[0].id]
      );
      await writeAuditLog(client, req.user, {
        action: "serialized_asset_returned",
        entityType: "inventory_asset",
        entityId: asset.id,
        oldValues: {
          status: asset.status,
          condition: asset.condition,
          currentBorrowRequestId:
            asset.current_borrow_request_id,
        },
        newValues: {
          status: damaged
            ? "maintenance"
            : "available",
          condition:
            asset.submitted.condition,
          conditionNote:
            asset.submitted.conditionNote || null,
          requestId,
          returnId:
            returnResult.rows[0].id,
          assetNumber:
            asset.asset_number,
        },
        metadata: {
          transactionSource:
            returnData.transactionSource,
          returnCondition:
            asset.submitted.condition,
          conditionNote:
            asset.submitted.conditionNote || null,
        },
      });
      if (damaged) {
        await client.query(
          `INSERT INTO public.asset_maintenance_records
            (asset_id, inventory_id, source, status, problem_description, opened_by)
           SELECT $1,$2,'damaged_return','under_inspection',$3,$4
           WHERE NOT EXISTS (SELECT 1 FROM public.asset_maintenance_records WHERE asset_id=$1 AND status IN ('under_inspection','under_repair'))`,
          [asset.id, asset.inventory_id, asset.submitted.conditionNote, req.user.id]
        );
      }
    }
    for (const asset of missingAssetRows) {
      await client.query(
        `UPDATE public.borrowing_asset_assignments SET returned_by=$2, returned_at=now(), return_condition='missing', condition_note=$3, return_id=$4 WHERE id=$1`,
        [asset.assignment_id, req.user.id, asset.incidentReason, returnResult.rows[0].id]
      );
      await client.query(
        `UPDATE public.inventory_assets SET status='missing', condition='missing', maintenance_note=$2,
           current_borrow_request_id=NULL, current_borrower_user_id=NULL, updated_at=now() WHERE id=$1`, [asset.id, asset.incidentReason]
      );
      const incident = await client.query(
        `INSERT INTO public.serialized_asset_incidents (request_id, assignment_id, asset_id, reason, reported_by)
         VALUES ($1,$2,$3,$4,$5) RETURNING id`, [requestId, asset.assignment_id, asset.id, asset.incidentReason, req.user.id]
      );
      await writeAuditLog(client, req.user, { action: "serialized_asset_reported_missing", entityType: "serialized_asset_incident", entityId: incident.rows[0].id, newValues: { requestId, assetId: asset.id, assetNumber: asset.asset_number, reason: asset.incidentReason } });
    }
    if (missingAssetRows.length) {
      await notifyRoles(client, ["admin"], {
        type: "serialized_asset_missing", title: "Serialized asset reported missing",
        message: `${missingAssetRows.map((asset) => asset.asset_number).join(", ")} reported missing from BR-${String(requestId).padStart(3, "0")}.`,
        relatedPath: "/admin/inventory", entityType: "borrowing_request", entityId: requestId,
      });
    }

    const complete = requestedResult.rows.every((item) => (previous.get(String(item.inventory_id)) ?? 0) === Number(item.quantity));
    const updatedResult = await client.query(
      `UPDATE borrow_requests SET status = CASE WHEN $2 THEN 'Returned' ELSE status END,
          actual_returned_at = CASE WHEN $2 THEN now() ELSE actual_returned_at END,
          overdue_resolved_at = CASE WHEN $2 AND overdue_detected_at IS NOT NULL THEN now() ELSE overdue_resolved_at END,
          updated_at = now()
        WHERE id = $1 RETURNING *`, [requestId, complete]
    );
    const returnedUnits = submittedItems.reduce(
      (sum, item) => sum + item.goodQuantity + item.damagedQuantity + item.missingQuantity, 0
    );
    const returnedItems = submittedItems.map((item) =>
      `item #${item.inventoryId}: ${item.goodQuantity} good, ${item.damagedQuantity} damaged, ${item.missingQuantity} missing`
    ).join("; ");
    await client.query(
      `INSERT INTO calendar_events
        (title, event_date, event_type, description, borrow_request_id, borrowing_return_id)
       VALUES ($1, (now() AT TIME ZONE 'Asia/Manila')::date, $2, $3, $4, $5)`,
      [
        `${complete ? "Returned" : "Partial return"}: BR-${String(requestId).padStart(3, "0")}`,
        complete ? "return_completed" : "return_partial",
        `${returnedUnits} unit(s) accounted for (${returnedItems}). ${complete ? "All items returned." : "Outstanding items remain."}`,
        requestId,
        returnResult.rows[0].id,
      ]
    );
    if (complete) {
      await client.query(`DELETE FROM calendar_events WHERE borrow_request_id = $1 AND event_type = 'return_due'`, [requestId]);
    }

    // ========================================================
    // FIX #5: Comprehensive audit logging for return
    // ========================================================
    // Round 13: the audit entry and the borrower's notice in one statement (utils/actionRecord.js).
    await auditWithNotices(client, req.user, {
      action: "borrowing_return_processed",
      entityType: "borrowing_request",
      entityId: requestId,
      oldValues: {
        status: request.status,
      },
      newValues: {
        status: updatedResult.rows[0].status,
        complete,
        returnId: returnResult.rows[0].id,
        items: submittedItems,
        remarks: returnData.remarks,
        transactionSource: returnData.transactionSource,
      },
      metadata: {
        transactionSource: returnData.transactionSource,
        returnedUnits,
        complete,
        returnedAssets: returnedAssetRows.length,
        missingAssets: missingAssetRows.length,
        staffId: req.user.id,
        staffName: req.user.full_name,
        borrowerId: request.user_id,
        departmentId: request.department_id,
        idempotencyKey: returnData.idempotencyKey,
      },
    }, [{ to: { user: request.user_id }, entry: {
      type: complete ? "borrowing_returned" : "borrowing_partial_return",
      title: complete ? "Borrowing return completed" : "Partial return recorded",
      message: complete ? `All items for BR-${String(requestId).padStart(3, "0")} have been accounted for.`
        : `A partial return was recorded for BR-${String(requestId).padStart(3, "0")}. Outstanding items remain.`,
      relatedPath: "/my-requests", entityType: "borrowing_request", entityId: requestId,
    } }]);

    const receipt = await createTransactionReceipt(client, { requestId, receiptType: "return", returnId: returnResult.rows[0].id, createdBy: req.user.id,
      transactionMethod: returnData.transactionSource === "qr_return" ? "qr" : "manual" });
    await writeAuditLog(client, req.user, {
      action: "transaction_receipt_created",
      entityType: "transaction_receipt",
      entityId: receipt.id,
      newValues: {
        receiptNumber: receipt.receipt_number,
        receiptType: "return",
        requestId,
        returnId: returnResult.rows[0].id,
      },
    });

    await archiveBorrowingDocument(client,{requestId,state:complete?"finalized":"partially_returned",actorId:req.user.id});
    await client.query("COMMIT");
    return res.status(201).json({ return: returnResult.rows[0], request: updatedResult.rows[0], receipt, complete });
  } catch (error) {
    await client.query("ROLLBACK");
    
    // FIX: Audit critical errors
    await auditTransactionAttempt(null, req.user, "return_attempt", requestId, {
      errorOccurred: true,
      transactionMethod: req.body?.transactionSource,
    }, error);

    return next(error);
  } finally {
    client.release();
  }
}

async function createBorrowRequest(req, res, next) {
  try {
    await expireDueRequests();
    const result = await withValidation(
      authenticatedStudentRequest(req.body, req.user),
      true,
      pool,
      { userId: req.user.id, actor: req.user, requireAcademicAssignment: true,
        requireStudentSignature: true, studentConsent: req.body?.borrowerConsent === true }
    );
    return res.status(result.validation.valid ? 201 : 422).json(result);
  } catch (error) {
    return next(error);
  }
}

async function rescheduleBorrowRequest(req, res, next) {
  const originalId = req.params.id;
  const borrowDate = req.body?.borrowDate;
  const returnDate = req.body?.returnDate;
  const startTime = req.body?.startTime ?? null;
  const endTime = req.body?.endTime ?? null;
  if (!/^[1-9]\d*$/.test(String(originalId)) || !isValidDate(borrowDate) || !isValidDate(returnDate)) {
    return res.status(422).json({ message: "Enter a valid request ID and replacement dates." });
  }
  if (req.body?.borrowerConsent !== true) {
    return res.status(422).json({ message: "Confirm that your saved signature may be applied to the replacement request." });
  }
  try {
    await expireDueRequests();
    const source = await pool.query(
      `SELECT br.*, COALESCE(json_agg(json_build_object('inventoryId', item.inventory_id, 'quantity', item.quantity)
        ORDER BY item.inventory_id) FILTER (WHERE item.inventory_id IS NOT NULL), '[]'::json) AS items
         FROM public.borrow_requests br LEFT JOIN public.borrow_request_items item ON item.request_id=br.id
        WHERE br.id=$1 AND br.user_id=$2 GROUP BY br.id`, [originalId, req.user.id]
    );
    const original = source.rows[0];
    if (!original) return res.status(404).json({ message: "Request not found." });
    if (!["Pending", "Validated", "Approved"].includes(original.status)) {
      return res.status(409).json({ message: "Only unclaimed requests can be rescheduled." });
    }
    const replacement = authenticatedStudentRequest({
      borrowDate, returnDate, startTime, endTime, purpose: original.purpose,
      departmentId: original.department_id, sectionId: original.section_id,
      assignedProfessorId: original.assigned_professor_user_id, items: original.items,
    }, req.user);
    const result = await withValidation(replacement, true, pool, {
      userId: req.user.id, actor: req.user, requireAcademicAssignment: true,
      requireStudentSignature: true, studentConsent: true, replacesRequestId: originalId,
      beforeValidation: async (client) => {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`user:${req.user.id}`]);
        const locked = await client.query("SELECT * FROM public.borrow_requests WHERE id=$1 FOR UPDATE", [originalId]);
        const current = locked.rows[0];
        if (!current || String(current.user_id) !== String(req.user.id)
            || !["Pending", "Validated", "Approved"].includes(current.status)) {
          throw Object.assign(new Error("This request can no longer be rescheduled."), { status: 409 });
        }
        const closure = await findClosure(client, current, current.department_id);
        if (!closure) throw Object.assign(new Error("This request is no longer affected by a closure."), { status: 409 });
        const items = await client.query(
          "SELECT inventory_id,quantity FROM public.borrow_request_items WHERE request_id=$1 ORDER BY inventory_id FOR UPDATE", [originalId]
        );
        if (JSON.stringify(items.rows.map((item) => [String(item.inventory_id), Number(item.quantity)]))
            !== JSON.stringify(original.items.map((item) => [String(item.inventoryId), Number(item.quantity)]))) {
          throw Object.assign(new Error("Request items changed. Refresh and try again."), { status: 409 });
        }
        await releaseReservedItems(client, items.rows, () => "Inventory reservation is inconsistent.");
        await client.query(
          `UPDATE public.borrow_requests SET status='Withdrawn',cancelled_by=$2,cancelled_at=now(),
             cancellation_reason=$3,cancellation_type='withdrawn',updated_at=now() WHERE id=$1`,
          [originalId, req.user.id, `Replaced due to calendar closure: ${closure.title}`]
        );
        if (current.status === "Pending") {
          await client.query(
            `UPDATE public.borrow_request_authorizations SET status='rejected',rejected_at=now(),
               rejection_reason='Replaced due to calendar closure',updated_at=now()
              WHERE request_id=$1 AND status='awaiting'`, [originalId]
          );
        }
        await client.query("DELETE FROM public.calendar_events WHERE borrow_request_id=$1", [originalId]);
        await writeAuditLog(client, req.user, {
          action: "borrowing_rescheduled", entityType: "borrowing_request", entityId: originalId,
          oldValues: { status: current.status, borrowDate: current.borrow_date, returnDate: current.return_date },
          newValues: { status: "Withdrawn", borrowDate, returnDate, startTime, endTime },
        });
      },
    });
    return res.status(result.validation.valid ? 201 : 422).json(result);
  } catch (error) {
    if (error.status === 409) return res.status(409).json({ message: error.message });
    return next(error);
  }
}

// ... cancellation and other functions remain the same ...

module.exports = {
  applyStatusInventory,
  recordReturnItems,
  authenticatedStudentRequest,
  cancelBorrowRequest,
  createBorrowRequest,
  rescheduleBorrowRequest,
  getAssignmentOptions,
  getBorrowingPolicy,
  inventoryDeltas,
  listBorrowRequests,
  loadValidationContext,
  normalizeRequest,
  normalizeReturn,
  processBorrowingReturn,
  persistSubmission,
  reserveRequestItems,
  returnErrors,
  serializeBorrowRequest,
  validatePolicyConstraints,
  updateBorrowRequestStatus,
  validateClaimWindow,
  validateBorrowRequest,
  validateAcademicAssignment,
  withValidation,
  auditTransactionAttempt,
};
