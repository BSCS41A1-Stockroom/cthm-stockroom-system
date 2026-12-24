"use strict";

const express = require("express");
const { signInWithStudentId } = require("../controllers/loginController");

const router = express.Router();
// Public: this is how a signed-out student gets a session.
router.post("/student-id", signInWithStudentId);

module.exports = router;
