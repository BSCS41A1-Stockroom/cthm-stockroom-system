const express = require("express");
const cors = require("cors");

const borrowRoutes = require("./routes/borrowRoutes");
const borrowerFormRoutes = require("./routes/borrowerFormRoutes");
const calendarRoutes = require("./routes/calendarRoutes");
const inventoryRoutes = require("./routes/inventoryRoutes");
const reportRoutes = require("./routes/reportRoutes");
const auditRoutes = require("./routes/auditRoutes");
const notificationRoutes = require("./routes/notificationRoutes");
const userRoutes = require("./routes/userRoutes");
const loginRoutes = require("./routes/loginRoutes");
const profileRoutes = require("./routes/profileRoutes");
const jobRoutes = require("./routes/jobRoutes");
const announcementRoutes = require("./routes/announcementRoutes");
const qrRoutes = require("./routes/qrRoutes");
const reconciliationRoutes = require("./routes/reconciliationRoutes");
const receiptRoutes = require("./routes/receiptRoutes");
const accountabilityRoutes = require("./routes/accountabilityRoutes");
const authorizationRoutes = require("./routes/authorizationRoutes");
const sectionRoutes = require("./routes/sectionRoutes");
const documentArchiveRoutes = require("./routes/documentArchiveRoutes");
const closureRoutes = require("./routes/closureRoutes");
const roomReservationRoutes = require("./routes/roomReservationRoutes");

const app = express();

const allowedOrigins = (
  process.env.CLIENT_URL || "http://localhost:5173"
)
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }

      return callback(new Error("Origin is not allowed by CORS."));
    },
    // Let the browser remember the permission check (2 hours is the most Chrome allows).
    maxAge: 7200,
  })
);

app.use(express.json({ limit: "400kb" }));

app.get("/", (req, res) => {
  res.send("CTHM Stockroom Backend Running");
});

app.use("/api/borrowings", borrowRoutes);
app.use("/api/borrower-form", borrowerFormRoutes);
app.use("/api/calendar", calendarRoutes);
app.use("/api/inventory", inventoryRoutes);
app.use("/api/reports", reportRoutes);
app.use("/api/audit-logs", auditRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/users", userRoutes);
app.use("/api/login", loginRoutes);
app.use("/api/profile", profileRoutes);
app.use("/api/jobs", jobRoutes);
app.use("/api/announcements", announcementRoutes);
app.use("/api/qr", qrRoutes);
app.use("/api/reconciliations", reconciliationRoutes);
app.use("/api/receipts", receiptRoutes);
app.use("/api/accountability", accountabilityRoutes);
app.use("/api/authorizations", authorizationRoutes);
app.use("/api/sections", sectionRoutes);
app.use("/api/document-archives", documentArchiveRoutes);
app.use("/api/calendar-closures", closureRoutes);
app.use("/api/room-reservations", roomReservationRoutes);

app.use((error, req, res, next) => {
  // Bad request bodies are the client's fault: answer like any other validation error.
  if (error?.type === "entity.too.large") {
    return res.status(413).json({ error: "REQUEST_TOO_LARGE", message: "The request is too large." });
  }
  if (error?.type === "entity.parse.failed") {
    return res.status(400).json({ error: "INVALID_JSON", message: "The request body is not valid JSON." });
  }

  console.error(error);

  // A number the database cannot read or hold (a non-numeric or 20-digit ID) is bad input, not a server fault.
  if (["22P02", "22003"].includes(String(error?.code ?? ""))) {
    return res.status(400).json({ error: "INVALID_INPUT", message: "A value in the request is not valid." });
  }

  if (["42P01", "42703"].includes(String(error?.code ?? ""))) {
    return res.status(503).json({
      error: "DATABASE_MIGRATION_REQUIRED",
      message: "The database setup is incomplete. Apply the latest Supabase migration, then retry.",
    });
  }

  const retryableDatabaseError = ["53300", "57P01", "57P02", "57P03", "08000", "08001", "08003", "08004", "08006", "08007", "08P01"]
    .includes(String(error?.code ?? ""))
    || ["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EPIPE", "ENETUNREACH", "EAI_AGAIN"]
      .includes(String(error?.code ?? ""))
    || /connection terminated|connection timeout|remaining connection slots|too many connections/i
      .test(String(error?.message ?? ""));

  if (retryableDatabaseError) {
    res.setHeader("Retry-After", "2");
    return res.status(503).json({
      error: "SERVICE_TEMPORARILY_UNAVAILABLE",
      message: "The service is reconnecting. Please retry in a moment.",
    });
  }

  res.status(500).json({
    error: "BORROWING_PROCESSING_FAILED",
    message:
      process.env.NODE_ENV === "production"
        ? "Unable to process the request."
        : error.message,
  });
});

module.exports = app;
