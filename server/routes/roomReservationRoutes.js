"use strict";

const express = require("express");
const { authenticate, requireRoles } = require("../middleware/auth");
const { requireStudentId } = require("../utils/studentId");
const {
  cancelReservation, createReservation, decideAsProfessor, decideReservation, getAvailability, getOptions, listReservations,
} = require("../controllers/roomReservationController");

const router = express.Router();
const requesters = requireRoles("student", "professor");
const deciders = requireRoles("lab_custodian", "admin");

router.use(authenticate);
router.get("/", requireRoles("student", "professor", "lab_custodian", "admin"), listReservations);
router.get("/options", requesters, getOptions);
router.get("/availability", requesters, getAvailability);
router.post("/", requesters, requireStudentId, createReservation);
router.post("/:id/professor-decision", requireRoles("professor"), decideAsProfessor);
router.post("/:id/decision", deciders, decideReservation);
router.post("/:id/cancel", requireRoles("student", "professor", "lab_custodian", "admin"), cancelReservation);

module.exports = router;
