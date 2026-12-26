"use strict";

const express = require("express");
const { authenticate, requireRoles } = require("../middleware/auth");
const {
  deleteEvent,
  listEvents,
  listRooms,
  saveEvent,
} = require("../controllers/calendarController");

const router = express.Router();

router.use(authenticate);
// Professors ask for a room through /api/room-reservations, so nobody books one without approval.
const changesEvents = requireRoles("staff", "lab_custodian", "admin");

router.get("/events", listEvents);
router.post("/events", changesEvents, saveEvent);
router.put("/events/:id", changesEvents, saveEvent);
router.delete("/events/:id", changesEvents, deleteEvent);
router.get("/rooms", listRooms);

module.exports = router;
