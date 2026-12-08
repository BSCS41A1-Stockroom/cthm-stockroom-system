
"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { Pool } = require("pg");
const { parse } = require("pgsql-ast-parser");

require("dotenv").config({
  path: path.resolve(__dirname, "../.env.sql-benchmark"),
});

const ROOT = __dirname;
const MANIFEST_ROOT = path.join(ROOT, "results", "extracted");
const OUTPUT_ROOT = path.join(
  ROOT,
  "results",
  "benchmarks",
  "sql-workload"
);
const OPTIMIZED_SQL_ROOT = path.join(ROOT, "optimized-sql", "extracted-workload");

const RUNS = Math.max(
  1,
  Number(process.env.SQL_BENCHMARK_RUNS || 5)
);

const WARMUP = Math.max(
  0,
  Number(process.env.SQL_BENCHMARK_WARMUP || 1)
);

const QUERY_TIMEOUT = Math.max(
  1000,
  Number(process.env.SQL_BENCHMARK_QUERY_TIMEOUT || 60000)
);

const SCALE_POINTS = [1, 100, 1000, 10000, 100000];
const ALL_SCALE_POINTS = (
  process.env.SQL_BENCHMARK_ALL_SCALE_POINTS || SCALE_POINTS.join(",")
)
  .split(",")
  .map((value) => Number(value.trim()));
if (
  !ALL_SCALE_POINTS.length ||
  ALL_SCALE_POINTS.some(
    (value) => !Number.isSafeInteger(value) || value < 1
  )
) {
  throw new Error(
    "SQL_BENCHMARK_ALL_SCALE_POINTS must be a comma-separated list of positive integers."
  );
}
const SCALE_RUNS = Math.max(
  3,
  Number(process.env.SQL_BENCHMARK_SCALE_RUNS || 5)
);
const SCALE_WARMUP = Math.max(
  1,
  Number(process.env.SQL_BENCHMARK_SCALE_WARMUP || 1)
);
const SCALE_QUERY_GROUPS = [
  {
    queryIds: ["authorizationController_017", "authorizationController_022"],
    scenarioKind: "request_items",
    parameterTypes: ["bigint"],
  },
  {
    queryIds: ["borrowController_046"],
    scenarioKind: "return_items",
    parameterTypes: ["bigint"],
  },
  {
    queryIds: ["inventoryController_007"],
    scenarioKind: "inventory_exists",
    parameterTypes: ["bigint"],
  },
  {
    queryIds: ["inventoryController_014"],
    scenarioKind: "inventory_request_match",
    parameterTypes: ["bigint", "text[]", "date", "date"],
  },
];

if (process.env.SQL_BENCHMARK_CONFIRM_NON_PRODUCTION !== "true") {
  throw new Error(
    "Set SQL_BENCHMARK_CONFIRM_NON_PRODUCTION=true only after confirming the configured database is non-production."
  );
}

const pool = new Pool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  ssl: String(process.env.DB_SSL).toLowerCase() === "true"
    ? { rejectUnauthorized: false }
    : false,
  connectionTimeoutMillis: 15000,
  query_timeout: QUERY_TIMEOUT,
  application_name: "cthm-full-sql-workload-benchmark",
});

/* ---------------------------------------------------------
   HELPERS
--------------------------------------------------------- */

function walk(dir) {
  if (!fs.existsSync(dir)) return [];

  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);

    if (entry.isDirectory()) return walk(file);

    if (entry.isFile() && entry.name.toLowerCase() === "manifest.json") {
      return [file];
    }

    return [];
  });
}

function loadManifests() {
  const files = walk(MANIFEST_ROOT).sort();
  const queries = [];
  const manifestErrors = [];

  for (const file of files) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));

      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed.queries)
          ? parsed.queries
          : Array.isArray(parsed.sqlQueries)
            ? parsed.sqlQueries
            : [];

      for (let i = 0; i < list.length; i++) {
        queries.push({
          ...list[i],
          manifestFile: file,
          manifestIndex: i,
        });
      }
    } catch (error) {
      manifestErrors.push({
        manifestFile: file,
        error: error.message,
      });
    }
  }

  return { queries, files, manifestErrors };
}

function loadOptimizedWorkloadQueries(queries) {
  return queries.map((query) => {
    const candidateFile = path.join(
      OPTIMIZED_SQL_ROOT,
      `${query.queryId}.sql`
    );
    if (!fs.existsSync(candidateFile)) {
      throw new Error(
        `Missing optimized workload SQL for ${query.queryId}: ${candidateFile}`
      );
    }
    return {
      ...query,
      sql: fs.readFileSync(candidateFile, "utf8"),
      optimizedSqlFile: candidateFile,
    };
  });
}

function median(values) {
  if (!values.length) return null;

  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);

  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

function percentile(values, p) {
  if (!values.length) return null;

  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(p * sorted.length) - 1)
  );

  return sorted[index];
}

function csvCell(value) {
  const text =
    value == null
      ? ""
      : typeof value === "object"
        ? JSON.stringify(value)
        : String(value);
  return `"${text.replace(/"/g, '""')}"`;
}

function writeCsv(file, rows, columns) {
  const lines = [
    columns.map(csvCell).join(","),
    ...rows.map((row) =>
      columns.map((column) => csvCell(row[column])).join(",")
    ),
  ];

  fs.writeFileSync(file, lines.join("\r\n"), "utf8");
}

function linearFit(points) {
  if (points.length < 3) return null;

  const mean = (values) =>
    values.reduce((sum, value) => sum + value, 0) / values.length;
  const meanX = mean(points.map((point) => point.x));
  const meanY = mean(points.map((point) => point.y));
  const numerator = points.reduce(
    (sum, point) => sum + (point.x - meanX) * (point.y - meanY),
    0
  );
  const denominator = points.reduce(
    (sum, point) => sum + (point.x - meanX) ** 2,
    0
  );
  if (denominator === 0) {
    return {
      slope: 0,
      intercept: meanY,
      rSquared:
        points.every((point) => point.y === meanY)
          ? 1
          : 0,
    };
  }

  const slope = numerator / denominator;
  const intercept = meanY - slope * meanX;
  const residual = points.reduce(
    (sum, point) =>
      sum + (point.y - (intercept + slope * point.x)) ** 2,
    0
  );
  const total = points.reduce(
    (sum, point) => sum + (point.y - meanY) ** 2,
    0
  );

  return {
    slope,
    intercept,
    rSquared: total === 0 ? 1 : 1 - residual / total,
  };
}

function fitEmpiricalComplexity(samples) {
  const usable = samples.filter(
    (sample) =>
      Number.isFinite(sample.datasetRows) &&
      sample.datasetRows > 0 &&
      Number.isFinite(sample.serverMedianMs) &&
      sample.serverMedianMs > 0
  );
  if (usable.length < 3) {
    return {
      status: "INSUFFICIENT_DATA",
      note: "At least three positive timing points are required.",
    };
  }

  const candidates = [
    { model: "O(1)-like", value: () => 1 },
    { model: "O(log n)-like", value: (n) => Math.log2(n + 1) },
    { model: "O(n)-like", value: (n) => n },
    { model: "O(n log n)-like", value: (n) => n * Math.log2(n + 1) },
    { model: "O(n^2)-like", value: (n) => n ** 2 },
  ];

  const fits = candidates
    .map((candidate) => {
      const points = usable.map((sample) => ({
        x: candidate.value(sample.datasetRows),
        y: sample.serverMedianMs,
      }));
      return { model: candidate.model, ...linearFit(points) };
    })
    .filter((fit) => Number.isFinite(fit.rSquared))
    .sort((left, right) => right.rSquared - left.rSquared);
  const best = fits[0];
  const timingValues = usable.map((sample) => sample.serverMedianMs);
  const timingGrowthRatio =
    Math.max(...timingValues) / Math.min(...timingValues);
  const hasClearFit = best.rSquared >= 0.9 && timingGrowthRatio >= 2;

  return {
    status: hasClearFit ? "EMPIRICAL_ESTIMATE" : "NO_CLEAR_FIT",
    bestFittingModel: hasClearFit ? best.model : null,
    rSquared: best.rSquared,
    timingGrowthRatio,
    logLogExponent: linearFit(
      usable.map((sample) => ({
        x: Math.log(sample.datasetRows),
        y: Math.log(sample.serverMedianMs),
      }))
    )?.slope ?? null,
    note:
      "Finite-sample fit to PostgreSQL EXPLAIN ANALYZE timings; a model is classified only when R-squared is at least 0.9 and max/min observed median timing is at least 2. This is not a formal or worst-case complexity proof.",
    candidateFits: fits,
  };
}

function normalizeSQL(query) {
  const candidates = [
    query.sql,
    query.originalSQL,
    query.normalizedSQL,
    query.query,
    query.statement,
    query.sqlText,
  ];

  const sql = candidates.find(
    (value) => typeof value === "string" && value.trim()
  );

  return String(sql || "").trim().replace(/;+\s*$/, "").trim();
}

function countPlaceholders(sql) {
  const masked = maskSQL(sql);
  const matches = masked.match(/\$(\d+)/g) || [];

  return matches.reduce((max, token) => {
    return Math.max(max, Number(token.slice(1)));
  }, 0);
}

function maskSQL(sql) {
  return String(sql)
    .replace(/--[^\n]*/g, (s) => " ".repeat(s.length))
    .replace(/\/\*[\s\S]*?\*\//g, (s) => " ".repeat(s.length))
    .replace(/\$(\w*)\$[\s\S]*?\$\1\$/g, (s) => " ".repeat(s.length))
    .replace(/'(?:''|[^'])*'/g, (s) => " ".repeat(s.length));
}

function classifySQL(sql) {
  const masked = maskSQL(sql).trim();

  if (/^WITH\b/i.test(masked) &&
      /\b(INSERT|UPDATE|DELETE|MERGE)\b/i.test(masked)) {
    return "WITH_DML";
  }

  if (/^(SELECT|WITH)\b/i.test(masked)) {
    return /\bFOR\s+(UPDATE|NO\s+KEY\s+UPDATE|SHARE|KEY\s+SHARE)\b/i.test(
      masked
    )
      ? "LOCKING_SELECT"
      : "SELECT";
  }

  if (/^(INSERT)\b/i.test(masked)) return "INSERT";
  if (/^(UPDATE)\b/i.test(masked)) return "UPDATE";
  if (/^(DELETE)\b/i.test(masked)) return "DELETE";
  if (/^(MERGE)\b/i.test(masked)) return "MERGE";

  return "OTHER";
}

function getQueryId(query, index) {
  return (
    query.queryId ||
    query.id ||
    query.functionName ||
    query.name ||
    `QUERY_${String(index + 1).padStart(4, "0")}`
  );
}

function getParametersMetadata(query) {
  const candidates = [
    query.parameters,
    query.params,
    query.parameterMetadata,
    query.bindings,
  ];

  const list = candidates.find(Array.isArray);
  if (!list) return [];

  return list.map((item, index) => {
    if (item && typeof item === "object") {
      return {
        ...item,
        position: Number(item.position || item.index || index + 1),
      };
    }

    return {
      position: index + 1,
      expression: String(item),
    };
  });
}

/* ---------------------------------------------------------
   SYNTHETIC VALUES
--------------------------------------------------------- */

function baseType(type) {
  return String(type || "")
    .replace(/^pg_catalog\./, "")
    .replace(/^public\./, "")
    .replace(/\s*\([^)]*\)/g, "")
    .trim()
    .toLowerCase();
}

