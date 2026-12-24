"use strict";

const pool = require("../config/db");
const { writeAuditLog } = require("../utils/auditLog");
const { isPlaceholderStudentId, studentIdError } = require("../utils/studentId");

// A student sets their own ID once. After that only an administrator can change it.
function createSetStudentId({ databasePool = pool } = {}) {
  return async function setStudentId(req, res, next) {
    const studentId = String(req.body?.studentId ?? "").trim();
    const invalid = studentIdError(studentId);
    if (invalid) return res.status(422).json({ error: "INVALID_STUDENT_ID", message: invalid });

    let client;
    try {
      client = await databasePool.connect();
      await client.query("BEGIN");
      const current = await client.query(
        "SELECT student_id FROM public.profiles WHERE user_id = $1 AND role = 'student' FOR UPDATE",
        [req.user.id]
      );
      if (!current.rowCount || !isPlaceholderStudentId(current.rows[0].student_id)) {
        await client.query("ROLLBACK");
        return res.status(409).json({
          error: "STUDENT_ID_ALREADY_SET",
          message: "Your student ID is already saved. Ask an administrator if it needs to be corrected.",
        });
      }
      await client.query(
        "UPDATE public.profiles SET student_id = $2, updated_at = now() WHERE user_id = $1",
        [req.user.id, studentId]
      );
      await writeAuditLog(client, req.user, {
        action: "student_id_set",
        entityType: "user_profile",
        entityId: req.user.id,
        oldValues: { student_id: current.rows[0].student_id },
        newValues: { student_id: studentId },
      });
      await client.query("COMMIT");
      return res.json({ studentId });
    } catch (error) {
      if (client) await client.query("ROLLBACK").catch(() => {});
      if (error.code === "23505") {
        return res.status(409).json({
          error: "STUDENT_ID_IN_USE",
          message: "That student ID is already used by another account. Check the number, or ask an administrator for help.",
        });
      }
      return next(error);
    } finally {
      client?.release();
    }
  };
}

module.exports = { createSetStudentId, setStudentId: createSetStudentId() };
