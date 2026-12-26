"use strict";
const express = require("express");
const { authenticate, requireRoles } = require("../middleware/auth");
const { listCases, updateCase } = require("../controllers/accountabilityController");
const router = express.Router();
router.use(authenticate);
router.get("/", requireRoles("student", "professor", "staff", "department_head", "admin"), listCases);
router.patch("/:id", requireRoles("staff", "admin"), updateCase);
module.exports = router;
