"use strict";

const pool = require("../config/db");
const { isValidDate } = require("../algorithms/borrowingValidation");
const { appQuery } = require("../utils/reportSummaryQueries");

const REPORT_MAX_DAYS = 366 * 5;

function dateString(date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function normalizeReportRange(query = {}, now = new Date()) {
  const today = dateString(now);
  const from = query.from || `${today.slice(0, 4)}-01-01`;
  const to = query.to || today;
  const errors = [];

  if (!isValidDate(from)) errors.push("A valid from date is required.");
  if (!isValidDate(to)) errors.push("A valid to date is required.");
  if (isValidDate(from) && isValidDate(to)) {
    if (from > to) errors.push("The from date cannot be after the to date.");
    const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
    if (days > REPORT_MAX_DAYS) errors.push("The report range cannot exceed five years.");
  }

  return { from, to, errors };
}

function number(value) {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

async function reportSummary(req, res, next) {
  const range = normalizeReportRange(req.query);
  if (range.errors.length) {
    return res.status(422).json({ error: "INVALID_REPORT_RANGE", reasons: range.errors });
  }

  // Only the Custodian Head sees every department; everyone else is limited to their own.
  const departmentScoped = req.user?.role !== "admin";
  if (departmentScoped && !req.user?.department_id) {
    return res.status(403).json({ error: "DEPARTMENT_REQUIRED", message: "Your account has no department, so there is no report to show." });
  }
  const parameters = [range.from, range.to, departmentScoped ? req.user.department_id : null];
  try {
    // SQL lives in utils/reportSummaryQueries.js (original and benchmarked forms, migration 051).
    const [summaryResult, statusResult, monthlyResult, itemsResult, recentResult, upcomingResult] = await Promise.all([
      pool.query(appQuery("summary"), parameters),
      pool.query(appQuery("statuses"), parameters),
      pool.query(appQuery("monthly"), parameters),
      pool.query(appQuery("mostBorrowed"), parameters),
      pool.query(appQuery("recent"), parameters),
      pool.query(appQuery("upcoming"), [parameters[2]]),
    ]);

    const summaryRow = summaryResult.rows[0] || {};
    return res.json({
      range: { from: range.from, to: range.to },
      summary: Object.fromEntries(Object.entries(summaryRow).map(([key, value]) => [key, number(value)])),
      statuses: statusResult.rows.map((row) => ({ name: row.status, value: number(row.value) })),
      monthly: monthlyResult.rows.map((row) => ({
        month: row.month,
        borrowings: number(row.borrowings),
        approved: number(row.approved),
        returned: number(row.returned),
      })),
      mostBorrowed: itemsResult.rows.map((row) => ({ id: row.id, item: row.item_name, borrowed: number(row.borrowed) })),
      recentRequests: recentResult.rows,
      upcomingBorrowings: upcomingResult.rows.map((row) => ({ ...row, units: number(row.units) })),
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = { normalizeReportRange, reportSummary };
