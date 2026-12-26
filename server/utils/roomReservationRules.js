"use strict";

const { isValidDate } = require("../algorithms/borrowingValidation");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ID = /^[1-9]\d{0,17}$/;
const HALF_HOUR = /^([01]\d|2[0-3]):(00|30)$/;
const WAITING = ["awaiting_professor", "awaiting_custodian"];

function normalizeReservation(body = {}) {
  const text = (value) => (typeof value === "string" ? value.trim() : "");
  return {
    roomId: String(body.roomId ?? "").trim(),
    date: text(body.date),
    start: text(body.start).slice(0, 5),
    end: text(body.end).slice(0, 5),
    purpose: text(body.purpose),
    attendees: Number(body.attendees),
    professorId: text(body.professorId) || null,
  };
}

// Room times are school time (Asia/Manila), whatever clock the server runs on.
const moment = (date, time) => Date.parse(`${date}T${time}:00+08:00`);

function reservationErrors(input, { needsProfessor, now = Date.now() }) {
  const errors = [];
  if (!ID.test(input.roomId)) errors.push("Select a room.");
  const timesValid = HALF_HOUR.test(input.start) && HALF_HOUR.test(input.end);
  if (!isValidDate(input.date)) errors.push("Select a valid date.");
  if (!timesValid) errors.push("Start and end times must be on the hour or half hour.");
  else if (input.start >= input.end) errors.push("The end time must be after the start time.");
  else if (isValidDate(input.date) && moment(input.date, input.start) <= now) errors.push("Choose a start time that has not passed.");
  if (input.purpose.length < 5 || input.purpose.length > 300) errors.push("Describe the purpose in 5 to 300 characters.");
  if (!Number.isInteger(input.attendees) || input.attendees < 1 || input.attendees > 500) errors.push("Enter how many people will use the room, from 1 to 500.");
  if (needsProfessor && !UUID.test(input.professorId ?? "")) errors.push("Select the professor who will review this request.");
  return errors;
}

// A waiting request whose start time has passed can no longer be approved. It is worked out here,
// not stored, so no scheduled job is needed.
function currentStatus(row, now = Date.now()) {
  return WAITING.includes(row.status) && moment(row.date, row.start) <= now ? "expired" : row.status;
}

const hasEnded = (row, now = Date.now()) => moment(row.date, row.end) <= now;

function whenText(row) {
  const day = new Date(`${row.date}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
  const clock = (time) => new Date(`2000-01-01T${time}:00Z`).toLocaleTimeString("en-US", { timeZone: "UTC", hour: "numeric", minute: "2-digit" });
  return `${day}, ${clock(row.start)} to ${clock(row.end)}`;
}

module.exports = { ID, WAITING, currentStatus, hasEnded, normalizeReservation, reservationErrors, whenText };
