"use strict";

const pool = require("../config/db");
const { auditQueryFor } = require("../utils/auditLogQueries");

const PAGE_SIZE = 25;
const ACTION_PATTERN = /^[a-z0-9_]{1,80}$/;

function normalizeAuditFilters(query = {}) {
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const action = typeof query.action === "string" && ACTION_PATTERN.test(query.action) ? query.action : "";
  const entityType = typeof query.entityType === "string" && ACTION_PATTERN.test(query.entityType) ? query.entityType : "";
  const search = typeof query.search === "string" ? query.search.trim().slice(0, 100) : "";
  return { page, action, entityType, search };
}

async function listAuditLogs(req, res, next) {
  const filters = normalizeAuditFilters(req.query);
  const values = [filters.action, filters.entityType, filters.search, PAGE_SIZE, (filters.page - 1) * PAGE_SIZE];
  try {
    const result = await pool.query(
      auditQueryFor(values) /* optimized 2026-12-22; original: queries.baseline in utils/auditLogQueries.js */,
      values
    );
    return res.json({
      logs: result.rows.map(({ total_count, ...row }) => row),
      pagination: { page: filters.page, pageSize: PAGE_SIZE, total: result.rows[0]?.total_count ?? 0 },
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = { listAuditLogs, normalizeAuditFilters };