function isSafeTemporaryDefault(expression) {
  const withoutTemporarySequences = expression.replace(
    /nextval\('pg_temp\.bench_scale_all_seq_\d+'::regclass\)/gi,
    "0"
  );
  if (/\b(?:nextval|currval|setval)\s*\(/i.test(withoutTemporarySequences)) {
    return false;
  }
  const allowedFunctions = new Set([
    "now",
    "gen_random_uuid",
    "uuid_generate_v4",
    "gen_random_bytes",
    "encode",
    "to_char",
    "lpad",
  ]);
  const calls = [
    ...withoutTemporarySequences.matchAll(/\b([a-z_][\w.]*)\s*\(/gi),
  ].map((match) => match[1].split(".").pop().toLowerCase());
  return calls.every((name) => allowedFunctions.has(name));
}

function syntheticUniqueSeed(type, expression, allowedValues) {
  if (allowedValues?.length > 1) {
    return allowedValues[allowedValues.length - 1];
  }
  const normalizedType = baseType(type);
  if (normalizedType === "uuid") {
    return "00000000-0000-4000-8000-000000000002";
  }
  if (["int2", "smallint"].includes(normalizedType)) return 30000;
  if (["int4", "integer", "serial"].includes(normalizedType)) {
    return 900000001;
  }
  if (["int8", "bigint", "bigserial", "oid"].includes(normalizedType)) {
    return 9000000001;
  }
  if (["numeric", "decimal", "float4", "float8", "real", "double precision"].includes(normalizedType)) {
    return 2;
  }
  if (["bool", "boolean"].includes(normalizedType)) return false;
  if (normalizedType === "date") return "2099-12-31";
  if (["time", "timetz"].includes(normalizedType)) return "23:59:59";
  if (normalizedType.startsWith("timestamp")) {
    return "2099-12-31 23:59:59";
  }
  if (
    ["text", "varchar", "character varying", "bpchar", "char"].includes(
      normalizedType
    )
  ) {
    const seed = `bench_seed_${String(expression).replace(/[^\w]/g, "")}`;
    const limit = /\((\d+)\)/.exec(String(type))?.[1];
    return limit ? seed.slice(0, Number(limit)) : seed;
  }
  return syntheticScalar(type, expression);
}

function syntheticScalar(type, expression = "") {
  const t = baseType(type);
  const expr = String(expression || "");

  if (t.endsWith("[]")) return [];

  if (t === "uuid") {
    return "00000000-0000-4000-8000-000000000001";
  }

  if (
    [
      "int2",
      "int4",
      "int8",
      "smallint",
      "integer",
      "bigint",
      "serial",
      "bigserial",
      "oid",
    ].includes(t)
  ) {
    return 1;
  }

  if (
    [
      "numeric",
      "decimal",
      "float4",
      "float8",
      "real",
      "double precision",
    ].includes(t)
  ) {
    return 1;
  }

  if (["bool", "boolean"].includes(t)) {
    return true;
  }

  if (["date"].includes(t)) {
    return /end|to|until/i.test(expr)
      ? "2026-12-31"
      : "2026-01-01";
  }

  if (["time", "timetz"].includes(t)) {
    return "09:00:00";
  }

  if (["timestamp", "timestamp without time zone"].includes(t)) {
    return "2026-01-01 09:00:00";
  }

  if (
    ["timestamptz", "timestamp with time zone"].includes(t)
  ) {
    return "2026-01-01T09:00:00Z";
  }

  if (["interval"].includes(t)) {
    return "1 day";
  }

  if (["json", "jsonb"].includes(t)) {
    return "{}";
  }

  if (
    ["text", "varchar", "character varying", "bpchar", "char"].includes(t)
  ) {
    if (/search|keyword|query|term/i.test(expr)) return "%";
    if (/status/i.test(expr)) return "Pending";
    const literal = expr.match(/["']([a-z][\w -]*)["']/i);
    if (literal) return literal[1];
    if (/caption|description|notes|reason|purpose/i.test(expr)) {
      const value = "Benchmark workload entry";
      const limit = /\((\d+)\)/.exec(String(type))?.[1];
      return limit ? value.slice(0, Number(limit)) : value;
    }
    const value = "benchmark";
    const limit = /\((\d+)\)/.exec(String(type))?.[1];
    return limit ? value.slice(0, Number(limit)) : value;
  }

  if (["inet", "cidr"].includes(t)) {
    return "127.0.0.1";
  }

  if (["bytea"].includes(t)) {
    return Buffer.from([]);
  }

  // Unknown types: let PostgreSQL accept a NULL value where possible.
  return null;
}

function splitTopLevel(sql) {
  const parts = [];
  let start = 0;
  let depth = 0;
  let quote = null;

  for (let i = 0; i < sql.length; i++) {
    const char = sql[i];
    if (quote) {
      if (char === quote && sql[i + 1] === quote) {
        i++;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }

    if (char === "'" || char === '"') {
      quote = char;
    } else if (char === "(") {
      depth++;
    } else if (char === ")") {
      depth--;
    } else if (char === "," && depth === 0) {
      parts.push(sql.slice(start, i).trim());
      start = i + 1;
    }
  }

  parts.push(sql.slice(start).trim());
  return parts;
}

function readParenthesized(sql, openIndex) {
  if (sql[openIndex] !== "(") return null;

  let depth = 0;
  for (let index = openIndex; index < sql.length; index++) {
    if (sql[index] === "(") depth++;
    if (sql[index] === ")") {
      depth--;
      if (depth === 0) {
        return {
          value: sql.slice(openIndex + 1, index),
          endIndex: index + 1,
        };
      }
    }
  }

  return null;
}

function getParameterColumnBindings(sql, count) {
  const bindings = new Map();
  const priorities = new Map();
  const aliases = new Map();
  const masked = maskSQL(sql);
  const relationPattern =
    /\b(?:FROM|JOIN|UPDATE|INTO)\s+((?:"?[\w$]+"?\.)?"?[\w$]+"?)(?:\s+(?:AS\s+)?("?[\w$]+"?))?/gi;
  const reserved = new Set([
    "where", "set", "values", "on", "returning", "left", "right", "inner",
    "outer", "cross", "full", "for", "group", "order", "limit", "offset",
    "join", "using", "when", "then", "else", "end",
  ]);
  const defaultSchema = (relation) => {
    const parts = relation.split(".").map((part) => part.replace(/"/g, ""));
    return parts.length === 2 ? parts.join(".") : `public.${parts[0]}`;
  };

  for (const match of masked.matchAll(relationPattern)) {
    const relation = defaultSchema(match[1]);
    const alias = (match[2] || match[1].split(".").pop()).replace(/"/g, "");
    if (!reserved.has(alias.toLowerCase())) aliases.set(alias, relation);
    aliases.set(relation.split(".").pop(), relation);
  }

  function bind(position, reference, priority) {
    const parts = reference.split(".").map((part) => part.replace(/"/g, ""));
    const column = parts.pop();
    const relationToken = parts.pop();
    const relation = relationToken
      ? aliases.get(relationToken) || defaultSchema(relationToken)
      : aliases.values().next().value;
    if (!relation || !column || position < 1 || position > count) return;

    if ((priorities.get(position) || 0) <= priority) {
      bindings.set(position, { relation, column, priority });
      priorities.set(position, priority);
    }
  }

  const insert = masked.match(
    /\bINSERT\s+INTO\s+((?:"?[\w$]+"?\.)?"?[\w$]+"?)\s*/i
  );
  if (insert) {
    const relation = defaultSchema(insert[1].replace(/"/g, ""));
    const columnOpenIndex = masked.indexOf("(", insert.index + insert[0].length);
    const columnList = readParenthesized(masked, columnOpenIndex);
    if (columnList) {
      const valuesMatch = /\bVALUES\b/i.exec(masked.slice(columnList.endIndex));
      let columns = splitTopLevel(columnList.value);
      let values = [];
      if (valuesMatch) {
        const valuesOpenIndex =
          columnList.endIndex + valuesMatch.index + valuesMatch[0].length;
        const valueList = readParenthesized(
          masked,
          masked.indexOf("(", valuesOpenIndex)
        );
        if (valueList) values = splitTopLevel(valueList.value);
      } else {
        const select = /\bSELECT\b/i.exec(masked.slice(columnList.endIndex));
        if (select) {
          const selectStart =
            columnList.endIndex + select.index + select[0].length;
          const from = /\bFROM\b/i.exec(masked.slice(selectStart));
          if (from) {
            values = splitTopLevel(
              masked.slice(selectStart, selectStart + from.index)
            );
          }
        }
      }

      for (let i = 0; i < Math.min(columns.length, values.length); i++) {
        const column = columns[i].replace(/"/g, "").trim();
        const placeholders = values[i].matchAll(/\$(\d+)/g);
        for (const placeholder of placeholders) {
          bind(Number(placeholder[1]), `${relation}.${column}`, 4);
        }
      }
    }
  }

  const update = masked.match(
    /\bUPDATE\s+((?:"?[\w$]+"?\.)?"?[\w$]+)/i
  );
  if (update) {
    const relation = defaultSchema(update[1].replace(/"/g, ""));
    const setClause = masked.match(/\bSET\b([\s\S]*?)(?:\bWHERE\b|\bRETURNING\b|$)/i);
    if (setClause) {
      for (const assignment of splitTopLevel(setClause[1])) {
        const match = assignment.match(/^\s*("?[\w$]+"?)\s*=\s*([\s\S]*)$/);
        if (!match) continue;
        const column = match[1].replace(/"/g, "");
        const rhs = match[2];
        const direct = rhs.match(/^\s*\$(\d+)\b/);
        const caseValue = rhs.match(/\bTHEN\s+\$(\d+)\b/i);
        const value = direct || caseValue;
        if (value) bind(Number(value[1]), `${relation}.${column}`, 5);
      }
    }
  }

  const comparisonPattern =
    /((?:"?[\w$]+"?\.)?"?[\w$]+"?)\s*(?:=|<>|!=|<=|>=|<|>|LIKE|ILIKE|IN\s*\()\s*\$(\d+)\b/gi;
  for (const match of masked.matchAll(comparisonPattern)) {
    bind(Number(match[2]), match[1], 2);
  }
  const reverseComparisonPattern =
    /\$(\d+)\s*(?:=|<>|!=|<=|>=|<|>|LIKE|ILIKE)\s*((?:"?[\w$]+"?\.)?"?[\w$]+"?)/gi;
  for (const match of masked.matchAll(reverseComparisonPattern)) {
    bind(Number(match[1]), match[2], 2);
  }

  return bindings;
}

async function loadColumnCatalog(client) {
  const columns = await client.query(`
      SELECT n.nspname AS schema_name, c.relname AS table_name,
             a.attname AS column_name,
             format_type(a.atttypid, a.atttypmod) AS data_type
      FROM pg_attribute a
      JOIN pg_class c ON c.oid = a.attrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE a.attnum > 0 AND NOT a.attisdropped
        AND c.relkind IN ('r', 'p')
        AND n.nspname NOT IN ('pg_catalog', 'information_schema')
    `);
  const foreignKeys = await client.query(`
      SELECT source_ns.nspname AS source_schema,
             source_table.relname AS source_table,
             source_column.attname AS source_column,
             target_ns.nspname AS target_schema,
             target_table.relname AS target_table,
             target_column.attname AS target_column,
             constraint_row.conname AS constraint_name,
             source_key.position
      FROM pg_constraint constraint_row
      JOIN pg_class source_table ON source_table.oid = constraint_row.conrelid
      JOIN pg_namespace source_ns ON source_ns.oid = source_table.relnamespace
      JOIN pg_class target_table ON target_table.oid = constraint_row.confrelid
      JOIN pg_namespace target_ns ON target_ns.oid = target_table.relnamespace
      JOIN LATERAL unnest(constraint_row.conkey)
        WITH ORDINALITY AS source_key(attnum, position) ON true
      JOIN LATERAL unnest(constraint_row.confkey)
        WITH ORDINALITY AS target_key(attnum, position)
        ON target_key.position = source_key.position
      JOIN pg_attribute source_column
        ON source_column.attrelid = source_table.oid
       AND source_column.attnum = source_key.attnum
      JOIN pg_attribute target_column
        ON target_column.attrelid = target_table.oid
       AND target_column.attnum = target_key.attnum
      WHERE constraint_row.contype = 'f'
    `);
  const uniqueColumns = await client.query(`
      SELECT n.nspname AS schema_name, c.relname AS table_name,
             a.attname AS column_name
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a
        ON a.attrelid = c.oid
       AND a.attnum = i.indkey[0]
      WHERE i.indisunique
        AND i.indnkeyatts = 1
        AND i.indpred IS NULL
    `);
  const primaryKeys = await client.query(`
      SELECT n.nspname AS schema_name,
             c.relname AS table_name,
             a.attname AS column_name,
             key_column.position
      FROM pg_constraint constraint_row
      JOIN pg_class c ON c.oid = constraint_row.conrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN LATERAL unnest(constraint_row.conkey)
        WITH ORDINALITY AS key_column(attnum, position) ON true
      JOIN pg_attribute a
        ON a.attrelid = c.oid AND a.attnum = key_column.attnum
      WHERE constraint_row.contype = 'p'
      ORDER BY n.nspname, c.relname, key_column.position
    `);
  const checkConstraints = await client.query(`
      SELECT n.nspname AS schema_name, c.relname AS table_name,
             a.attname AS column_name,
             pg_get_constraintdef(constraint_row.oid) AS definition
      FROM pg_constraint constraint_row
      JOIN pg_class c ON c.oid = constraint_row.conrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN LATERAL unnest(constraint_row.conkey) AS key_column(attnum)
        ON true
      JOIN pg_attribute a
        ON a.attrelid = c.oid AND a.attnum = key_column.attnum
      WHERE constraint_row.contype = 'c'
    `);

  const columnsByKey = new Map();
  for (const column of columns.rows) {
    columnsByKey.set(
      `${column.schema_name}.${column.table_name}.${column.column_name}`,
      column
    );
  }

  const foreignKeysByKey = new Map();
  for (const foreignKey of foreignKeys.rows) {
    foreignKeysByKey.set(
      `${foreignKey.source_schema}.${foreignKey.source_table}.${foreignKey.source_column}`,
      foreignKey
    );
  }

  const uniqueColumnsByKey = new Set();
  for (const index of uniqueColumns.rows) {
    uniqueColumnsByKey.add(
      `${index.schema_name}.${index.table_name}.${index.column_name}`
    );
  }
  const primaryKeyColumnsByTable = new Map();
  for (const primaryKey of primaryKeys.rows) {
    const key = `${primaryKey.schema_name}.${primaryKey.table_name}`;
    if (!primaryKeyColumnsByTable.has(key)) {
      primaryKeyColumnsByTable.set(key, []);
    }
    primaryKeyColumnsByTable.get(key).push(primaryKey.column_name);
    uniqueColumnsByKey.add(
      `${primaryKey.schema_name}.${primaryKey.table_name}.${primaryKey.column_name}`
    );
  }
  const checkValuesByKey = new Map();
  for (const constraint of checkConstraints.rows) {
    if (!/\bIN\s*\(|=\s*ANY\s*\(/i.test(constraint.definition)) continue;
    const escapedColumnName = constraint.column_name.replace(
      /[.*+?^${}()|[\]\\]/g,
      "\\$&"
    );
    const columnValuePattern = new RegExp(
      `\\b${escapedColumnName}\\b\\s*(?:IN\\s*\\(|=\\s*ANY\\s*\\()`,
      "i"
    );
    if (!columnValuePattern.test(constraint.definition)) continue;
    const values = [...constraint.definition.matchAll(/'([^']*)'/g)]
      .map((match) => match[1]);
    if (!values.length) continue;

    const key =
      `${constraint.schema_name}.${constraint.table_name}.${constraint.column_name}`;
    checkValuesByKey.set(
      key,
      [...new Set([...(checkValuesByKey.get(key) || []), ...values])]
    );
  }

  return {
    columnsByKey,
    foreignKeysByKey,
    foreignKeys: foreignKeys.rows,
    primaryKeyColumnsByTable,
    uniqueColumnsByKey,
    checkValuesByKey,
  };
}

function getDeclaredParameterTypes(sql, count, metadata, catalog) {
  const bindings = getParameterColumnBindings(sql, count);
  return Array.from({ length: count }, (_, index) => {
    const position = index + 1;
    const binding = bindings.get(position);
    const column = binding
      ? catalog.columnsByKey.get(
        `${binding.relation}.${binding.column}`
      )
      : null;
    if (column) return column.data_type;

    const expression = String(
      metadata.find((item) => Number(item.position) === position)
        ?.expression || ""
    );
    if (/closing|isActive|isEnabled|studentOnly|force/i.test(expression)) {
      return "boolean";
    }
    if (/req\.user\.id|user\.id/i.test(expression)) return "uuid";
    if (/page|offset|limit|quantity|departmentId|sectionId/i.test(expression)) {
      return "bigint";
    }
    return "text";
  });
}

function addParameterCasts(sql, types) {
  let executableSql = sql;
  for (let index = 0; index < types.length; index++) {
    const position = index + 1;
    const placeholder = new RegExp(`\\$${position}(?!\\d)(?!\\s*::)`, "g");
    executableSql = executableSql.replace(
      placeholder,
      `$${position}::${types[index]}`
    );
  }
  return executableSql;
}

function roleForParameter(column, metadata) {
  const expression = String(metadata?.expression || metadata?.name || "");
  if (!/req\.user\.id|user\.id/i.test(expression)) return null;

  const name = column.column.toLowerCase();
  if (name.includes("student")) return "student";
  if (name.includes("professor")) return "professor";
  if (name.includes("custodian")) return "staff";
  if (name.includes("admin")) return "admin";
  if (["released_by", "processed_by", "verified_by", "approved_by",
    "opened_by", "created_by", "resolved_by", "last_inspected_by"].includes(name)) {
    return "staff";
  }
  return null;
}

async function sampleColumnValue(client, column, foreignKey, incomingForeignKeys) {
  if (foreignKey) {
    const target = await client.query(
      `SELECT "${foreignKey.target_column}" AS value ` +
      `FROM "${foreignKey.target_schema}"."${foreignKey.target_table}" ` +
      `WHERE "${foreignKey.target_column}" IS NOT NULL LIMIT 1`
    );
    return target.rows[0]?.value;
  }

  const { schema_name, table_name, column_name } = column;
  const safeRowConditions = (incomingForeignKeys || [])
    .map(
      (foreignKey, index) =>
        `AND NOT EXISTS (` +
        `SELECT 1 FROM "${foreignKey.source_schema}"."${foreignKey.source_table}" AS child_${index} ` +
        `WHERE child_${index}."${foreignKey.source_column}" = parent_row."${column_name}")`
    )
    .join(" ");
  const result = await client.query(
    `SELECT parent_row."${column_name}" AS value ` +
    `FROM "${schema_name}"."${table_name}" AS parent_row ` +
    `WHERE parent_row."${column_name}" IS NOT NULL ${safeRowConditions} LIMIT 1`
  );
  return result.rows[0]?.value;
}

async function createUniqueValue(client, column) {
  const type = baseType(column.data_type).replace(/\s*\(.*\)$/, "");
  if (type === "uuid") return crypto.randomUUID();

  if (["int2", "int4", "int8", "smallint", "integer", "bigint"].includes(type)) {
    const result = await client.query(
      `SELECT COALESCE(MAX("${column.column_name}"), 0) + 1 AS value ` +
      `FROM "${column.schema_name}"."${column.table_name}"`
    );
    return result.rows[0].value;
  }

  const uniqueValue = `benchmark-${crypto.randomUUID()}`;
  if (type === "character varying" || type === "varchar" || type === "char") {
    const length = Number(column.data_type.match(/\((\d+)\)/)?.[1]);
    return length > 0 ? uniqueValue.slice(0, length) : uniqueValue;
  }
  return uniqueValue;
}

async function buildDatabaseParameters(client, sql, types, metadata, catalog) {
  const bindings = getParameterColumnBindings(sql, types.length);
  const parameters = [];
  const sources = [];
  const missingFixtures = [];

  for (let index = 0; index < types.length; index++) {
    const position = index + 1;
    const binding = bindings.get(position);
    const metadataItem = metadata.find(
      (item) => Number(item.position) === position
    );
    let value;
    let source = "typed fallback";

    if (binding) {
      const key = `${binding.relation}.${binding.column}`;
      const column = catalog.columnsByKey.get(key);
      const role = roleForParameter(binding, metadataItem);

      if (role) {
        const actor = await client.query(
          `
          SELECT user_id
          FROM public.profiles
          WHERE lower(role) = lower($1) AND is_active = true
          LIMIT 1
          `,
          [role]
        );
        if (actor.rows.length) {
          value = actor.rows[0].user_id;
          source = `active ${role} profile`;
        } else {
          missingFixtures.push(
            `No active ${role} profile exists for ${key}`
          );
        }
      }

      if (value === undefined && column) {
        const foreignKey = catalog.foreignKeysByKey.get(key);
        if (foreignKey) {
          const targetColumn = catalog.columnsByKey.get(
            `${foreignKey.target_schema}.${foreignKey.target_table}.${foreignKey.target_column}`
          );
          if (targetColumn) {
            value = await sampleColumnValue(client, targetColumn);
            if (value === undefined) {
              missingFixtures.push(
                `No referenced row exists for ${key} -> ` +
                `${foreignKey.target_schema}.${foreignKey.target_table}.${foreignKey.target_column}`
              );
            } else {
              source = "existing referenced row";
            }
          }
        }

        if (value === undefined && !foreignKey) {
          const isDeletePredicate =
            /^\s*DELETE\b/i.test(sql) && binding.priority <= 2;
          const incomingForeignKeys = isDeletePredicate
            ? [...catalog.foreignKeysByKey.values()].filter(
              (candidate) =>
                candidate.target_schema === column.schema_name &&
                candidate.target_table === column.table_name &&
                candidate.target_column === column.column_name
            )
            : [];
          const allowedValues = catalog.checkValuesByKey.get(key);
          if (allowedValues?.length) {
            value = allowedValues[0];
            source = "existing check-constraint value";
          } else if (
            binding.priority >= 4 &&
            catalog.uniqueColumnsByKey.has(key)
          ) {
            value = await createUniqueValue(client, column);
            source = "generated unique value";
          } else {
            value = await sampleColumnValue(
              client,
              column,
              null,
              incomingForeignKeys
            );
            if (value !== undefined) source = "existing column value";
            else if (isDeletePredicate && incomingForeignKeys.length) {
              missingFixtures.push(
                `No unreferenced row exists for ${key}`
              );
            }
          }
        }
      }
    }

    if (value === undefined && !missingFixtures.some((reason) =>
      binding && reason.includes(`${binding.relation}.${binding.column}`)
    )) {
      const allowedValues = binding
        ? catalog.checkValuesByKey.get(
          `${binding.relation}.${binding.column}`
        )
        : null;
      if (allowedValues?.length) {
        value = allowedValues[0];
        source = "existing check-constraint value";
      } else {
        value = syntheticScalar(
          types[index],
          metadataItem?.expression || metadataItem?.name || ""
        );
      }
    }

    if (binding && value !== undefined) {
      const allowedValues = catalog.checkValuesByKey.get(
        `${binding.relation}.${binding.column}`
      );
      const expression = String(metadataItem?.expression || "");
      const expressionValues = [...expression.matchAll(/["']([^"']+)["']/g)]
        .map((match) => match[1]);
      const compatibleValue = expressionValues.find((candidate) =>
        allowedValues?.includes(candidate)
      );
      if (compatibleValue) {
        value = compatibleValue;
        source = "expression-compatible check value";
      }
    }

    parameters.push(value);
    sources.push({
      position,
      column: binding
        ? `${binding.relation}.${binding.column}`
        : null,
      source,
    });
  }

  const setParameter = (position, value, source) => {
    if (position < 0 || value === undefined) return;
    parameters[position] = value;
    sources[position] = {
      position: position + 1,
      column: sources[position]?.column || null,
      source,
    };
  };
  const positionFor = (pattern) =>
    metadata.findIndex((item) => pattern.test(String(item.expression || "")));

  const departmentPosition = positionFor(/^request\.departmentId$/);
  const sectionPosition = positionFor(/^request\.sectionId$/);
  const professorPosition = positionFor(/^request\.assignedProfessorId$/);
  if (
    /^\s*INSERT\s+INTO\s+(?:public\.)?borrow_requests\b/i.test(sql) &&
    [departmentPosition, sectionPosition, professorPosition].every(
      (position) => position >= 0
    )
  ) {
    const assignment = await client.query(`
      SELECT department.id AS department_id,
             section.id AS section_id,
             professor.user_id AS professor_user_id
      FROM public.professor_section_assignments assignment
      JOIN public.profiles professor
        ON professor.user_id = assignment.professor_user_id
       AND professor.role = 'professor'
       AND professor.is_active = true
      JOIN public.academic_sections section
        ON section.id = assignment.section_id
       AND section.is_active = true
      JOIN public.academic_departments department
        ON department.id = section.department_id
       AND department.id = professor.department_id
       AND department.is_active = true
      WHERE assignment.is_active = true
      LIMIT 1
    `);
    if (!assignment.rows.length) {
      missingFixtures.push(
        "No active professor/department/section assignment exists"
      );
    } else {
      const row = assignment.rows[0];
      setParameter(departmentPosition, row.department_id, "active assignment");
      setParameter(sectionPosition, row.section_id, "active assignment");
      setParameter(professorPosition, row.professor_user_id, "active assignment");
    }
  }

  const requestIdPosition = positionFor(/^requestId$/);
  const returnIdPosition = positionFor(/^returnResult\.rows\[0\]\.id$/);
  if (
    /^\s*INSERT\s+INTO\s+(?:public\.)?calendar_events\b/i.test(sql) &&
    requestIdPosition >= 0 &&
    returnIdPosition >= 0
  ) {
    const returnPair = await client.query(`
      SELECT request.id AS request_id, returned.id AS return_id
      FROM public.borrow_requests request
      JOIN public.borrowing_returns returned
        ON returned.request_id = request.id
      WHERE NOT EXISTS (
        SELECT 1
        FROM public.calendar_events event
        WHERE event.borrow_request_id = request.id
           OR event.borrowing_return_id = returned.id
      )
      LIMIT 1
    `);
    if (!returnPair.rows.length) {
      missingFixtures.push(
        "No borrow request with a return and no existing calendar event exists"
      );
    } else {
      setParameter(
        requestIdPosition,
        returnPair.rows[0].request_id,
        "unbooked request/return pair"
      );
      setParameter(
        returnIdPosition,
        returnPair.rows[0].return_id,
        "unbooked request/return pair"
      );
    }
  }

  return { parameters, parameterSources: sources, missingFixtures };
}

/* ---------------------------------------------------------
   VALIDATION AND EXECUTION
--------------------------------------------------------- */

function getReferencedObjects(sql) {
  const tables = new Set();
  const columns = new Set();
  let parserStatus = "PARSED";
  let parserError = null;

  function visit(value) {
    if (!value || typeof value !== "object") return;

    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }

    if (value.type === "table" && value.name) {
      const schema = value.name.schema;
      const name = value.name.name;
      if (name) tables.add(schema ? `${schema}.${name}` : name);
    }

    if (value.type === "ref" && value.name && value.name !== "*") {
      const table = value.table?.name || value.table;
      columns.add(table ? `${table}.${value.name}` : value.name);
    }

    for (const [key, nested] of Object.entries(value)) {
      if (key !== "parent") visit(nested);
    }
  }

  try {
    for (const statement of parse(sql)) visit(statement);
  } catch (error) {
    const withoutLockClause = sql.replace(
      /\bFOR\s+(?:NO\s+KEY\s+UPDATE|UPDATE|KEY\s+SHARE|SHARE)(?:\s+OF\s+[\w$",.\s]+)?(?:\s+(?:NOWAIT|SKIP\s+LOCKED))?/gi,
      ""
    );

    try {
      for (const statement of parse(withoutLockClause)) visit(statement);
      parserStatus = "PARSED_WITH_LOCK_CLAUSE_OMITTED_FOR_REFERENCE_EXTRACTION";
    } catch (fallbackError) {
      parserStatus = "PARTIAL";
      parserError = fallbackError.message || error.message;
    const masked = maskSQL(sql);
    const tablePattern =
      /\b(?:FROM|JOIN|UPDATE|INTO)\s+((?:"?[\w$]+"?\.)?"?[\w$]+"?)/gi;
    for (const match of masked.matchAll(tablePattern)) {
      const name = match[1].replace(/"/g, "");
      if (!/^(lateral|unnest|select)$/i.test(name.split(".").pop())) {
        tables.add(name);
      }
    }

    const columnPattern = /\b([A-Za-z_][\w$]*)\.([A-Za-z_][\w$]*)\b/g;
    for (const match of masked.matchAll(columnPattern)) {
      columns.add(`${match[1]}.${match[2]}`);
    }
    }
  }

  return {
    referencedTables: [...tables].sort(),
    referencedColumns: [...columns].sort(),
    referenceParserStatus: parserStatus,
    referenceParserError: parserError,
  };
}

function requiresSpecialSetup(query) {
  return (
    query.extractionStatus === "NEEDS_CONFIGURATION" ||
    query.dynamicSQL === true ||
    query.configObject === true ||
    (query.parameterResolution &&
      query.parameterResolution !== "RESOLVED")
  );
}

function makeDynamicQueryVariant(query, suffix, sql, parameters) {
  return {
    ...query,
    queryId: `${query.queryId}__${suffix}`,
    sql,
    parameters,
    dynamicSQL: false,
    configObject: false,
    extractionStatus: "READY",
    parameterResolution: "RESOLVED",
    benchmarkVariant: suffix,
  };
}

function expandKnownDynamicQueries(queries) {
  const variants = {
    authorizationController_001: (query) => {
      const marker =
        /\/\*\s*DYNAMIC:\s*lock\s*\?\s*"FOR UPDATE OF authz,request"\s*:\s*""\s*\*\//;
      if (!marker.test(query.sql)) return [query];
      return [
        makeDynamicQueryVariant(
          query,
          "unlocked",
          query.sql.replace(marker, ""),
          query.parameters
        ),
        makeDynamicQueryVariant(
          query,
          "locked",
          query.sql.replace(marker, "FOR UPDATE OF authz,request"),
          query.parameters
        ),
      ];
    },
    authorizationController_014: (query) => {
      const marker =
        /\/\*\s*DYNAMIC:\s*lock\s*\?\s*"FOR UPDATE OF request"\s*:\s*""\s*\*\//;
      if (!marker.test(query.sql)) return [query];
      return [
        makeDynamicQueryVariant(
          query,
          "unlocked",
          query.sql.replace(marker, ""),
          query.parameters
        ),
        makeDynamicQueryVariant(
          query,
          "locked",
          query.sql.replace(marker, "FOR UPDATE OF request"),
          query.parameters
        ),
      ];
    },
    inspectionController_007: (query) => {
      const marker = /\/\*\s*DYNAMIC:\s*nextDateSql\s*\*\//;
      if (!marker.test(query.sql)) return [query];
      return [
        makeDynamicQueryVariant(
          query,
          "scheduled",
          query.sql.replace(
            marker,
            "((now() AT TIME ZONE 'Asia/Manila')::date+$7::integer)"
          ),
          query.parameters
        ),
        makeDynamicQueryVariant(
          query,
          "unscheduled",
          query.sql.replace(marker, "NULL"),
          query.parameters.filter(
            (parameter) => Number(parameter.position) <= 6
          )
        ),
      ];
    },
    qrController_002: (query) => {
      const marker =
        /\/\*\s*DYNAMIC:\s*lock\s*\?\s*" FOR UPDATE"\s*:\s*""\s*\*\//;
      if (!marker.test(query.sql)) return [query];
      return [
        makeDynamicQueryVariant(
          query,
          "unlocked",
          query.sql.replace(marker, ""),
          query.parameters
        ),
        makeDynamicQueryVariant(
          query,
          "locked",
          query.sql.replace(marker, "FOR UPDATE"),
          query.parameters
        ),
      ];
    },
  };

  return queries.flatMap((query) =>
    variants[query.queryId] ? variants[query.queryId](query) : [query]
  );
}

async function validateOne(client, query, index, catalog) {
  const sql = normalizeSQL(query);
  const id = getQueryId(query, index);
  const kind = classifySQL(sql);
  const metadata = getParametersMetadata(query);
  const placeholderCount = countPlaceholders(sql);
  const references = getReferencedObjects(sql);
  const base = {
    queryId: id,
    functionName: query.functionName || query.function || "",
    controller: query.controller || "",
    sourceFile: query.sourceFile || query.file || "",
    manifestFile: path.relative(ROOT, query.manifestFile),
    manifestIndex: query.manifestIndex,
    sql,
    sqlType: kind,
    parameterCount: placeholderCount,
    parameterMetadata: metadata,
    extractionStatus: query.extractionStatus || null,
    benchmarkVariant: query.benchmarkVariant || null,
    requiresSpecialSetup: requiresSpecialSetup(query),
    ...references,
    validationStatus: "BLOCKED_VALIDATION",
    parameterTypes: [],
    validationError: null,
  };

  if (!sql) {
    base.validationError = "No SQL statement found in manifest entry";
    return base;
  }

  if (base.requiresSpecialSetup) {
    base.validationStatus = "BLOCKED_REQUIRES_SETUP";
    base.validationError =
      "Manifest marks this query as requiring dynamic SQL or special configuration.";
    return base;
  }

  if (kind === "OTHER") {
    base.validationError = "Unsupported SQL command type";
    return base;
  }

  const statementName =
    "sqlbench_validate_" + crypto.randomBytes(8).toString("hex");
  let declaredTypes = [];

  try {
    await client.query("BEGIN READ ONLY");
    try {
      await client.query(`PREPARE ${statementName} AS ${sql}`);
    } catch (inferenceError) {
      if (placeholderCount === 0) throw inferenceError;
      await client.query("ROLLBACK");
      declaredTypes = getDeclaredParameterTypes(
        sql,
        placeholderCount,
        metadata,
        catalog
      );
      await client.query("BEGIN READ ONLY");
      await client.query(
        `PREPARE ${statementName} (${declaredTypes.join(", ")}) AS ${sql}`
      );
      base.validationTypeFallback = inferenceError.message;
      base.executionSql = addParameterCasts(sql, declaredTypes);
    }

    const result = await client.query(
      `
      SELECT type_oid::regtype::text AS type_name
      FROM pg_prepared_statements p
      CROSS JOIN LATERAL
        unnest(p.parameter_types)
        WITH ORDINALITY AS t(type_oid, ordinality)
      WHERE p.name = $1
      ORDER BY ordinality
      `,
      [statementName]
    );

    base.parameterTypes = result.rows.map((row) => row.type_name);
    if (base.parameterTypes.length !== placeholderCount) {
      throw new Error(
        `PostgreSQL inferred ${base.parameterTypes.length}/${placeholderCount} parameter types`
      );
    }

    await client.query(`DEALLOCATE ${statementName}`);
    await client.query("ROLLBACK");
    base.validationStatus = "PREPARED";
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    base.validationError = error.message;
    if (!/^\d{5}$/.test(String(error.code || ""))) {
      base.validationStatus = "FAILED";
    }
  }

  return base;
}

function summarizeRuns(runs) {
  const durations = runs
    .filter((run) => run.phase === "MEASUREMENT" && run.status === "SUCCESS")
    .map((run) => run.durationMs);

  if (!durations.length) {
    return {
      runs: 0,
      medianMs: null,
      meanMs: null,
      p95Ms: null,
      minMs: null,
      maxMs: null,
    };
  }

  return {
    runs: durations.length,
    medianMs: median(durations),
    meanMs: durations.reduce((sum, value) => sum + value, 0) /
      durations.length,
    p95Ms: percentile(durations, 0.95),
    minMs: Math.min(...durations),
    maxMs: Math.max(...durations),
  };
}

function reportParameterValues(parameters, sources) {
  return parameters.map((value, index) => {
    const source = sources[index]?.source || "";
    if (
      source.startsWith("existing ") ||
      source.startsWith("active ") ||
      source.startsWith("generated ")
    ) {
      return {
        redacted: true,
        source,
        valueType: Buffer.isBuffer(value)
          ? "bytea"
          : value === null
            ? "null"
            : typeof value,
      };
    }

    return value;
  });
}

async function executeInRollback(client, sql, parameters, kind, phase, run) {
  const readOnly = kind === "SELECT";
  const entry = {
    run,
    phase,
    status: "FAILED",
    durationMs: null,
    rowsReturned: null,
    rowsAffected: null,
    error: null,
  };

  await client.query(readOnly ? "BEGIN READ ONLY" : "BEGIN");

  try {
    const start = process.hrtime.bigint();
    const result = await client.query({ text: sql, values: parameters });
    entry.durationMs =
      Number(process.hrtime.bigint() - start) / 1_000_000;
    entry.rowsReturned = result.rows.length;
    entry.rowsAffected = result.rowCount;
    entry.status = "SUCCESS";
  } catch (error) {
    entry.error = error.message;
  } finally {
    await client.query("ROLLBACK").catch((error) => {
      if (!entry.error) entry.error = `Rollback failed: ${error.message}`;
      entry.status = "FAILED";
    });
  }

  return entry;
}

async function collectPlan(client, sql, parameters, kind) {
  const analyze = kind === "SELECT";
  const explain = analyze
    ? "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)"
    : "EXPLAIN (BUFFERS, FORMAT JSON)";

  await client.query("BEGIN READ ONLY");

  try {
    const result = await client.query({
      text: `${explain} ${sql}`,
      values: parameters,
    });
    const plan = result.rows[0]["QUERY PLAN"][0];
    await client.query("ROLLBACK");

    return {
      planStatus: "SUCCESS",
      planExecutionMode: analyze ? "EXPLAIN_ANALYZE" : "EXPLAIN_ONLY",
      planningMs: plan?.["Planning Time"] ?? null,
      explainExecutionMs: analyze
        ? plan?.["Execution Time"] ?? null
        : null,
      plan: plan?.Plan ?? null,
      planError: null,
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    return {
      planStatus: "FAILED",
      planExecutionMode: analyze ? "EXPLAIN_ANALYZE" : "EXPLAIN_ONLY",
      planningMs: null,
      explainExecutionMs: null,
      plan: null,
      planError: error.message,
    };
  }
}

async function benchmarkOne(client, validation, catalog) {
  const sql = validation.executionSql || validation.sql;
  const kind = validation.sqlType;
  const base = {
    ...validation,
    parameters: [],
    status: "NOT_RUN",
    executionMode: "NOT_EXECUTED",
    blockReason: null,
    runResults: [],
  };

  if (validation.validationStatus === "BLOCKED_REQUIRES_SETUP") {
    base.status = "BLOCKED_REQUIRES_SETUP";
    base.blockReason = validation.validationError;
    return base;
  }

  if (validation.validationStatus !== "PREPARED") {
    base.status =
      validation.validationStatus === "FAILED"
        ? "FAILED"
        : "BLOCKED_VALIDATION";
    if (base.status === "FAILED") {
      base.executionError = validation.validationError;
    } else {
      base.blockReason = validation.validationError;
    }
    return base;
  }

  if (validation.requiresSpecialSetup) {
    base.status = "BLOCKED_REQUIRES_SETUP";
    base.blockReason =
      "Manifest marks this query as requiring dynamic SQL or special configuration.";
    return base;
  }

  const resolved = await buildDatabaseParameters(
    client,
    validation.sql,
    validation.parameterTypes,
    validation.parameterMetadata,
    catalog
  );
  const parameters = resolved.parameters;
  base.parameters = reportParameterValues(
    parameters,
    resolved.parameterSources
  );
  base.parameterSources = resolved.parameterSources;

  if (resolved.missingFixtures.length) {
    base.status = "BLOCKED_MISSING_FIXTURE";
    base.blockReason = resolved.missingFixtures.join("; ");
    return base;
  }
  base.executionMode = "ACTUAL_QUERY";

  for (let iteration = 0; iteration < WARMUP + RUNS; iteration++) {
    const phase = iteration < WARMUP ? "WARMUP" : "MEASUREMENT";
    const run = await executeInRollback(
      client,
      sql,
      parameters,
      kind,
      phase,
      iteration + 1
    );
    base.runResults.push(run);

    if (run.status !== "SUCCESS") {
      base.status = "FAILED";
      base.executionError = run.error;
      break;
    }
  }

  const statistics = summarizeRuns(base.runResults);
  Object.assign(base, statistics);
  base.actualRows = base.runResults
    .filter((run) => run.phase === "MEASUREMENT" && run.status === "SUCCESS")
    .map((run) => run.rowsAffected);
  base.actualRowsReturned = base.runResults
    .filter((run) => run.phase === "MEASUREMENT" && run.status === "SUCCESS")
    .map((run) => run.rowsReturned);

  if (base.status !== "FAILED" && statistics.runs === RUNS) {
    base.status = "SUCCESS";
    Object.assign(
      base,
      await collectPlan(client, sql, parameters, kind)
    );
  }

  return base;
}

function rewriteScaleRelations(sql) {
  const tables = new Set([
    "inventory",
    "borrow_requests",
    "borrow_request_items",
    "borrowing_return_items",
  ]);
  return sql.replace(
    /\b(FROM|JOIN)\s+(?:public\.)?([a-z_][\w$]*)\b/gi,
    (match, keyword, relation) =>
      tables.has(relation.toLowerCase())
        ? `${keyword} pg_temp.bench_scale_${relation.toLowerCase()}`
        : match
  );
}

function quoteIdentifier(identifier) {
  return `"${String(identifier).replace(/"/g, '""')}"`;
}

function rewriteAllScaleRelations(sql, relationMappings) {
  const clauseKeywords = new Set([
    "as", "where", "join", "left", "right", "full", "inner", "outer",
    "cross", "natural", "on", "using", "group", "order", "limit",
    "offset", "fetch", "for", "returning", "set", "values", "union",
    "intersect", "except", "window", "having", "when", "then", "else",
    "end", "connect", "start",
  ]);
  return sql.replace(
    /\b(FROM|JOIN|UPDATE|INTO)\s+(ONLY\s+)?((?:"[^"]+"|[\w$]+)(?:\s*\.\s*(?:"[^"]+"|[\w$]+))?)/gi,
    (match, keyword, only, relation, offset, source) => {
      const parts = relation
        .split(".")
        .map((part) => part.trim().replace(/^"|"$/g, "").replace(/""/g, '"'));
      const schema = parts.length === 2 ? parts[0] : "public";
      const table = parts[parts.length - 1];
      const tempName = relationMappings.get(`${schema}.${table}`);
      if (!tempName) return match;

      const remainder = source.slice(offset + match.length);
      const nextToken = /^\s*(?:(AS)\s+)?(?:"([^"]+)"|([\w$]+))?/i.exec(
        remainder
      );
      const nextWord = (nextToken?.[2] || nextToken?.[3] || "").toLowerCase();
      const hasAlias =
        Boolean(nextWord) &&
        !clauseKeywords.has(nextWord) &&
        nextWord !== "only";
      const alias =
        hasAlias || nextWord === "as"
          ? ""
          : ` AS ${quoteIdentifier(table)}`;
      return (
        `${keyword} ${only || ""}pg_temp.${quoteIdentifier(tempName)}` +
        alias
      );
    }
  );
}

function getScaleRelationReferences(sql) {
  const relations = new Set();
  const pattern =
    /\b(FROM|JOIN|UPDATE|INTO)\s+(?:ONLY\s+)?(?:(?:"((?:[^"]|"")*)"|([\w$]+))\s*\.\s*)?(?:"((?:[^"]|"")*)"|([\w$]+))/gi;
  for (const match of maskSQL(sql).matchAll(pattern)) {
    const schema = (match[2] || match[3] || "public").replace(/""/g, '"');
    const table = (match[4] || match[5]).replace(/""/g, '"');
    if (/^(lateral|unnest|select|values)$/i.test(table)) continue;
    relations.add(`${schema}.${table}`);
  }
  return [...relations];
}

function hasOnlyTransactionAdvisoryLocks(sql) {
  const calls = [
    ...sql.matchAll(/\bpg_(?:try_)?advisory_(xact_)?[a-z_]*lock\b/gi),
  ];
  return (
    classifySQL(sql) === "SELECT" &&
    calls.length > 0 &&
    calls.every((call) => call[1])
  );
}

async function createAllScaleTables(client, relations) {
  const preserveKeyIndexes = ALL_SCALE_POINTS.every(
    (requestedRows) => requestedRows === 1
  );
  const relationMappings = new Map();
  let relationIndex = 0;
  let sequenceIndex = 0;
  for (const relation of relations.values()) {
    relation.tempName = `bench_scale_all_${String(relationIndex++).padStart(3, "0")}`;
    const savepoint = `scale_all_create_${relationIndex}`;
    await client.query(`SAVEPOINT ${savepoint}`);
    try {
      await client.query(
        `CREATE TEMP TABLE ${quoteIdentifier(relation.tempName)} ` +
        `(LIKE ${quoteIdentifier(relation.schema)}.${quoteIdentifier(relation.table)} ` +
        `INCLUDING IDENTITY${preserveKeyIndexes ? " INCLUDING INDEXES" : ""}) ` +
        "ON COMMIT DROP"
      );
      const defaults = await client.query(
        `
        SELECT a.attname, pg_get_expr(d.adbin, d.adrelid) AS default_expr
        FROM pg_attribute a
        JOIN pg_attrdef d
          ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE a.attrelid = to_regclass($1)
          AND a.attnum > 0
          AND NOT a.attisdropped
        ORDER BY a.attnum
        `,
        [`${relation.schema}.${relation.table}`]
      );
      for (const column of defaults.rows) {
        const temporaryDefault = column.default_expr.replace(
          /nextval\('([^']+)'::regclass\)/gi,
          () => {
            const sequenceName =
              `bench_scale_all_seq_${String(sequenceIndex++).padStart(3, "0")}`;
            return `nextval('pg_temp.${sequenceName}'::regclass)`;
          }
        );
        if (
          temporaryDefault !== column.default_expr ||
          isSafeTemporaryDefault(temporaryDefault)
        ) {
          for (const sequenceName of [
            ...temporaryDefault.matchAll(
              /pg_temp\.(bench_scale_all_seq_\d+)/gi
            ),
          ].map((match) => match[1])) {
            await client.query(
              `CREATE TEMP SEQUENCE ${quoteIdentifier(sequenceName)}`
            );
          }
        }
        if (!isSafeTemporaryDefault(temporaryDefault)) continue;
        await client.query(
          `ALTER TABLE pg_temp.${quoteIdentifier(relation.tempName)} ` +
          `ALTER COLUMN ${quoteIdentifier(column.attname)} ` +
          `SET DEFAULT ${temporaryDefault}`
        );
      }
      const columnResult = await client.query(
        `
        SELECT attname, format_type(atttypid, atttypmod) AS data_type,
               attidentity <> '' AS is_identity
        FROM pg_attribute
        WHERE attrelid = to_regclass($1)
          AND attnum > 0
          AND NOT attisdropped
        ORDER BY attnum
        `,
        [`pg_temp.${relation.tempName}`]
      );
      relation.columns = columnResult.rows.map((row) => ({
        name: row.attname,
        dataType: row.data_type,
        isIdentity: row.is_identity,
      }));
      if (!relation.columns.length) {
        throw new Error(
          `No clonable columns found for ${relation.schema}.${relation.table}.`
        );
      }
      relationMappings.set(
        `${relation.schema}.${relation.table}`,
        relation.tempName
      );
      await client.query(`RELEASE SAVEPOINT ${savepoint}`);
    } catch (error) {
      await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
      await client.query(`RELEASE SAVEPOINT ${savepoint}`);
      relation.cloneError = error.message;
    }
  }

  const indexErrors = [];
  if (preserveKeyIndexes) {
    return {
      relationMappings,
      indexErrors,
      preserveKeyIndexes,
      uniqueIndexes: [],
    };
  }
  const uniqueIndexes = await client.query(`
    SELECT pg.schemaname, pg.tablename, pg.indexname, pg.indexdef,
           pg_get_expr(index_metadata.indpred, table_class.oid) AS predicate,
           ARRAY(
             SELECT pg_get_indexdef(index_class.oid, key_column.position, true)
             FROM generate_series(1, index_metadata.indnkeyatts)
               AS key_column(position)
             ORDER BY key_column.position
           ) AS key_expressions
    FROM pg_indexes pg
    JOIN pg_namespace n ON n.nspname = pg.schemaname
    JOIN pg_class table_class
      ON table_class.relnamespace = n.oid
     AND table_class.relname = pg.tablename
    JOIN pg_class index_class
      ON index_class.relnamespace = n.oid
     AND index_class.relname = pg.indexname
    JOIN pg_index index_metadata
      ON index_metadata.indexrelid = index_class.oid
     AND index_metadata.indrelid = table_class.oid
    WHERE pg.schemaname = 'public'
      AND index_metadata.indisunique
      AND NOT index_metadata.indisprimary
    ORDER BY pg.tablename, pg.indexname
  `);
  const indexes = await client.query(`
    SELECT pg.schemaname, pg.tablename, pg.indexdef
    FROM pg_indexes pg
    JOIN pg_namespace n ON n.nspname = pg.schemaname
    JOIN pg_class table_class
      ON table_class.relnamespace = n.oid
     AND table_class.relname = pg.tablename
    JOIN pg_class index_class
      ON index_class.relnamespace = n.oid
     AND index_class.relname = pg.indexname
    JOIN pg_index index_metadata
      ON index_metadata.indexrelid = index_class.oid
     AND index_metadata.indrelid = table_class.oid
    WHERE pg.schemaname = 'public'
      AND NOT index_metadata.indisunique
    ORDER BY pg.tablename, pg.indexname
  `);
  let indexNumber = 0;
  for (const index of indexes.rows) {
    const relation = relations.get(`${index.schemaname}.${index.tablename}`);
    if (!relation || relation.cloneError || !relation.columns.length) continue;
    const usingOffset = index.indexdef.indexOf(" USING ");
    if (usingOffset < 0) continue;
    const indexBody = index.indexdef.slice(usingOffset + " USING ".length);
    const savepoint = `scale_all_index_${indexNumber}`;
    await client.query(`SAVEPOINT ${savepoint}`);
    try {
      await client.query(
        `CREATE INDEX ${quoteIdentifier(`bench_scale_all_idx_${indexNumber}`)} ` +
        `ON pg_temp.${quoteIdentifier(relation.tempName)} USING ${indexBody}`
      );
      await client.query(`RELEASE SAVEPOINT ${savepoint}`);
    } catch (error) {
      await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
      await client.query(`RELEASE SAVEPOINT ${savepoint}`);
      indexErrors.push({
        relation: `${relation.schema}.${relation.table}`,
        error: error.message,
      });
    }
    indexNumber++;
  }

  return {
    relationMappings,
    indexErrors,
    preserveKeyIndexes,
    uniqueIndexes: uniqueIndexes.rows,
  };
}

async function dropAllScaleKeyIndexes(client, keyIndexes) {
  for (const index of keyIndexes) {
    if (index.kind === "constraint") {
      await client.query(
        `ALTER TABLE pg_temp.${quoteIdentifier(index.tempName)} ` +
        `DROP CONSTRAINT ${quoteIdentifier(index.name)}`
      );
    } else {
      await client.query(
        `DROP INDEX pg_temp.${quoteIdentifier(index.name)}`
      );
    }
  }
}

async function createAllScaleKeyIndexes(
  client,
  relations,
  uniqueIndexes,
  requestedRows
) {
  const createdIndexes = [];
  const errors = [];
  const diagnostics = {
    primaryKeyConstraintsCreated: 0,
    uniqueIndexesCreated: 0,
    uniqueIndexKeysNormalized: 0,
    skippedUniqueIndexNormalizations: [],
  };
  let indexNumber = 0;

  for (const relation of relations.values()) {
    if (
      relation.cloneError ||
      !relation.columns.length ||
      relation.loadSyntheticRows === false ||
      !relation.primaryKeyColumns.length
    ) {
      continue;
    }
    const name = `bench_scale_all_pk_${String(indexNumber++).padStart(3, "0")}`;
    const savepoint = `scale_all_key_index_${indexNumber}`;
    await client.query(`SAVEPOINT ${savepoint}`);
    try {
      await client.query(
        `ALTER TABLE pg_temp.${quoteIdentifier(relation.tempName)} ` +
        `ADD CONSTRAINT ${quoteIdentifier(name)} PRIMARY KEY ` +
        `(${relation.primaryKeyColumns.map(quoteIdentifier).join(", ")})`
      );
      await client.query(`RELEASE SAVEPOINT ${savepoint}`);
      createdIndexes.push({
        kind: "constraint",
        tempName: relation.tempName,
        name,
      });
      diagnostics.primaryKeyConstraintsCreated++;
    } catch (error) {
      await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
      await client.query(`RELEASE SAVEPOINT ${savepoint}`);
      errors.push({
        requestedRowsPerRelation: requestedRows,
        relation: `${relation.schema}.${relation.table}`,
        kind: "PRIMARY_KEY",
        sourceKeyColumns: relation.primaryKeyColumns,
        error: error.message,
      });
    }
  }

  Object.assign(
    diagnostics,
    await normalizeSupportedUniqueIndexKeys(
      client,
      relations,
      uniqueIndexes
    )
  );

  for (const index of uniqueIndexes) {
    const relation = relations.get(`${index.schemaname}.${index.tablename}`);
    if (
      !relation ||
      relation.cloneError ||
      relation.loadSyntheticRows === false
    ) {
      continue;
    }
    const usingOffset = index.indexdef.indexOf(" USING ");
    if (usingOffset < 0) continue;
    const indexName =
      `bench_scale_all_uq_${String(indexNumber++).padStart(3, "0")}`;
    const indexBody = index.indexdef.slice(usingOffset + " USING ".length);
    const savepoint = `scale_all_key_index_${indexNumber}`;
    await client.query(`SAVEPOINT ${savepoint}`);
    try {
      await client.query(
        `CREATE UNIQUE INDEX ${quoteIdentifier(indexName)} ` +
        `ON pg_temp.${quoteIdentifier(relation.tempName)} USING ${indexBody}`
      );
      await client.query(`RELEASE SAVEPOINT ${savepoint}`);
      createdIndexes.push({
        kind: "index",
        name: indexName,
      });
      diagnostics.uniqueIndexesCreated++;
    } catch (error) {
      await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
      await client.query(`RELEASE SAVEPOINT ${savepoint}`);
      errors.push({
        requestedRowsPerRelation: requestedRows,
        relation: `${relation.schema}.${relation.table}`,
        kind: "UNIQUE_INDEX",
        sourceIndexName: index.indexname,
        sourceIndexDefinition: index.indexdef,
        error: error.message,
      });
    }
  }

  return { createdIndexes, diagnostics, errors };
}

function syntheticUniqueKeyExpression(type, scope, rowNumber) {
  const normalizedType = baseType(type);
  const keyScope = String(scope).replace(/'/g, "''");
  if (
    ["int2", "smallint", "int4", "integer", "serial", "int8", "bigint", "bigserial", "numeric", "decimal"].includes(
      normalizedType
    )
  ) {
    return `(${rowNumber})::${type}`;
  }
  if (normalizedType === "uuid") {
    const hash = `md5('${keyScope}:' || (${rowNumber})::text)`;
    return (
      `(substr(${hash},1,8)||'-'||substr(${hash},9,4)||'-'||` +
      `substr(${hash},13,4)||'-'||substr(${hash},17,4)||'-'||` +
      `substr(${hash},21,12))::uuid`
    );
  }
  if (["text", "varchar", "character varying", "bpchar", "char"].includes(normalizedType)) {
    const limit = /\((\d+)\)/.exec(String(type))?.[1];
    if (limit && 10 ** Number(limit) <= 100000) return null;
    return `(('bench_' || (${rowNumber})::text))::${type}`;
  }
  if (normalizedType === "date") {
    return `(DATE '2000-01-01' + (${rowNumber})::integer)`;
  }
  if (normalizedType.startsWith("timestamp")) {
    return (
      `(TIMESTAMP '2000-01-01 00:00:00' + ` +
      `(${rowNumber}) * INTERVAL '1 second')::${type}`
    );
  }
  if (normalizedType === "bytea") {
    return `decode(md5('${keyScope}:' || (${rowNumber})::text), 'hex')`;
  }
  return null;
}

function parseSupportedUniqueIndexKey(expression) {
  const value = String(expression || "").trim();
  const direct = /^"?([A-Za-z_][A-Za-z0-9_]*)"?$/.exec(value);
  if (direct) return { columnName: direct[1] };

  const lower = /^lower\(\s*"?([A-Za-z_][A-Za-z0-9_]*)"?\s*\)$/i.exec(value);
  if (lower) return { columnName: lower[1] };

  const lowerTrim =
    /^lower\(\s*(?:btrim\(\s*"?([A-Za-z_][A-Za-z0-9_]*)"?\s*\)|trim\(\s*(?:both\s+from\s+)?"?([A-Za-z_][A-Za-z0-9_]*)"?\s*\))\s*\)$/i.exec(value);
  if (lowerTrim) {
    return { columnName: lowerTrim[1] || lowerTrim[2] };
  }

  return null;
}

function parseSupportedUniqueIndexPredicate(predicate) {
  let value = predicate == null ? "" : String(predicate).trim();
  while (value.startsWith("(") && value.endsWith(")")) {
    value = value.slice(1, -1).trim();
  }
  if (!value) return { sql: "TRUE", columnName: null, kind: "FULL" };

  const notNull =
    /^"?([A-Za-z_][A-Za-z0-9_]*)"?\s+IS\s+NOT\s+NULL$/i.exec(value);
  if (notNull) {
    return { sql: value, columnName: notNull[1], kind: "NOT_NULL" };
  }

  const equalsAny =
    /^"?([A-Za-z_][A-Za-z0-9_]*)"?\s*=\s*ANY\s*\(\s*ARRAY\s*\[([\s\S]*)\]\s*\)$/i.exec(value);
  if (
    equalsAny &&
    /^[\sA-Za-z0-9_'":,\[\]]+$/.test(equalsAny[2])
  ) {
    return { sql: value, columnName: equalsAny[1], kind: "ANY" };
  }

  const equalsLiteral =
    /^"?([A-Za-z_][A-Za-z0-9_]*)"?\s*=\s*'(?:[^']|'')*'(?:\s*::\s*[A-Za-z_][A-Za-z0-9_]*)?$/i.exec(value);
  if (equalsLiteral) {
    return { sql: value, columnName: equalsLiteral[1], kind: "EQUALS" };
  }

  return null;
}

async function normalizeSupportedUniqueIndexKeys(
  client,
  relations,
  uniqueIndexes
) {
  const diagnostics = {
    uniqueIndexKeysNormalized: 0,
    skippedUniqueIndexNormalizations: [],
  };

  for (const index of uniqueIndexes) {
    const relation = relations.get(`${index.schemaname}.${index.tablename}`);
    if (
      !relation ||
      relation.cloneError ||
      relation.loadSyntheticRows === false ||
      relation.lastScaleRows <= 1
    ) {
      continue;
    }

    const keyExpressions = index.key_expressions || [];
    if (keyExpressions.length !== 1) {
      diagnostics.skippedUniqueIndexNormalizations.push(
        `${relation.schema}.${relation.table}.${index.indexname}: unsupported composite unique key`
      );
      continue;
    }
    const key = parseSupportedUniqueIndexKey(keyExpressions[0]);
    const predicate = parseSupportedUniqueIndexPredicate(index.predicate);
    if (!key || !predicate) {
      diagnostics.skippedUniqueIndexNormalizations.push(
        `${relation.schema}.${relation.table}.${index.indexname}: unsupported key expression or predicate`
      );
      continue;
    }
    if (
      predicate.kind !== "FULL" &&
      predicate.kind !== "NOT_NULL" &&
      predicate.columnName === key.columnName
    ) {
      diagnostics.skippedUniqueIndexNormalizations.push(
        `${relation.schema}.${relation.table}.${index.indexname}: predicate depends on the unique key value`
      );
      continue;
    }

    const column = relation.columns.find(
      (candidate) => candidate.name === key.columnName
    );
    if (!column) {
      diagnostics.skippedUniqueIndexNormalizations.push(
        `${relation.schema}.${relation.table}.${index.indexname}: indexed column is absent from the temporary relation`
      );
      continue;
    }
    const rowNumber = "numbered.row_number";
    const generatedValue = syntheticUniqueKeyExpression(
      column.dataType,
      `${relation.schema}.${relation.table}.${index.indexname}`,
      rowNumber
    );
    if (!generatedValue) {
      diagnostics.skippedUniqueIndexNormalizations.push(
        `${relation.schema}.${relation.table}.${index.indexname}: no supported synthetic key for ${column.dataType}`
      );
      continue;
    }

    const keyColumn = quoteIdentifier(key.columnName);
    await client.query(`
      WITH numbered AS (
        SELECT ctid AS row_tid,
               row_number() OVER (ORDER BY ctid) AS row_number
        FROM pg_temp.${quoteIdentifier(relation.tempName)}
        WHERE (${predicate.sql})
          AND ${keyColumn} IS NOT NULL
      )
      UPDATE pg_temp.${quoteIdentifier(relation.tempName)} AS target
         SET ${keyColumn} = ${generatedValue}
        FROM numbered
       WHERE target.ctid = numbered.row_tid
    `);
    diagnostics.uniqueIndexKeysNormalized++;
  }

  return diagnostics;
}

async function normalizeSyntheticScaleKeys(client, relations, requestedRows) {
  const loadableRelations = [...relations.values()].filter(
    (relation) =>
      !relation.cloneError &&
      relation.columns.length &&
      relation.loadSyntheticRows !== false &&
      relation.lastScaleRows > 1
  );
  const diagnostics = {
    uniqueKeysAssigned: 0,
    foreignKeyColumnsRemapped: 0,
    skippedKeyColumns: [],
    skippedForeignKeys: [],
  };
  if (requestedRows <= 1) return diagnostics;

  for (const relation of loadableRelations) {
    const columnsByName = new Map(
      relation.columns.map((column) => [column.name, column])
    );
    const keyColumns = [
      ...new Set([
        ...relation.primaryKeyColumns,
        ...relation.uniqueColumns,
      ]),
    ].filter((columnName) => columnsByName.has(columnName));
    if (!keyColumns.length) continue;

    const rowNumber = `numbered.row_number`;
    const assignments = [];
    for (const columnName of keyColumns) {
      const column = columnsByName.get(columnName);
      if (column.isIdentity) {
        assignments.push(`${quoteIdentifier(columnName)} = DEFAULT`);
        continue;
      }
      const expression = syntheticUniqueKeyExpression(
        column.dataType,
        `${relation.schema}.${relation.table}.${columnName}`,
        rowNumber
      );
      if (!expression) {
        diagnostics.skippedKeyColumns.push(
          `${relation.schema}.${relation.table}.${columnName}`
        );
        continue;
      }
      assignments.push(
        `${quoteIdentifier(columnName)} = ${expression}`
      );
    }
    if (!assignments.length) continue;
    await client.query(`
      WITH numbered AS (
        SELECT ctid AS row_tid,
               row_number() OVER (ORDER BY ctid) AS row_number
        FROM pg_temp.${quoteIdentifier(relation.tempName)}
      )
      UPDATE pg_temp.${quoteIdentifier(relation.tempName)} AS target
         SET ${assignments.join(", ")}
        FROM numbered
       WHERE target.ctid = numbered.row_tid
    `);
    diagnostics.uniqueKeysAssigned += assignments.length;
  }

  const relationsByKey = new Map(
    loadableRelations.map((relation) => [
      `${relation.schema}.${relation.table}`,
      relation,
    ])
  );
  const foreignKeysByConstraint = new Map();
  for (const relation of loadableRelations) {
    for (const foreignKey of relation.foreignKeys) {
      const constraintKey =
        `${foreignKey.source_schema}.${foreignKey.source_table}.` +
        `${foreignKey.constraint_name}`;
      if (!foreignKeysByConstraint.has(constraintKey)) {
        foreignKeysByConstraint.set(constraintKey, []);
      }
      foreignKeysByConstraint.get(constraintKey).push(foreignKey);
    }
  }
  for (const foreignKeyColumns of foreignKeysByConstraint.values()) {
    foreignKeyColumns.sort((left, right) => left.position - right.position);
    const first = foreignKeyColumns[0];
    const source = relationsByKey.get(
      `${first.source_schema}.${first.source_table}`
    );
    const target = relationsByKey.get(
      `${first.target_schema}.${first.target_table}`
    );
    if (!source || !target || target.lastScaleRows < 1) {
      diagnostics.skippedForeignKeys.push(first.constraint_name);
      continue;
    }
    const sourceColumns = foreignKeyColumns.map(
      (column) => column.source_column
    );
    const targetColumns = foreignKeyColumns.map(
      (column) => column.target_column
    );
    const sourceColumnList = sourceColumns
      .map(quoteIdentifier)
      .join(", ");
    const targetColumnList = targetColumns
      .map((column) => `parent.${quoteIdentifier(column)}`)
      .join(", ");
    const setColumns = sourceColumns
      .map(quoteIdentifier)
      .join(", ");
    const nonNullCheck = sourceColumns
      .map((column) => `child.${quoteIdentifier(column)} IS NOT NULL`)
      .join(" AND ");
    await client.query(`
      WITH child_rows AS (
        SELECT ctid AS row_tid,
               row_number() OVER (ORDER BY ctid) AS row_number
        FROM pg_temp.${quoteIdentifier(source.tempName)}
      ),
      parent_rows AS (
        SELECT ${targetColumns.map(quoteIdentifier).join(", ")},
               row_number() OVER (ORDER BY ${targetColumns.map(quoteIdentifier).join(", ")}) AS row_number
        FROM pg_temp.${quoteIdentifier(target.tempName)}
      ),
      mapped_rows AS (
        SELECT child_rows.row_tid, ${targetColumnList}
        FROM child_rows
        JOIN parent_rows parent
          ON parent.row_number =
             ((child_rows.row_number - 1) % ${target.lastScaleRows}) + 1
      )
      UPDATE pg_temp.${quoteIdentifier(source.tempName)} AS child
         SET (${setColumns}) =
             ROW(${sourceColumns.map((_, index) => `mapped_rows.${quoteIdentifier(targetColumns[index])}`).join(", ")})
        FROM mapped_rows
       WHERE child.ctid = mapped_rows.row_tid
         AND ${nonNullCheck}
    `);
    diagnostics.foreignKeyColumnsRemapped += sourceColumns.length;
  }

  for (const relation of loadableRelations) {
    await client.query(
      `ANALYZE pg_temp.${quoteIdentifier(relation.tempName)}`
    );
    for (const column of relation.columns.filter((item) => item.isIdentity)) {
      const nextValue = await client.query(
        `SELECT COALESCE(MAX(${quoteIdentifier(column.name)}), 0)::bigint + 1 AS next_value ` +
        `FROM pg_temp.${quoteIdentifier(relation.tempName)}`
      );
      await client.query(
        `ALTER TABLE pg_temp.${quoteIdentifier(relation.tempName)} ` +
        `ALTER COLUMN ${quoteIdentifier(column.name)} ` +
        `RESTART WITH ${nextValue.rows[0].next_value}`
      );
    }
  }
  return diagnostics;
}

async function loadAllScalePoint(client, relations, requestedRows, catalog) {
  const tableCounts = {};
  const loadableRelations = [...relations.values()].filter(
    (relation) => !relation.cloneError && relation.columns.length
  );
  const tempNames = loadableRelations.map(
    (relation) => `pg_temp.${quoteIdentifier(relation.tempName)}`
  );
  if (tempNames.length) {
    await client.query(`TRUNCATE ${tempNames.join(", ")} RESTART IDENTITY`);
  }

  for (const relation of loadableRelations) {
    const targetRows = requestedRows;
    if (relation.loadSyntheticRows === false) {
      const actual = await client.query(
        `SELECT count(*)::bigint AS row_count ` +
        `FROM pg_temp.${quoteIdentifier(relation.tempName)}`
      );
      relation.lastScaleRows = Number(actual.rows[0].row_count);
      tableCounts[`${relation.schema}.${relation.table}`] =
        relation.lastScaleRows;
      await client.query(
        `ANALYZE pg_temp.${quoteIdentifier(relation.tempName)}`
      );
      continue;
    }
    if (relation.seedRows > 0) {
      const repeats = Math.ceil(targetRows / relation.seedRows);
      const columns = relation.columns
        .map((column) => quoteIdentifier(column.name))
        .join(", ");
      await client.query(
        `INSERT INTO pg_temp.${quoteIdentifier(relation.tempName)} (${columns}) ` +
        `OVERRIDING SYSTEM VALUE SELECT ${columns} FROM ` +
        `${quoteIdentifier(relation.schema)}.${quoteIdentifier(relation.table)} ` +
        `CROSS JOIN generate_series(1, $1::integer) AS copies(copy_number) ` +
        "LIMIT $2::bigint",
        [repeats, targetRows]
      );
    } else {
      const values = relation.columns.map((column) => {
        const key = `${relation.schema}.${relation.table}.${column.name}`;
        const allowed = catalog.checkValuesByKey.get(key);
        const isUnique = catalog.uniqueColumnsByKey.has(key);
        const value = isUnique
          ? syntheticUniqueSeed(column.dataType, column.name, allowed)
          : allowed?.[0] ?? syntheticScalar(column.dataType, column.name);
        return { column, value };
      });
      await client.query(
        `INSERT INTO pg_temp.${quoteIdentifier(relation.tempName)} ` +
        `(${values.map(({ column }) => quoteIdentifier(column.name)).join(", ")}) ` +
        "OVERRIDING SYSTEM VALUE " +
        `SELECT ${values.map(({ column, value }, index) =>
          `$${index + 1}::${column.dataType}`
        ).join(", ")}`,
        values.map(({ value }) => value)
      );
      if (targetRows > 1) {
        const columns = relation.columns
          .map((column) => quoteIdentifier(column.name))
          .join(", ");
        await client.query(
          `INSERT INTO pg_temp.${quoteIdentifier(relation.tempName)} (${columns}) ` +
          `OVERRIDING SYSTEM VALUE SELECT ${columns} ` +
          `FROM pg_temp.${quoteIdentifier(relation.tempName)} ` +
          "CROSS JOIN generate_series(1, $1::integer) AS copies(copy_number) " +
          "LIMIT $2::bigint",
          [targetRows - 1, targetRows - 1]
        );
      }
    }
    const actual = await client.query(
      `SELECT count(*)::bigint AS row_count ` +
      `FROM pg_temp.${quoteIdentifier(relation.tempName)}`
    );
    relation.lastScaleRows = Number(actual.rows[0].row_count);
    tableCounts[`${relation.schema}.${relation.table}`] =
      relation.lastScaleRows;
    await client.query(
      `ANALYZE pg_temp.${quoteIdentifier(relation.tempName)}`
    );
    for (const column of relation.columns.filter((item) => item.isIdentity)) {
      const nextValue = await client.query(
        `SELECT COALESCE(MAX(${quoteIdentifier(column.name)}), 0)::bigint + 1 AS next_value ` +
        `FROM pg_temp.${quoteIdentifier(relation.tempName)}`
      );
      await client.query(
        `ALTER TABLE pg_temp.${quoteIdentifier(relation.tempName)} ` +
        `ALTER COLUMN ${quoteIdentifier(column.name)} ` +
        `RESTART WITH ${nextValue.rows[0].next_value}`
      );
    }
  }

  const fixtureIntegrity = await normalizeSyntheticScaleKeys(
    client,
    relations,
    requestedRows
  );
  return { tableCounts, fixtureIntegrity };
}

function buildSyntheticScaleParameters(validation, catalog) {
  const bindings = getParameterColumnBindings(
    validation.sql,
    validation.parameterCount
  );
  const parameterSources = [];
  const parameters = validation.parameterTypes.map((type, index) => {
    const position = index + 1;
    const metadata = validation.parameterMetadata.find(
      (item) => Number(item.position) === position
    );
    const binding = bindings.get(position);
    const key = binding
      ? `${binding.relation}.${binding.column}`
      : null;
    const allowedValues = key ? catalog.checkValuesByKey.get(key) : null;
    const value = allowedValues?.[0] ??
      syntheticScalar(type, metadata?.expression || metadata?.name || "");
    parameterSources.push({
      position,
      column: key,
      source: allowedValues?.length
        ? "synthetic value compatible with a database check constraint"
        : "typed synthetic scale value",
    });
    return value;
  });
  return { parameters, parameterSources };
}

function stableBenchmarkValue(value) {
  if (value === null || value === undefined) return null;
  if (Buffer.isBuffer(value)) return { type: "Buffer", value: value.toString("base64") };
  if (value instanceof Date) return { type: "Date", value: value.toISOString() };
  if (Array.isArray(value)) return value.map(stableBenchmarkValue);
  if (typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, stableBenchmarkValue(value[key])])
    );
  }
  return value;
}

function fingerprintQueryResult(result, sql) {
  const hash = crypto.createHash("sha256");
  hash.update(JSON.stringify(result.fields.map((field) => field.name)));
  const ordered = /\bORDER\s+BY\b/i.test(sql);
  const rowHashes = ordered ? null : [];
  for (const row of result.rows) {
    const serialized = JSON.stringify(stableBenchmarkValue(row));
    if (ordered) {
      hash.update(`${Buffer.byteLength(serialized)}:${serialized};`);
    } else {
      rowHashes.push(
        crypto.createHash("sha256").update(serialized).digest("hex")
      );
    }
  }
  if (rowHashes) {
    rowHashes.sort();
    for (const rowHash of rowHashes) hash.update(rowHash);
  }
  return hash.digest("hex");
}

async function setupAuthorizationDocumentComparisonFixture(
  client,
  baselineValidation,
  candidateValidation,
  relationMappings,
  catalog
) {
  const baselineParameters = buildSyntheticScaleParameters(
    baselineValidation,
    catalog
  ).parameters;
  const candidateParameters = buildSyntheticScaleParameters(
    candidateValidation,
    catalog
  ).parameters;
  if (
    JSON.stringify(baselineParameters) !==
    JSON.stringify(candidateParameters)
  ) {
    throw new Error(
      "Baseline and candidate produced different parameters for the authorization document fixture."
    );
  }
  if (
    baselineParameters.length < 5 ||
    baselineParameters[0] == null ||
    baselineParameters[2] == null
  ) {
    throw new Error(
      "Authorization document fixture requires resolved review-token and user parameters."
    );
  }

  const getTable = (table) => {
    const tempName = relationMappings.get(`public.${table}`);
    if (!tempName) {
      throw new Error(
        `Authorization document fixture is missing temporary public.${table}.`
      );
    }
    return `pg_temp.${quoteIdentifier(tempName)}`;
  };
  const readOne = async (table, column) => {
    const result = await client.query(
      `SELECT ${quoteIdentifier(column)} FROM ${table} LIMIT 1`
    );
    if (!result.rows.length) {
      throw new Error(
        `Authorization document fixture found no seed row in ${table}.`
      );
    }
    return result.rows[0][column];
  };
  const updateOne = async (table, assignments, condition, parameters) => {
    const result = await client.query(
      `UPDATE ${table} SET ${assignments} ` +
      `WHERE ctid = (SELECT ctid FROM ${table} WHERE ${condition} LIMIT 1)`,
      parameters
    );
    if (result.rowCount !== 1) {
      throw new Error(
        `Authorization document fixture expected one temporary row update; received ${result.rowCount}.`
      );
    }
  };

  const requests = getTable("borrow_requests");
  const authorizations = getTable("borrow_request_authorizations");
  const requestItems = getTable("borrow_request_items");
  const inventory = getTable("inventory");
  const returnItems = getTable("borrowing_return_items");
  const requestId = await readOne(requests, "id");
  const authorizationRequestId = await readOne(
    authorizations,
    "request_id"
  );
  const requestItemId = await readOne(requestItems, "id");
  const inventoryId = await readOne(inventory, "id");
  const returnItemId = await readOne(returnItems, "id");

  await updateOne(
    requests,
    "user_id = $1, status = 'Borrowed'",
    "id = $2",
    [baselineParameters[2], requestId]
  );
  await updateOne(
    authorizations,
    "request_id = $1, review_token = $2, status = 'authorized'",
    "request_id = $3",
    [requestId, baselineParameters[0], authorizationRequestId]
  );
  await updateOne(
    requestItems,
    "request_id = $1, inventory_id = $2, quantity = 5",
    "id = $3",
    [requestId, inventoryId, requestItemId]
  );
  await updateOne(
    inventory,
    "item_name = 'SQL benchmark fixture item'",
    "id = $1",
    [inventoryId]
  );
  await updateOne(
    returnItems,
    "request_id = $1, inventory_id = $2, good_quantity = 2, " +
      "damaged_quantity = 1, missing_quantity = 0, " +
      "condition_note = 'SQL benchmark fixture note'",
    "id = $3",
    [requestId, inventoryId, returnItemId]
  );

  return {
    status: "READY",
    kind: "temporary-linked-authorization-document",
    rows: {
      borrowRequests: 1,
      authorizations: 1,
      requestItems: 1,
      inventory: 1,
      returnItems: 1,
    },
  };
}

async function setupProfessorReviewComparisonFixture(
  client,
  baselineValidation,
  candidateValidation,
  relationMappings,
  catalog
) {
  const baselineParameters = buildSyntheticScaleParameters(
    baselineValidation,
    catalog
  ).parameters;
  const candidateParameters = buildSyntheticScaleParameters(
    candidateValidation,
    catalog
  ).parameters;
  if (
    JSON.stringify(baselineParameters) !==
    JSON.stringify(candidateParameters)
  ) {
    throw new Error(
      "Baseline and candidate produced different parameters for the professor review fixture."
    );
  }
  if (
    baselineParameters.length < 2 ||
    baselineParameters[0] == null ||
    baselineParameters[1] == null
  ) {
    throw new Error(
      "Professor review fixture requires resolved review-token and professor parameters."
    );
  }

  const getTable = (table) => {
    const tempName = relationMappings.get(`public.${table}`);
    if (!tempName) {
      throw new Error(
        `Professor review fixture is missing temporary public.${table}.`
      );
    }
    return `pg_temp.${quoteIdentifier(tempName)}`;
  };
  const updateOne = async (table, assignments, condition, parameters) => {
    const result = await client.query(
      `UPDATE ${table} SET ${assignments} ` +
      `WHERE ctid = (SELECT ctid FROM ${table} WHERE ${condition} LIMIT 1)`,
      parameters
    );
    if (result.rowCount !== 1) {
      throw new Error(
        `Professor review fixture expected one temporary row update; received ${result.rowCount}.`
      );
    }
  };

  const requests = getTable("borrow_requests");
  const authorizations = getTable("borrow_request_authorizations");
  const profiles = getTable("profiles");
  const signatures = getTable("professor_signatures");
  const requestResult = await client.query(
    `SELECT id FROM ${requests} LIMIT 1`
  );
  const authorizationResult = await client.query(
    `SELECT request_id FROM ${authorizations} LIMIT 1`
  );
  const profileResult = await client.query(
    `SELECT user_id FROM ${profiles} LIMIT 1`
  );
  if (
    !requestResult.rows.length ||
    !authorizationResult.rows.length ||
    !profileResult.rows.length
  ) {
    throw new Error(
      "Professor review fixture requires seed rows in request, authorization, and profile temp tables."
    );
  }
  const requestId = requestResult.rows[0].id;
  const authorizationRequestId =
    authorizationResult.rows[0].request_id;
  const professorId = baselineParameters[1];

  await updateOne(
    requests,
    "assigned_professor_user_id = $1",
    "id = $2",
    [professorId, requestId]
  );
  await updateOne(
    profiles,
    "user_id = $1",
    "user_id = $2",
    [professorId, profileResult.rows[0].user_id]
  );
  await updateOne(
    authorizations,
    "request_id = $1, review_token = $2",
    "request_id = $3",
    [requestId, baselineParameters[0], authorizationRequestId]
  );
  await client.query(`TRUNCATE ${signatures}`);
  await client.query(
    `INSERT INTO ${signatures} ` +
    "(professor_user_id, image_data, mime_type, image_hash, updated_at) " +
    "VALUES ($1, $2, $3, $4, now())",
    [
      professorId,
      Buffer.from("sql-benchmark-signature"),
      "image/png",
      crypto
        .createHash("sha256")
        .update("sql-benchmark-signature")
        .digest("hex"),
    ]
  );

  return {
    status: "READY",
    kind: "temporary-linked-professor-review",
    rows: {
      borrowRequests: 1,
      authorizations: 1,
      profiles: 1,
      professorSignatures: 1,
    },
  };
}

async function executeScaleAllRun(client, sql, parameters, kind, run, phase) {
  const entry = {
    run,
    phase,
    status: "FAILED",
    durationMs: null,
    rowsReturned: null,
    rowsAffected: null,
    resultFingerprint: null,
    error: null,
  };
  const savepoint = `scale_all_run_${run}_${phase.toLowerCase()}`;
  await client.query(`SAVEPOINT ${savepoint}`);
  let succeeded = false;
  try {
    const started = process.hrtime.bigint();
    const result = await client.query({ text: sql, values: parameters });
    entry.durationMs =
      Number(process.hrtime.bigint() - started) / 1_000_000;
    entry.rowsReturned = result.rows.length;
    entry.rowsAffected = result.rowCount;
    entry.resultFingerprint = fingerprintQueryResult(result, sql);
    entry.status = "SUCCESS";
    succeeded = true;
  } catch (error) {
    entry.error = error.message;
  } finally {
    if (!succeeded || kind !== "SELECT") {
      await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
    }
    await client.query(`RELEASE SAVEPOINT ${savepoint}`);
  }
  return entry;
}

function summarizeScaleAllPlanNode(node) {
  if (!node) return null;
  const fields = [
    ["Node Type", "nodeType"],
    ["Relation Name", "relationName"],
    ["Alias", "alias"],
    ["Index Name", "indexName"],
    ["Join Type", "joinType"],
    ["Strategy", "strategy"],
    ["Plan Rows", "planRows"],
    ["Actual Rows", "actualRows"],
    ["Actual Loops", "actualLoops"],
    ["Rows Removed by Filter", "rowsRemovedByFilter"],
    ["Filter", "filter"],
    ["Index Cond", "indexCondition"],
    ["Sort Key", "sortKey"],
    ["Sort Method", "sortMethod"],
    ["Shared Hit Blocks", "sharedHitBlocks"],
    ["Shared Read Blocks", "sharedReadBlocks"],
    ["Heap Fetches", "heapFetches"],
  ];
  const summary = {};
  for (const [source, target] of fields) {
    if (node[source] !== undefined) summary[target] = node[source];
  }
  summary.children = (node.Plans || []).map(summarizeScaleAllPlanNode);
  return summary;
}

async function collectScaleAllPlan(client, sql, parameters, kind) {
  const analyze = kind !== "LOCKING_SELECT";
  const rollbackExecution = [
    "INSERT",
    "UPDATE",
    "DELETE",
    "MERGE",
    "WITH_DML",
  ].includes(kind);
  const savepoint = "scale_all_plan";
  await client.query(`SAVEPOINT ${savepoint}`);
  try {
    const prefix = analyze
      ? "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)"
      : "EXPLAIN (BUFFERS, FORMAT JSON)";
    const result = await client.query({
      text: `${prefix} ${sql}`,
      values: parameters,
    });
    const plan = result.rows[0]["QUERY PLAN"][0];
    const output = {
      status: "SUCCESS",
      executionMode: analyze ? "EXPLAIN_ANALYZE" : "EXPLAIN_ONLY",
      planningMs: plan?.["Planning Time"] ?? null,
      executionMs: analyze ? plan?.["Execution Time"] ?? null : null,
      planTree: summarizeScaleAllPlanNode(plan?.Plan),
    };
    if (rollbackExecution) {
      await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
    }
    await client.query(`RELEASE SAVEPOINT ${savepoint}`);
    return output;
  } catch (error) {
    await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
    await client.query(`RELEASE SAVEPOINT ${savepoint}`);
    return {
      status: "FAILED",
      executionMode: analyze ? "EXPLAIN_ANALYZE" : "EXPLAIN_ONLY",
      error: error.message,
    };
  }
}

async function benchmarkAllScaleCase(
  client,
  validation,
  sql,
  catalog,
  tableCounts
) {
  const base = {
    queryId: validation.queryId,
    sqlType: validation.sqlType,
    sql,
    status: "BLOCKED",
    blockReason: null,
    tableCounts,
    parameterSources: [],
    parameterValues: [],
    warmupRuns: [],
    measuredRuns: [],
    plan: null,
  };
  if (validation.validationStatus !== "PREPARED") {
    base.blockReason =
      validation.validationError || validation.validationStatus;
    return base;
  }
  if (
    /\bpg_(?:try_)?advisory_(?!xact_)[a-z_]*lock\b/i.test(validation.sql)
  ) {
    base.blockReason =
      "Session-scoped advisory locks are blocked to avoid affecting other sessions.";
    return base;
  }

  const resolved = buildSyntheticScaleParameters(validation, catalog);
  const parameters = resolved.parameters;
  const parameterSources = resolved.parameterSources;
  base.parameterValues = reportParameterValues(parameters, parameterSources);
  base.parameterSources = parameterSources;

  const runResults = [];
  for (let run = 1; run <= SCALE_WARMUP; run++) {
    const result = await executeScaleAllRun(
      client,
      sql,
      parameters,
      validation.sqlType,
      run,
      "WARMUP"
    );
    base.warmupRuns.push(result);
    if (result.status !== "SUCCESS") {
      base.status = /must appear in the GROUP BY|unique or exclusion constraint matching/i.test(
        result.error
      )
        ? "BLOCKED"
        : "FAILED";
      base.blockReason =
        base.status === "BLOCKED"
          ? `Temporary schema constraint required: ${result.error}`
          : result.error;
      return base;
    }
  }
  for (let run = 1; run <= SCALE_RUNS; run++) {
    const result = await executeScaleAllRun(
      client,
      sql,
      parameters,
      validation.sqlType,
      run,
      "MEASUREMENT"
    );
    base.measuredRuns.push(result);
    runResults.push(result);
    if (result.status !== "SUCCESS") {
      base.status = /must appear in the GROUP BY|unique or exclusion constraint matching/i.test(
        result.error
      )
        ? "BLOCKED"
        : "FAILED";
      base.blockReason =
        base.status === "BLOCKED"
          ? `Temporary schema constraint required: ${result.error}`
          : result.error;
      return base;
    }
  }

  const timings = runResults.map((run) => run.durationMs);
  const rowsReturned = runResults.map((run) => run.rowsReturned);
  base.status = "SUCCESS";
  base.medianMs = median(timings);
  base.meanMs = timings.reduce((sum, value) => sum + value, 0) /
    timings.length;
  base.p95Ms = percentile(timings, 0.95);
  base.minMs = Math.min(...timings);
  base.maxMs = Math.max(...timings);
  base.rowsReturnedPerRun = rowsReturned;
  base.resultFingerprintsPerRun = runResults.map(
    (run) => run.resultFingerprint
  );
  base.plan = await collectScaleAllPlan(
    client,
    sql,
    parameters,
    validation.sqlType
  );
  return base;
}

async function runAllWorkloadScaleBenchmark() {
  if (process.env.SQL_BENCHMARK_SCALE_TEMP_ONLY !== "true") {
    throw new Error(
      "Set SQL_BENCHMARK_SCALE_TEMP_ONLY=true to confirm only temporary fixture tables will be written."
    );
  }
  if (process.env.SQL_BENCHMARK_SCALE_DATABASE !== process.env.DB_NAME) {
    throw new Error(
      "SQL_BENCHMARK_SCALE_DATABASE must exactly match the configured DB_NAME."
    );
  }

  const loaded = loadManifests();
  if (loaded.manifestErrors.length) {
    throw new Error("Cannot scale an incomplete set of extracted manifests.");
  }
  const useOptimizedSql =
    process.env.SQL_BENCHMARK_USE_OPTIMIZED_SQL === "true";
  const sourceQueries = useOptimizedSql
    ? loadOptimizedWorkloadQueries(loaded.queries)
    : loaded.queries;
  const expandedBenchmarkQueries = expandKnownDynamicQueries(sourceQueries);
  const queryFilter = process.env.SQL_BENCHMARK_QUERY_IDS
    ? new Set(
        process.env.SQL_BENCHMARK_QUERY_IDS.split(",")
          .map((queryId) => queryId.trim())
          .filter(Boolean)
      )
    : null;
  if (queryFilter) {
    const knownQueryIds = new Set(loaded.queries.map((query) => query.queryId));
    const unknownQueryIds = [...queryFilter].filter(
      (queryId) => !knownQueryIds.has(queryId)
    );
    if (unknownQueryIds.length) {
      throw new Error(
        `SQL_BENCHMARK_QUERY_IDS contains unknown query IDs: ${unknownQueryIds.join(", ")}`
      );
    }
  }
  const benchmarkQueries = queryFilter
    ? expandedBenchmarkQueries.filter((query) =>
        [...queryFilter].some(
          (queryId) =>
            query.queryId === queryId ||
            query.queryId.startsWith(`${queryId}__`)
        )
      )
    : expandedBenchmarkQueries;
  if (!benchmarkQueries.length) {
    throw new Error("The selected query filter produced no benchmark variants.");
  }
  const baselineQueries = useOptimizedSql
    ? expandKnownDynamicQueries(loaded.queries)
    : benchmarkQueries;
  const baselineQueriesById = new Map(
    baselineQueries.map((query) => [query.queryId, query])
  );
  const client = await pool.connect();
  const results = [];
  let transactionStarted = false;
  let databaseIdentity;
  let indexErrors = [];
  let keyIndexesCloned = false;
  const fixtureIntegrityByScale = [];
  try {
    console.log("");
    console.log(
      useOptimizedSql
        ? "CTHM OPTIMIZED SQL WORKLOAD BENCHMARK"
        : "CTHM ALL-QUERY SCALE BENCHMARK"
    );
    console.log("Scale points:", ALL_SCALE_POINTS.join(", "));
    console.log(
      "Extracted queries / runtime variants:",
      `${loaded.queries.length} / ${benchmarkQueries.length}`
    );
    console.log("Validating SQL against configured database...");
    const identity = await client.query(`
      SELECT current_database() AS database,
             current_setting('server_version') AS postgres_version,
             current_setting('transaction_read_only') AS read_only
    `);
    if (identity.rows[0].database !== process.env.SQL_BENCHMARK_SCALE_DATABASE) {
      throw new Error("Connected database does not match the explicit scale confirmation.");
    }
    if (identity.rows[0].read_only === "on") {
      throw new Error("Scale mode needs permission to create temporary tables.");
    }
    databaseIdentity = identity.rows[0];

    const catalog = await loadColumnCatalog(client);
    const validations = [];
    const baselineValidationsById = new Map();
    for (let index = 0; index < benchmarkQueries.length; index++) {
      const validation = await validateOne(
        client,
        benchmarkQueries[index],
        index,
        catalog
      );
      validations.push(validation);
      const baselineQuery = baselineQueriesById.get(validation.queryId);
      if (!baselineQuery) {
        throw new Error(
          `No extracted baseline found for candidate ${validation.queryId}.`
        );
      }
      const sqlChangedFromBaseline =
        normalizeSQL(baselineQuery) !== normalizeSQL(benchmarkQueries[index]);
      baselineValidationsById.set(
        validation.queryId,
        sqlChangedFromBaseline
          ? await validateOne(client, baselineQuery, index, catalog)
          : validation
      );
      console.log(
        `[VALIDATE ${String(index + 1).padStart(3, "0")}/${benchmarkQueries.length}] ` +
        `${validation.queryId} ${validation.validationStatus}`
      );
    }

    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    transactionStarted = true;
    await client.query("SELECT set_config('statement_timeout', $1, true)", [
      `${QUERY_TIMEOUT}ms`,
    ]);
    await client.query("SET LOCAL lock_timeout = '5s'");

    const relationNames = new Set(
      validations.flatMap((validation) => [
        ...getScaleRelationReferences(validation.sql),
        ...getScaleRelationReferences(
          baselineValidationsById.get(validation.queryId).sql
        ),
      ])
    );
    const relations = new Map();
    const relationFailures = new Map();
    for (const reference of relationNames) {
      const parts = reference.split(".");
      const schema = parts.length > 1 ? parts[0] : "public";
      const table = parts[parts.length - 1];
      const resolved = await client.query(
        `
        SELECT n.nspname AS schema_name, c.relname AS table_name,
               c.relkind
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.oid = to_regclass($1)
        `,
        [reference.includes(".") ? reference : `public.${reference}`]
      );
      if (!resolved.rows.length) continue;
      const row = resolved.rows[0];
      const key = `${row.schema_name}.${row.table_name}`;
      const isAuthUserTable =
        row.schema_name === "auth" && row.table_name === "users";
      if (row.schema_name !== "public" && !isAuthUserTable) {
        relationFailures.set(
          key,
          "Only public relations and the empty auth.users schema are copied into scale fixtures."
        );
      } else if (!["r", "p"].includes(row.relkind)) {
        relationFailures.set(key, "Relation is not a clonable table or partitioned table.");
      } else if (!relations.has(key)) {
        const count = isAuthUserTable
          ? { rows: [{ row_count: 0 }] }
          : await client.query(
            `SELECT count(*)::bigint AS row_count FROM ` +
            `${quoteIdentifier(row.schema_name)}.${quoteIdentifier(row.table_name)}`
          );
        relations.set(key, {
          schema: row.schema_name,
          table: row.table_name,
          seedRows: Number(count.rows[0].row_count),
          loadSyntheticRows: !isAuthUserTable,
          columns: [],
          primaryKeyColumns:
            catalog.primaryKeyColumnsByTable.get(key) || [],
          uniqueColumns: [...catalog.uniqueColumnsByKey]
            .filter((columnKey) => columnKey.startsWith(`${key}.`))
            .map((columnKey) => columnKey.slice(key.length + 1)),
          foreignKeys: catalog.foreignKeys.filter(
            (foreignKey) =>
              `${foreignKey.source_schema}.${foreignKey.source_table}` === key
          ),
          tempName: null,
        });
      }
    }

    const queryPlans = validations.map((validation) => {
      const baselineValidation = baselineValidationsById.get(
        validation.queryId
      );
      const references = [
        ...new Set([
          ...getScaleRelationReferences(validation.sql),
          ...getScaleRelationReferences(baselineValidation.sql),
        ]),
      ];
      const blockedRelations = references
        .map((key) =>
          relationFailures.has(key)
            ? `${key}: ${relationFailures.get(key)}`
            : null
        )
        .filter(Boolean);
      const referencedRelationKeys = references
        .filter((key) => relations.has(key));
      return {
        validation,
        baselineValidation,
        sqlChangedFromBaseline:
          normalizeSQL(validation) !== normalizeSQL(baselineValidation),
        blockedRelations,
        referencedRelationKeys,
        safeStandaloneQuery: hasOnlyTransactionAdvisoryLocks(
          validation.sql
        ),
      };
    });

    const created = await createAllScaleTables(
      client,
      relations
    );
    const relationMappings = created.relationMappings;
    indexErrors = created.indexErrors;
    keyIndexesCloned = true;
    let scaleKeyIndexes = [];

    for (const requestedRows of ALL_SCALE_POINTS) {
      if (scaleKeyIndexes.length) {
        await dropAllScaleKeyIndexes(client, scaleKeyIndexes);
        scaleKeyIndexes = [];
      }
      const scalePoint = await loadAllScalePoint(
        client,
        relations,
        requestedRows,
        catalog
      );
      const keyIndexResults = created.preserveKeyIndexes
        ? {
            createdIndexes: [],
            diagnostics: {
              primaryKeyConstraintsCreated: 0,
              uniqueIndexesCreated: 0,
            },
            errors: [],
          }
        : await createAllScaleKeyIndexes(
            client,
            relations,
            created.uniqueIndexes,
            requestedRows
          );
      scaleKeyIndexes = keyIndexResults.createdIndexes;
      indexErrors.push(...keyIndexResults.errors);
      const tableCounts = scalePoint.tableCounts;
      fixtureIntegrityByScale.push({
        requestedRowsPerRelation: requestedRows,
        ...scalePoint.fixtureIntegrity,
        ...keyIndexResults.diagnostics,
      });
      const failedSourceKeysByRelation = new Map();
      for (const error of keyIndexResults.errors) {
        if (!(["PRIMARY_KEY", "UNIQUE_INDEX"].includes(error.kind))) continue;
        if (!failedSourceKeysByRelation.has(error.relation)) {
          failedSourceKeysByRelation.set(error.relation, []);
        }
        failedSourceKeysByRelation.get(error.relation).push(error);
      }
      for (const plan of queryPlans) {
        const validation = plan.validation;
        const record = {
          queryId: validation.queryId,
          benchmarkVariant: validation.benchmarkVariant,
          requestedRowsPerRelation: requestedRows,
          sqlType: validation.sqlType,
          sqlChangedFromBaseline: plan.sqlChangedFromBaseline,
          baselineComparison: null,
          equivalenceStatus: plan.sqlChangedFromBaseline
            ? "NOT_CHECKED"
            : "IDENTICAL_SQL",
          status: "BLOCKED",
          blockReason: null,
          tableCounts: Object.fromEntries(
            plan.referencedRelationKeys.map((key) => [key, tableCounts[key]])
          ),
          warmupRuns: [],
          measuredRuns: [],
          plan: null,
        };
        if (plan.blockedRelations.length) {
          record.blockReason = plan.blockedRelations.join("; ");
        } else if (
          plan.referencedRelationKeys.some((key) => relations.get(key).cloneError)
        ) {
          record.blockReason = plan.referencedRelationKeys
            .filter((key) => relations.get(key).cloneError)
            .map((key) => `${key}: ${relations.get(key).cloneError}`)
            .join("; ");
        } else if (
          plan.referencedRelationKeys.some((key) =>
            failedSourceKeysByRelation.has(key)
          )
        ) {
          record.blockReason = plan.referencedRelationKeys
            .flatMap((key) => failedSourceKeysByRelation.get(key) || [])
            .map((error) =>
              error.kind === "UNIQUE_INDEX"
                ? `${error.relation}.${error.sourceIndexName}: source unique index could not be recreated in the temporary fixture (${error.error}).`
                : `${error.relation} primary key (${(error.sourceKeyColumns || []).join(", ")}): source primary key could not be recreated in the temporary fixture (${error.error}).`
            )
            .join("; ");
        } else if (
          !plan.referencedRelationKeys.length &&
          !plan.safeStandaloneQuery
        ) {
          record.blockReason = "No scalable public table references found.";
        } else {
          let baselineResult = null;
          const rewritten = rewriteAllScaleRelations(
            validation.executionSql || validation.sql,
            relationMappings
          );
          let result;
          let fixtureSavepoint = false;
          try {
            if (
              plan.sqlChangedFromBaseline &&
              [
                "authorizationController_007",
                "authorizationController_029",
              ].includes(validation.queryId)
            ) {
              await client.query("SAVEPOINT candidate_equivalence_fixture");
              fixtureSavepoint = true;
              record.equivalenceFixture =
                validation.queryId === "authorizationController_029"
                  ? await setupAuthorizationDocumentComparisonFixture(
                      client,
                      plan.baselineValidation,
                      validation,
                      relationMappings,
                      catalog
                    )
                  : await setupProfessorReviewComparisonFixture(
                      client,
                      plan.baselineValidation,
                      validation,
                      relationMappings,
                      catalog
                    );
            }
            if (plan.sqlChangedFromBaseline) {
              const rewrittenBaseline = rewriteAllScaleRelations(
                plan.baselineValidation.executionSql ||
                  plan.baselineValidation.sql,
                relationMappings
              );
              baselineResult = await benchmarkAllScaleCase(
                client,
                plan.baselineValidation,
                rewrittenBaseline,
                catalog,
                record.tableCounts
              );
            }
            result = await benchmarkAllScaleCase(
              client,
              validation,
              rewritten,
              catalog,
              record.tableCounts
            );
          } finally {
            if (fixtureSavepoint) {
              await client.query(
                "ROLLBACK TO SAVEPOINT candidate_equivalence_fixture"
              );
              await client.query(
                "RELEASE SAVEPOINT candidate_equivalence_fixture"
              );
            }
          }
          if (plan.sqlChangedFromBaseline) {
            const fingerprintsMatch =
              baselineResult.status === "SUCCESS" &&
              result.status === "SUCCESS" &&
              baselineResult.resultFingerprintsPerRun.length ===
                result.resultFingerprintsPerRun.length &&
              baselineResult.resultFingerprintsPerRun.every(
                (fingerprint, index) =>
                  fingerprint === result.resultFingerprintsPerRun[index]
              );
            const comparedRows =
              (baselineResult.rowsReturnedPerRun || []).some(
                (rows) => rows > 0
              ) &&
              (result.rowsReturnedPerRun || []).some((rows) => rows > 0);
            record.baselineComparison = {
              status: baselineResult.status,
              medianMs: baselineResult.medianMs,
              meanMs: baselineResult.meanMs,
              plan: baselineResult.plan,
              measuredRuns: baselineResult.measuredRuns || [],
              rowsReturnedPerRun:
                baselineResult.rowsReturnedPerRun || [],
              resultFingerprintsPerRun:
                baselineResult.resultFingerprintsPerRun || [],
              medianDeltaMs:
                baselineResult.medianMs == null || result.medianMs == null
                  ? null
                  : result.medianMs - baselineResult.medianMs,
              medianChangePercent:
                baselineResult.medianMs == null ||
                baselineResult.medianMs === 0 ||
                result.medianMs == null
                  ? null
                  : ((result.medianMs - baselineResult.medianMs) /
                      baselineResult.medianMs) *
                    100,
            };
            record.equivalenceStatus = fingerprintsMatch && comparedRows
              ? "PASS_FOR_SYNTHETIC_PARAMETER_SET"
              : fingerprintsMatch
                ? "PASS_EMPTY_RESULT_ONLY"
              : baselineResult.status === "SUCCESS" &&
                  result.status === "SUCCESS"
                ? "FAIL"
                : "NOT_COMPARABLE";
          }
          Object.assign(record, result, {
            requestedRowsPerRelation: requestedRows,
            sqlChangedFromBaseline: plan.sqlChangedFromBaseline,
            baselineComparison: record.baselineComparison,
            equivalenceStatus: record.equivalenceStatus,
            equivalenceFixture: record.equivalenceFixture || null,
          });
        }
        results.push(record);
        console.log(
          `[ALL-SCALE ${String(requestedRows).padStart(6, " ")}] ` +
          `${record.queryId} ${record.status}` +
          `${record.medianMs == null ? "" : ` ${record.medianMs.toFixed(3)} ms`}` +
          `${record.blockReason ? ` ${record.blockReason}` : ""}`
        );
      }
    }
  } finally {
    if (transactionStarted) await client.query("ROLLBACK");
    client.release();
  }

  const manifestHash = crypto
    .createHash("sha256")
    .update(
      loaded.files
        .map((file) => fs.readFileSync(file))
        .reduce((combined, content) => Buffer.concat([combined, content]), Buffer.alloc(0))
    )
    .digest("hex");
  const optimizedSqlHash = useOptimizedSql
    ? crypto
      .createHash("sha256")
      .update(
        sourceQueries
          .map((query) => fs.readFileSync(query.optimizedSqlFile))
          .reduce(
            (combined, content) => Buffer.concat([combined, content]),
            Buffer.alloc(0)
          )
      )
      .digest("hex")
    : null;
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  fs.mkdirSync(OUTPUT_ROOT, { recursive: true });
  const reportPrefix = useOptimizedSql
    ? "optimized-scale-workload"
    : "all-scale-workload";
  const jsonFile = path.join(OUTPUT_ROOT, `${reportPrefix}-${timestamp}.json`);
  const csvFile = path.join(OUTPUT_ROOT, `${reportPrefix}-${timestamp}.csv`);
  const counts = results.reduce((summary, result) => {
    summary[result.status] = (summary[result.status] || 0) + 1;
    return summary;
  }, {});
  const complexityEstimates = new Map();
  for (const queryId of new Set(results.map((result) => result.queryId))) {
    const samples = results
      .filter(
        (result) =>
          result.queryId === queryId &&
          result.status === "SUCCESS" &&
          Number.isFinite(result.plan?.executionMs)
      )
      .map((result) => ({
        datasetRows: result.requestedRowsPerRelation,
        serverMedianMs: result.plan.executionMs,
      }));
    complexityEstimates.set(queryId, fitEmpiricalComplexity(samples));
  }
  for (const result of results) {
    const fit = complexityEstimates.get(result.queryId);
    result.empiricalComplexityStatus = fit?.status || "INSUFFICIENT_DATA";
    result.empiricalComplexityModel = fit?.bestFittingModel || null;
    result.empiricalComplexityRSquared = fit?.rSquared ?? null;
    result.empiricalTimingGrowthRatio = fit?.timingGrowthRatio ?? null;
    result.empiricalLogLogExponent = fit?.logLogExponent ?? null;
  }
  const report = {
    generatedAt: new Date().toISOString(),
    mode: useOptimizedSql
      ? "OPTIMIZED_EXTRACTED_QUERIES_TEMP_TABLE_SCALE_BENCHMARK"
      : "ALL_EXTRACTED_QUERIES_TEMP_TABLE_SCALE_BENCHMARK",
    sqlSource: useOptimizedSql
      ? "server/sql-optimization/optimized-sql/extracted-workload"
      : "extracted manifests",
    database: {
      name: databaseIdentity.database,
      postgresVersion: databaseIdentity.postgres_version,
    },
    manifestHashSha256: manifestHash,
    optimizedSqlHashSha256: optimizedSqlHash,
    totalManifests: loaded.files.length,
    totalQueries: loaded.queries.length,
    totalBenchmarkVariants: benchmarkQueries.length,
    queryFilter: queryFilter ? [...queryFilter].sort() : null,
    scalePoints: ALL_SCALE_POINTS,
    warmupRunsPerCase: SCALE_WARMUP,
    measuredRunsPerCase: SCALE_RUNS,
    explainRunsPerCase: 1,
    safety: {
      sourceTablesReadOnly: true,
      sourceSequencesReadOnly: true,
      workloadStatementsTargetTemporaryTablesOnly: true,
      tempTablesAndDmlRolledBack: true,
      sequenceBackedDefaultsUseTemporarySequences: true,
      sourceIndexesCloned: keyIndexesCloned,
      tableConstraintsAndTriggersCloned: false,
      seedRowsRepeatedWhenNeeded: true,
    },
    dataGeneration: {
      sourceSnapshotIsolation: "REPEATABLE READ",
      requestedRowsPerReferencedRelationAreExact: true,
      emptyRelationsUseSyntheticRows: true,
      scaleFixtureIntegrity: fixtureIntegrityByScale,
    },
    indexCloneFailures: indexErrors,
    limitations: [
      "Queries requiring special setup, unsupported relation types, or unsupported temporary-table semantics are explicitly blocked and are not counted as measured.",
      "Synthetic scale parameters are typed defaults and may not match application-level data or return rows.",
      "At multi-row scale points, synthetic primary and simple unique keys are made distinct where their types support deterministic values. Additional one-column direct, lower, or lower(trim) unique keys are normalized only for supported full, IS NOT NULL, equality, or scalar-array predicates; composite or predicate-dependent indexes remain unmodified, are reported, and block queries that reference the relation. Declared foreign keys are remapped only when both relations are in the fixture; skipped relationships are listed in dataGeneration.scaleFixtureIntegrity.",
      "For multi-point runs, temporary tables load and normalize rows before primary-key constraints and unique indexes are cloned for that scale; these indexes are dropped before loading the next scale. Indexes that cannot be recreated are listed in indexCloneFailures. Foreign keys, triggers, and row-level security policies are not cloned.",
      "Identity columns and sequence-backed defaults use temporary sequences; source sequences are not advanced. Unique synthetic seed values are chosen to avoid colliding with benchmark parameter defaults.",
      "Only transaction-scoped advisory-lock SELECTs run; their locks are released with each rolled-back savepoint. Session-scoped advisory locks remain blocked.",
      "Client timings include network/driver overhead; one separate EXPLAIN ANALYZE run per case records PostgreSQL execution time for non-locking statements.",
      "Paired baseline/candidate timings are sequential, use a small synthetic fixture, and are descriptive only; observed differences do not establish a reliable speedup.",
      "A candidate result equivalence status applies only to the recorded synthetic parameter and fixture set, not to all application data.",
      "Empirical complexity labels are finite-sample best fits, not formal Big-O or worst-case guarantees.",
    ],
    summary: {
      cases: results.length,
      statuses: counts,
      candidateSqlChanges: results.filter(
        (result) => result.sqlChangedFromBaseline
      ).length,
      equivalenceStatuses: results.reduce((summary, result) => {
        summary[result.equivalenceStatus] =
          (summary[result.equivalenceStatus] || 0) + 1;
        return summary;
      }, {}),
      validatedCandidateComparisons: results
        .filter(
          (result) =>
            result.sqlChangedFromBaseline &&
            result.equivalenceStatus === "PASS_FOR_SYNTHETIC_PARAMETER_SET"
        )
        .map((result) => ({
          queryId: result.queryId,
          baselineMedianMs: result.baselineComparison?.medianMs ?? null,
          candidateMedianMs: result.medianMs ?? null,
          medianChangePercent:
            result.baselineComparison?.medianChangePercent ?? null,
          rowsReturnedPerRun: result.rowsReturnedPerRun || [],
        })),
      candidateMeasuredRuns: results.reduce(
        (sum, result) => sum + (result.measuredRuns || []).length,
        0
      ),
      baselineComparisonMeasuredRuns: results.reduce(
        (sum, result) =>
          sum + (result.baselineComparison?.measuredRuns || []).length,
        0
      ),
      successfulMeasuredRuns: results.reduce(
        (sum, result) =>
          sum +
          (result.measuredRuns || []).filter(
            (run) => run.status === "SUCCESS"
          ).length +
          (result.baselineComparison?.measuredRuns || []).filter(
            (run) => run.status === "SUCCESS"
          ).length,
        0
      ),
      failedMeasuredRuns: results.reduce(
        (sum, result) =>
          sum +
          (result.measuredRuns || []).filter(
            (run) => run.status !== "SUCCESS"
          ).length +
          (result.baselineComparison?.measuredRuns || []).filter(
            (run) => run.status !== "SUCCESS"
          ).length,
        0
      ),
      empiricalComplexityByQuery: [...complexityEstimates.entries()].map(
        ([queryId, fit]) => ({
          queryId,
          status: fit.status,
          model: fit.bestFittingModel || null,
          rSquared: fit.rSquared ?? null,
          timingGrowthRatio: fit.timingGrowthRatio ?? null,
          logLogExponent: fit.logLogExponent ?? null,
        })
      ),
    },
    results,
  };
  fs.writeFileSync(jsonFile, JSON.stringify(report, null, 2), "utf8");
  writeCsv(csvFile, results, [
    "queryId",
    "benchmarkVariant",
    "requestedRowsPerRelation",
    "sqlType",
    "sqlChangedFromBaseline",
    "equivalenceStatus",
    "equivalenceFixture",
    "baselineComparison",
    "status",
    "blockReason",
    "tableCounts",
    "medianMs",
    "meanMs",
    "p95Ms",
    "minMs",
    "maxMs",
    "rowsReturnedPerRun",
    "empiricalComplexityStatus",
    "empiricalComplexityModel",
    "empiricalComplexityRSquared",
    "empiricalTimingGrowthRatio",
    "empiricalLogLogExponent",
  ]);
  console.log("");
  console.log("All workload scale JSON:", jsonFile);
  console.log("All workload scale CSV :", csvFile);
  console.log("Cases                  :", results.length);
  console.log("Status counts          :", JSON.stringify(counts));
}

function getScaleCases(spec, datasetRows) {
  const targetRequest = Math.max(1, Math.ceil(datasetRows / 2));
  const missingRequest = datasetRows + 1;
  const missingInventory = datasetRows + 1;

  if (spec.scenarioKind === "request_items") {
    return [
      { name: "matching-request", parameters: [targetRequest] },
      { name: "no-matching-request", parameters: [missingRequest] },
    ];
  }
  if (spec.scenarioKind === "return_items") {
    return [
      { name: "matching-request", parameters: [targetRequest] },
      { name: "no-matching-request", parameters: [missingRequest] },
    ];
  }
  if (spec.scenarioKind === "inventory_exists") {
    return [
      { name: "matching-inventory", parameters: [1] },
      { name: "no-matching-inventory", parameters: [missingInventory] },
    ];
  }
  if (spec.scenarioKind === "inventory_request_match") {
    const shared = [
      ["Pending"],
      "2026-12-31",
      "2025-01-01",
    ];
    return [
      { name: "matching-inventory", parameters: [1, ...shared] },
      {
        name: "no-matching-inventory",
        parameters: [missingInventory, ...shared],
      },
    ];
  }

  throw new Error(`Unknown scale scenario: ${spec.scenarioKind}`);
}

async function createScaleTables(client) {
  await client.query(`
    CREATE TEMP TABLE bench_scale_inventory (
      id bigint PRIMARY KEY,
      item_name text NOT NULL,
      room_id bigint,
      quantity integer NOT NULL
    ) ON COMMIT DROP
  `);
  await client.query(`
    CREATE TEMP TABLE bench_scale_borrow_requests (
      id bigint PRIMARY KEY,
      student_name text NOT NULL,
      student_id text NOT NULL,
      department_id bigint,
      borrow_date date NOT NULL,
      return_date date NOT NULL,
      status text NOT NULL,
      created_at timestamptz NOT NULL
    ) ON COMMIT DROP
  `);
  await client.query(`
    CREATE TEMP TABLE bench_scale_borrow_request_items (
      id bigint PRIMARY KEY,
      request_id bigint NOT NULL,
      inventory_id bigint NOT NULL,
      quantity integer NOT NULL
    ) ON COMMIT DROP
  `);
  await client.query(`
    CREATE TEMP TABLE bench_scale_borrowing_return_items (
      id bigint PRIMARY KEY,
      request_id bigint NOT NULL,
      inventory_id bigint NOT NULL,
      good_quantity integer NOT NULL,
      damaged_quantity integer NOT NULL,
      missing_quantity integer NOT NULL
    ) ON COMMIT DROP
  `);
  await client.query(`
    CREATE INDEX bench_scale_borrow_status_dates_idx
      ON bench_scale_borrow_requests(status, borrow_date, return_date)
  `);
  await client.query(`
    CREATE INDEX bench_scale_items_inventory_request_idx
      ON bench_scale_borrow_request_items(inventory_id, request_id)
  `);
  await client.query(`
    CREATE INDEX bench_scale_returns_request_item_idx
      ON bench_scale_borrowing_return_items(request_id, inventory_id)
  `);
  await client.query(`
    CREATE INDEX bench_scale_returns_inventory_request_idx
      ON bench_scale_borrowing_return_items(inventory_id, request_id)
  `);
}

async function loadScalePoint(client, datasetRows) {
  await client.query(`
    TRUNCATE bench_scale_borrowing_return_items,
             bench_scale_borrow_request_items,
             bench_scale_borrow_requests,
             bench_scale_inventory
  `);
  await client.query(`
    INSERT INTO bench_scale_inventory(id, item_name, room_id, quantity)
    SELECT g, 'Synthetic inventory ' || g, ((g - 1) % 40) + 1, 50
    FROM generate_series(1, $1::bigint) AS series(g)
  `, [datasetRows]);
  await client.query(`
    INSERT INTO bench_scale_borrow_requests(
      id, student_name, student_id, department_id,
      borrow_date, return_date, status, created_at
    )
    SELECT g, 'Synthetic student ' || g, 'TEST-' || g,
           ((g - 1) % 8) + 1,
           DATE '2025-01-01' + (((g - 1) % 365)::integer),
           DATE '2025-01-02' + (((g - 1) % 365)::integer),
           'Pending',
           TIMESTAMPTZ '2025-01-01 00:00:00+00' + g * INTERVAL '1 minute'
    FROM generate_series(1, $1::bigint) AS series(g)
  `, [datasetRows]);
  await client.query(`
    INSERT INTO bench_scale_borrow_request_items(
      id, request_id, inventory_id, quantity
    )
    SELECT g * 2 - 2 + item.item_number, g,
           ((g - 1) % $1::bigint) + 1,
           item.item_number
    FROM generate_series(1, $1::bigint) AS series(g)
    CROSS JOIN (VALUES (1), (2)) AS item(item_number)
  `, [datasetRows]);
  await client.query(`
    INSERT INTO bench_scale_borrowing_return_items(
      id, request_id, inventory_id,
      good_quantity, damaged_quantity, missing_quantity
    )
    SELECT g, g, ((g - 1) % $1::bigint) + 1, 1, 0, 0
    FROM generate_series(1, $1::bigint) AS series(g)
  `, [datasetRows]);

  for (const table of [
    "bench_scale_inventory",
    "bench_scale_borrow_requests",
    "bench_scale_borrow_request_items",
    "bench_scale_borrowing_return_items",
  ]) {
    await client.query(`ANALYZE ${table}`);
  }

  return {
    inventoryRows: datasetRows,
    borrowRequestRows: datasetRows,
    borrowRequestItemRows: datasetRows * 2,
    borrowingReturnItemRows: datasetRows,
  };
}

function collectPlanNodeTypes(node, output = new Set()) {
  if (!node || typeof node !== "object") return [...output];
  if (node["Node Type"]) output.add(node["Node Type"]);
  for (const child of node.Plans || []) {
    collectPlanNodeTypes(child, output);
  }
  return [...output];
}

async function benchmarkScaleCase(client, sql, parameters) {
  const warmupRuns = [];
  for (let run = 1; run <= SCALE_WARMUP; run++) {
    const result = await client.query({ text: sql, values: parameters });
    warmupRuns.push({
      run,
      status: "SUCCESS",
      rowsReturned: result.rowCount,
    });
  }

  const measuredRuns = [];
  for (let run = 1; run <= SCALE_RUNS; run++) {
    const started = process.hrtime.bigint();
    const result = await client.query({ text: sql, values: parameters });
    measuredRuns.push({
      run,
      status: "SUCCESS",
      clientDurationMs:
        Number(process.hrtime.bigint() - started) / 1_000_000,
      rowsReturned: result.rowCount,
    });
  }

  const planRuns = [];
  for (let run = 1; run <= SCALE_RUNS; run++) {
    const result = await client.query({
      text: `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`,
      values: parameters,
    });
    const plan = result.rows[0]["QUERY PLAN"][0];
    planRuns.push({
      run,
      status: "SUCCESS",
      planningMs: plan["Planning Time"],
      executionMs: plan["Execution Time"],
      plan: plan.Plan,
    });
  }

  const clientDurations = measuredRuns.map((run) => run.clientDurationMs);
  const serverDurations = planRuns.map((run) => run.executionMs);
  const representativePlan = planRuns[planRuns.length - 1].plan;
  return {
    status: "SUCCESS",
    rowsReturnedPerRun: measuredRuns.map((run) => run.rowsReturned),
    warmupRuns,
    measuredRuns,
    planRuns,
    clientMedianMs: median(clientDurations),
    clientMeanMs:
      clientDurations.reduce((sum, value) => sum + value, 0) /
      clientDurations.length,
    clientP95Ms: percentile(clientDurations, 0.95),
    serverMedianMs: median(serverDurations),
    serverMeanMs:
      serverDurations.reduce((sum, value) => sum + value, 0) /
      serverDurations.length,
    serverP95Ms: percentile(serverDurations, 0.95),
    planningMedianMs: median(planRuns.map((run) => run.planningMs)),
    planNodeTypes: collectPlanNodeTypes(representativePlan),
    representativePlan,
  };
}

async function runScaleBenchmark() {
  if (process.env.SQL_BENCHMARK_SCALE_TEMP_ONLY !== "true") {
    throw new Error(
      "Set SQL_BENCHMARK_SCALE_TEMP_ONLY=true to acknowledge scale fixtures are temporary and rolled back."
    );
  }
  if (process.env.SQL_BENCHMARK_SCALE_DATABASE !== "postgres") {
    throw new Error(
      "Scale mode requires explicit confirmation with SQL_BENCHMARK_SCALE_DATABASE=postgres."
    );
  }

  const loaded = loadManifests();
  const byId = new Map(
    loaded.queries.map((query, index) => [getQueryId(query, index), query])
  );
  const selectedQueries = [];

  for (const spec of SCALE_QUERY_GROUPS) {
    const matches = spec.queryIds.map((id) => {
      const query = byId.get(id);
      if (!query) throw new Error(`Required extracted query is missing: ${id}`);
      const sql = normalizeSQL(query);
      if (!/^\s*SELECT\b/i.test(sql)) {
        throw new Error(`Scale query is not a SELECT: ${id}`);
      }
      return { id, sql };
    });
    if (new Set(matches.map((item) => item.sql)).size !== 1) {
      throw new Error(
        `Grouped extracted queries do not have identical SQL: ${spec.queryIds.join(", ")}`
      );
    }

    selectedQueries.push({
      ...spec,
      originalSql: matches[0].sql,
      executableSql: rewriteScaleRelations(matches[0].sql),
    });
  }

  const client = await pool.connect();
  const results = [];
  let transactionStarted = false;
  let databaseIdentity;
  try {
    await client.query("BEGIN");
    transactionStarted = true;
    await client.query("SELECT set_config('statement_timeout', $1, true)", [
      `${QUERY_TIMEOUT}ms`,
    ]);
    await client.query("SET LOCAL lock_timeout = '5s'");
    const identity = await client.query(`
      SELECT current_database() AS database,
             current_setting('server_version') AS postgres_version,
             current_setting('transaction_read_only') AS read_only
    `);
    databaseIdentity = identity.rows[0];
    if (databaseIdentity.database !== "postgres") {
      throw new Error("Connected database does not match explicit scale confirmation.");
    }
    if (databaseIdentity.read_only === "on") {
      throw new Error("Scale mode needs temporary-table writes, but connection is read-only.");
    }

    await createScaleTables(client);
    for (const datasetRows of SCALE_POINTS) {
      const tableCounts = await loadScalePoint(client, datasetRows);
      for (const spec of selectedQueries) {
        for (const scenario of getScaleCases(spec, datasetRows)) {
          const result = await benchmarkScaleCase(
            client,
            spec.executableSql,
            scenario.parameters
          );
          results.push({
            queryIds: spec.queryIds,
            scenarioKind: spec.scenarioKind,
            scenario: scenario.name,
            datasetRows,
            tableCounts,
            sql: spec.originalSql,
            executableSql: spec.executableSql,
            schemaMapping: "public relations remapped to transaction-scoped pg_temp tables",
            parameterValues: scenario.parameters,
            ...result,
          });
          console.log(
            `[SCALE ${String(datasetRows).padStart(6, " ")}] ` +
            `${spec.queryIds.join("/")} ${scenario.name} ` +
            `server median ${result.serverMedianMs.toFixed(4)} ms`
          );
        }
      }
    }
  } finally {
    if (transactionStarted) {
      await client.query("ROLLBACK");
    }
    client.release();
  }

  const groupedResults = new Map();
  for (const result of results) {
    const key = `${result.queryIds.join(",")}|${result.scenario}`;
    if (!groupedResults.has(key)) {
      groupedResults.set(key, {
        queryIds: result.queryIds,
        scenario: result.scenario,
        samples: [],
      });
    }
    groupedResults.get(key).samples.push({
      datasetRows: result.datasetRows,
      serverMedianMs: result.serverMedianMs,
    });
  }

  const complexityEstimates = [...groupedResults.values()].map((group) => ({
    queryIds: group.queryIds,
    scenario: group.scenario,
    ...fitEmpiricalComplexity(group.samples),
  }));
  for (const result of results) {
    const complexity = complexityEstimates.find(
      (estimate) =>
        estimate.scenario === result.scenario &&
        estimate.queryIds.join(",") === result.queryIds.join(",")
    );
    result.empiricalComplexityModel =
      complexity?.bestFittingModel || null;
    result.empiricalComplexityRSquared = complexity?.rSquared ?? null;
    result.empiricalLogLogExponent = complexity?.logLogExponent ?? null;
  }
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  fs.mkdirSync(OUTPUT_ROOT, { recursive: true });
  const jsonFile = path.join(OUTPUT_ROOT, `scale-workload-${timestamp}.json`);
  const csvFile = path.join(OUTPUT_ROOT, `scale-workload-${timestamp}.csv`);
  const report = {
    generatedAt: new Date().toISOString(),
    mode: "SYNTHETIC_TEMP_TABLE_SCALE_BENCHMARK",
    database: {
      name: databaseIdentity.database,
      postgresVersion: databaseIdentity.postgres_version,
    },
    safety: {
      fixturesAreSynthetic: true,
      fixturesAreTemporary: true,
      transactionRolledBack: true,
      persistentApplicationTablesModified: false,
    },
    datasetDesign: {
      scalingDimension: "borrow request count",
      scalePoints: SCALE_POINTS,
      generatedRows: {
        inventory: "one per borrow request",
        borrow_requests: "one per scale unit",
        borrow_request_items: "two per borrow request",
        borrowing_return_items: "one per borrow request",
      },
      statuses: "all synthetic requests are Pending",
      parameterScenarios:
        "matching fixture keys versus keys absent from the synthetic dataset",
    },
    execution: {
      warmupRunsPerCase: SCALE_WARMUP,
      measuredRunsPerCase: SCALE_RUNS,
      explainAnalyzeRunsPerCase: SCALE_RUNS,
      clientTimingIncludesNetworkRoundTrip: true,
      complexityFitUses: "median PostgreSQL EXPLAIN ANALYZE execution time",
      minimumRSquaredForComplexityClassification: 0.9,
      minimumTimingGrowthRatioForComplexityClassification: 2,
    },
    queryGroups: selectedQueries.map((spec) => ({
      queryIds: spec.queryIds,
      scenarioKind: spec.scenarioKind,
      originalSql: spec.originalSql,
      executableSql: spec.executableSql,
      schemaMapping:
        "Only relation schemas are remapped; extracted SQL expressions and predicates are unchanged.",
    })),
    complexityEstimates,
    limitations: [
      "This scale benchmark covers only extracted SELECT statements compatible with the available synthetic benchmark table shapes, not all 266 extracted queries.",
      "Synthetic data and these query subsets do not represent every application's production index, schema, data distribution, or concurrent workload.",
      "Empirical fit is not a formal asymptotic or worst-case complexity proof.",
    ],
    summary: {
      distinctQueryGroups: selectedQueries.length,
      manifestQueryIds: selectedQueries.reduce(
        (sum, spec) => sum + spec.queryIds.length,
        0
      ),
      cases: results.length,
      failedCases: results.filter((result) => result.status !== "SUCCESS").length,
    },
    results,
  };
  fs.writeFileSync(jsonFile, JSON.stringify(report, null, 2), "utf8");
  writeCsv(csvFile, results, [
    "queryIds",
    "scenarioKind",
    "scenario",
    "datasetRows",
    "tableCounts",
    "status",
    "clientMedianMs",
    "clientMeanMs",
    "clientP95Ms",
    "serverMedianMs",
    "serverMeanMs",
    "serverP95Ms",
    "planningMedianMs",
    "empiricalComplexityModel",
    "empiricalComplexityRSquared",
    "empiricalLogLogExponent",
    "rowsReturnedPerRun",
    "planNodeTypes",
    "sql",
  ]);
  console.log("");
  console.log("Scale JSON:", jsonFile);
  console.log("Scale CSV :", csvFile);
  console.log("Cases     :", results.length);
  console.log(
    "Failures  :",
    results.filter((result) => result.status !== "SUCCESS").length
  );
}

/* ---------------------------------------------------------
   MAIN
--------------------------------------------------------- */

async function main() {
  if (process.env.SQL_BENCHMARK_MODE === "scale-all") {
    await runAllWorkloadScaleBenchmark();
    return;
  }

  if (process.env.SQL_BENCHMARK_MODE === "scale") {
    await runScaleBenchmark();
    return;
  }

  if (
    process.env.SQL_BENCHMARK_MODE &&
    process.env.SQL_BENCHMARK_MODE !== "workload"
  ) {
    throw new Error(
      `Unsupported SQL_BENCHMARK_MODE: ${process.env.SQL_BENCHMARK_MODE}`
    );
  }

  const loaded = loadManifests();
  const queries = loaded.queries;

  console.log("");
  console.log("==========================================");
  console.log(" CTHM FULL SQL WORKLOAD BENCHMARK");
  console.log("==========================================");
  console.log("Manifest files :", loaded.files.length);
  console.log("Queries        :", queries.length);
  console.log("Runs           :", RUNS);
  console.log("Warmup         :", WARMUP);
  console.log("");

  if (!queries.length) {
    throw new Error(`No manifest queries found in ${MANIFEST_ROOT}`);
  }

  if (loaded.manifestErrors.length) {
    throw new Error(
      `${loaded.manifestErrors.length} manifest file(s) could not be parsed; refusing an incomplete workload.`
    );
  }

  if (
    !process.env.DB_HOST ||
    !process.env.DB_PORT ||
    !process.env.DB_NAME ||
    !process.env.DB_USER ||
    !process.env.DB_PASSWORD
  ) {
    throw new Error(
      "DB_HOST, DB_PORT, DB_NAME, DB_USER, and DB_PASSWORD must be set in .env.sql-benchmark."
    );
  }

  const client = await pool.connect();
  let preflight;
  const validations = [];
  let columnCatalog;

  try {
    const connection = await client.query(`
      SELECT
        current_database() AS database,
        current_user AS username,
        current_setting('server_version') AS postgres_version,
        inet_server_addr()::text AS server_address,
        current_setting('transaction_read_only') AS default_read_only
    `);

    console.log("Database:", connection.rows[0].database);
    console.log("User    :", connection.rows[0].username);
    console.log("Postgres:", connection.rows[0].postgres_version);
    console.log("");

    if (connection.rows[0].database !== process.env.DB_NAME) {
      throw new Error(
        `Connected database "${connection.rows[0].database}" does not match configured DB_NAME.`
      );
    }

    await client.query("BEGIN READ ONLY");
    const schemaObjects = await client.query(`
      SELECT
        (SELECT count(*)::integer
           FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE c.relkind IN ('r', 'p')
            AND n.nspname NOT IN ('pg_catalog', 'information_schema')) AS table_count,
        (SELECT count(*)::integer
           FROM pg_indexes
          WHERE schemaname NOT IN ('pg_catalog', 'information_schema')) AS index_count,
        (SELECT json_agg(schema_name ORDER BY schema_name)
           FROM information_schema.schemata
          WHERE schema_name NOT IN ('pg_catalog', 'information_schema')
            AND schema_name !~ '^pg_(temp|toast)') AS schemas
    `);

    const tableData = [];
    for (const table of ["public.inventory", "public.borrow_requests", "public.audit_logs"]) {
      const relation = await client.query(
        "SELECT to_regclass($1)::text AS name",
        [table]
      );
      if (relation.rows[0].name) {
        const [schema, name] = table.split(".");
        const count = await client.query(
          `SELECT count(*)::bigint AS row_count FROM "${schema}"."${name}"`
        );
        tableData.push({
          table,
          exists: true,
          rows: count.rows[0].row_count,
        });
      } else {
        tableData.push({ table, exists: false, rows: null });
      }
    }
    await client.query("ROLLBACK");

    preflight = {
      database: connection.rows[0].database,
      username: connection.rows[0].username,
      postgresVersion: connection.rows[0].postgres_version,
      serverAddress: connection.rows[0].server_address,
      defaultReadOnly: connection.rows[0].default_read_only === "on",
      nonProductionConfirmedByUser: true,
      schemaObjects: schemaObjects.rows[0],
      sampleTableData: tableData,
    };
    columnCatalog = await loadColumnCatalog(client);

    console.log(
      "Tables / indexes:",
      `${preflight.schemaObjects.table_count} / ${preflight.schemaObjects.index_count}`
    );

    for (let i = 0; i < queries.length; i++) {
      const validation = await validateOne(
        client,
        queries[i],
        i,
        columnCatalog
      );
      validations.push(validation);
      console.log(
        `[VALIDATE ${String(i + 1).padStart(3, "0")}/${queries.length}] ` +
        `${validation.queryId} ${validation.validationStatus} ` +
        `${validation.validationError || ""}`
      );
    }

    const referencedRelations = [
      ...new Set(
        validations.flatMap((item) =>
          item.referencedTables.map((table) =>
            table.includes(".") ? table : `public.${table}`
          )
        )
      ),
    ].sort();

    await client.query("BEGIN READ ONLY");
    const resolvedRelations = await client.query(
      `
      SELECT relation, to_regclass(relation)::text AS resolved
      FROM unnest($1::text[]) AS refs(relation)
      `,
      [referencedRelations]
    );
    const indexRows = await client.query(
      `
      SELECT schemaname || '.' || tablename AS relation, indexname
      FROM pg_indexes
      WHERE schemaname || '.' || tablename = ANY($1::text[])
      ORDER BY relation, indexname
      `,
      [referencedRelations]
    );
    await client.query("ROLLBACK");

    const indexesByRelation = new Map();
    for (const row of indexRows.rows) {
      if (!indexesByRelation.has(row.relation)) {
        indexesByRelation.set(row.relation, []);
      }
      indexesByRelation.get(row.relation).push(row.indexname);
    }

    const resolvedSet = new Set(
      resolvedRelations.rows
        .filter((row) => row.resolved)
        .map((row) => row.relation)
    );
    preflight.workloadRelationIndexCheck = {
      candidateRelationNames: referencedRelations.length,
      resolvedRelations: resolvedSet.size,
      unresolvedNames: referencedRelations.filter(
        (relation) => !resolvedSet.has(relation)
      ),
      relationsWithoutIndexes: resolvedRelations.rows
        .filter(
          (row) =>
            row.resolved && !(indexesByRelation.get(row.relation) || []).length
        )
        .map((row) => row.relation),
      details: resolvedRelations.rows.map((row) => ({
        relation: row.relation,
        exists: Boolean(row.resolved),
        indexes: indexesByRelation.get(row.relation) || [],
      })),
    };
  } finally {
    client.release();
  }

  const timestamp = new Date()
    .toISOString()
    .replace(/[:.]/g, "-");
  fs.mkdirSync(OUTPUT_ROOT, { recursive: true });

  const manifestHash = crypto
    .createHash("sha256")
    .update(
      loaded.files
        .map((file) => fs.readFileSync(file))
        .reduce((combined, content) => Buffer.concat([combined, content]), Buffer.alloc(0))
    )
    .digest("hex");

  const validationCounts = validations.reduce((counts, item) => {
    counts[item.validationStatus] =
      (counts[item.validationStatus] || 0) + 1;
    return counts;
  }, {});

  const validationFile = path.join(
    OUTPUT_ROOT,
    `validation-${timestamp}.json`
  );
  const validationCsvFile = path.join(
    OUTPUT_ROOT,
    `validation-${timestamp}.csv`
  );
  const validationReport = {
    generatedAt: new Date().toISOString(),
    database: preflight,
    manifestHashSha256: manifestHash,
    totalManifests: loaded.files.length,
    totalQueries: queries.length,
    typeCounts: queries.reduce((counts, query) => {
      const kind = classifySQL(normalizeSQL(query));
      counts[kind] = (counts[kind] || 0) + 1;
      return counts;
    }, {}),
    validationCounts,
    manifestErrors: loaded.manifestErrors,
    results: validations,
  };
  fs.writeFileSync(
    validationFile,
    JSON.stringify(validationReport, null, 2),
    "utf8"
  );
  writeCsv(validationCsvFile, validations, [
    "queryId",
    "manifestFile",
    "sourceFile",
    "sqlType",
    "sql",
    "parameterCount",
    "parameterTypes",
    "parameterSources",
    "referencedTables",
    "referencedColumns",
    "referenceParserStatus",
    "extractionStatus",
    "requiresSpecialSetup",
    "validationStatus",
    "validationError",
  ]);
  console.log("");
  console.log("Validation report:", validationFile);

  const clientForBenchmark = await pool.connect();
  const results = [];

  try {
    for (let i = 0; i < queries.length; i++) {
      process.stdout.write(
        `[${String(i + 1).padStart(3, "0")}/${queries.length}] ` +
        `${validations[i].queryId} ... `
      );

      const result = await benchmarkOne(
        clientForBenchmark,
        validations[i],
        columnCatalog
      );
      results.push(result);

      console.log(
        `${result.status} ` +
        `${result.executionMode || ""} ` +
        `${result.medianMs != null ? result.medianMs + " ms" : ""} ` +
        `${result.executionError || result.blockReason || ""}`
      );
    }
  } finally {
    clientForBenchmark.release();
  }

  const successful = results.filter(
    (result) => result.status === "SUCCESS"
  );

  const failed = results.filter(
    (result) => result.status === "FAILED"
  );
  const blocked = results.filter(
    (result) => result.status.startsWith("BLOCKED_")
  );

  const successfulRuns = results.flatMap((result) =>
    result.runResults.filter((run) => run.status === "SUCCESS")
  );
  const allActualRuns = results.flatMap((result) => result.runResults);
  const failedActualRuns = allActualRuns.filter(
    (run) => run.status !== "SUCCESS"
  );

  const jsonFile = path.join(
    OUTPUT_ROOT,
    `full-workload-${timestamp}.json`
  );

  const csvFile = path.join(
    OUTPUT_ROOT,
    `full-workload-${timestamp}.csv`
  );

  const report = {
    generatedAt: new Date().toISOString(),
    database: preflight,
    manifestHashSha256: manifestHash,
    totalManifests: loaded.files.length,
    totalQueries: queries.length,
    runs: RUNS,
    warmup: WARMUP,
    summary: {
      success: successful.length,
      failed: failed.length,
      blocked: blocked.length,
      blockedValidation: results.filter(
        (result) => result.status === "BLOCKED_VALIDATION"
      ).length,
      blockedRequiresSetup: results.filter(
        (result) => result.status === "BLOCKED_REQUIRES_SETUP"
      ).length,
      blockedMissingFixture: results.filter(
        (result) => result.status === "BLOCKED_MISSING_FIXTURE"
      ).length,
      actualQueryRunsAttempted: allActualRuns.length,
      successfulActualQueryRuns: successfulRuns.length,
      failedActualQueryRuns: failedActualRuns.length,
      planCollectionFailures: results.filter(
        (result) => result.planStatus === "FAILED"
      ).length,
    },
    executionMethod: {
      warmupRunsPerEligibleQuery: WARMUP,
      measuredRunsPerEligibleQuery: RUNS,
      timing: "Direct PostgreSQL query calls; EXPLAIN is excluded from timings.",
      dmlAndLocking: "Executed inside a transaction rolled back after each run; PostgreSQL sequence increments are not rolled back.",
      planCollection: "EXPLAIN ANALYZE is separate for non-locking SELECTs; EXPLAIN without ANALYZE is used for locking SELECTs and DML.",
    },
    manifestErrors: loaded.manifestErrors,
    results,
  };

  fs.writeFileSync(
    jsonFile,
    JSON.stringify(report, null, 2),
    "utf8"
  );

  writeCsv(
    csvFile,
    results,
    [
      "queryId",
      "functionName",
      "controller",
      "sourceFile",
      "sqlType",
      "status",
      "executionMode",
      "parameterCount",
      "parameterSources",
      "runs",
      "medianMs",
      "meanMs",
      "p95Ms",
      "minMs",
      "maxMs",
      "planningMs",
      "planExecutionMode",
      "actualRows",
      "actualRowsReturned",
      "blockReason",
      "executionError",
      "planError",
    ]
  );

  console.log("");
  console.log("==========================================");
  console.log(" FINAL RESULTS");
  console.log("==========================================");
  console.log("Total queries       :", queries.length);
  console.log("SUCCESS             :", successful.length);
  console.log("BLOCKED (not run)   :", blocked.length);
  console.log("FAILED              :", failed.length);
  console.log("Actual runs attempted:", allActualRuns.length);
  console.log("Actual runs succeeded:", successfulRuns.length);
  console.log("Actual runs failed   :", failedActualRuns.length);
  console.log(
    "Plan collection failures:",
    report.summary.planCollectionFailures
  );
  console.log("");
  console.log("JSON:", jsonFile);
  console.log("CSV :", csvFile);
  console.log("Validation:", validationFile);
  console.log("Validation CSV:", validationCsvFile);
  console.log("");

  if (blocked.length) {
    console.log("BLOCKED QUERY DETAILS (not execution failures):");
    for (const item of blocked) {
      console.log(
        `- ${item.queryId} [${item.status}]: ${item.blockReason || item.validationError || "No block reason recorded"}`
      );
    }
  }

  if (failed.length) {
    console.log("FAILED QUERY DETAILS:");
    for (const item of failed) {
      console.log(
        `- ${item.queryId}: ${item.executionError || item.validationError || "Unknown error"}`
      );
    }
  }
}

main()
  .catch((error) => {
    console.error("");
    console.error("========== FATAL ERROR ==========");
    console.error("Name:", error?.name);
    console.error("Message:", error?.message);
    console.error("Code:", error?.code);
    console.error("================================");
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
