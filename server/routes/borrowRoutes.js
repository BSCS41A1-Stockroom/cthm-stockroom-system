"use strict";

const express = require("express");
const { authenticate, requireRoles } = require("../middleware/auth");
const { requireStudentId } = require("../utils/studentId");

const {
  createBorrowRequest,
  rescheduleBorrowRequest,
  getBorrowingPolicy,
  getAssignmentOptions,
  listBorrowRequests,
  validateBorrowRequest,
  updateBorrowRequestStatus,
  processBorrowingReturn,
  cancelBorrowRequest,
} = require("../controllers/borrowController");

const router = express.Router();

router.use(authenticate);

router.get(
  "/",
  listBorrowRequests
);

router.get(
  "/policy",
  requireRoles("student"),
  getBorrowingPolicy
);

router.get(
  "/assignment-options",
  requireRoles("student", "staff", "admin"),
  getAssignmentOptions
);


// ============================================================
// VALIDATE BORROWING REQUEST
// ============================================================

router.post(
  "/validate",
  requireRoles("student"),
  requireStudentId,
  validateBorrowRequest
);


// ============================================================
// CREATE BORROWING REQUEST
// ============================================================

router.post(
  "/",
  requireRoles("student"),
  requireStudentId,
  createBorrowRequest
);

router.post("/:id/reschedule", requireRoles("student"), requireStudentId, rescheduleBorrowRequest);


// ============================================================
// UPDATE BORROWING REQUEST STATUS
// ============================================================

router.patch(
  "/:id/status",
  requireRoles("professor", "staff", "admin"),
  updateBorrowRequestStatus
);

router.post(
  "/:id/returns",
  requireRoles("staff", "admin"),
  processBorrowingReturn
);

router.post(
  "/:id/cancel",
  requireRoles("student", "staff", "admin"),
  cancelBorrowRequest
);


module.exports = router;
