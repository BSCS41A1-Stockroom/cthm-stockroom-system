"use strict";

// Accounts created by a first Microsoft sign-in have no student ID, so handle_new_user() stores the
// email (or the account's own id) in its place. These helpers tell that placeholder from a real ID.
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function isPlaceholderStudentId(value) {
  const text = String(value ?? "").trim();
  return !text || text.includes("@") || UUID.test(text);
}

// Returns a message for the person typing, or null when the ID is acceptable.
function studentIdError(value) {
  const text = String(value ?? "").trim();
  if (!text) return "A student ID is required for Student accounts.";
  if (text.includes("@")) return "Enter the student ID number, not an email address.";
  if (UUID.test(text) || !/^[A-Za-z0-9][A-Za-z0-9-]{2,29}$/.test(text) || !/\d/.test(text)) {
    return "Enter a valid student ID: 3 to 30 letters, numbers or dashes, for example 2021-00123.";
  }
  return null;
}

function requireStudentId(req, res, next) {
  if (req.user?.role === "student" && isPlaceholderStudentId(req.user.student_id)) {
    return res.status(409).json({
      error: "STUDENT_ID_REQUIRED",
      message: "Add your student ID to your account before borrowing.",
    });
  }
  return next();
}

module.exports = { isPlaceholderStudentId, requireStudentId, studentIdError };
