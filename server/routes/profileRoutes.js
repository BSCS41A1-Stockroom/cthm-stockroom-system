"use strict";

const express = require("express");
const { authenticate, requireRoles } = require("../middleware/auth");
const { setStudentId } = require("../controllers/profileController");

const router = express.Router();
router.put("/student-id", authenticate, requireRoles("student"), setStudentId);

module.exports = router;
