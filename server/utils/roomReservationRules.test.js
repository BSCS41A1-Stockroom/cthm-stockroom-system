"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { currentStatus, hasEnded, normalizeReservation, reservationErrors, whenText } = require("./roomReservationRules");

const now = Date.parse("2027-01-05T09:00:00+08:00");
const good = { roomId: 1, date: "2027-01-05", start: "10:00", end: "11:30", purpose: "Cooking practice", attendees: 20,
  professorId: "00000000-0000-4000-8000-000000000005" };
const errors = (change, needsProfessor = true) => reservationErrors(normalizeReservation({ ...good, ...change }), { needsProfessor, now });

test("accepts a complete request", () => {
  assert.deepEqual(errors({}), []);
  assert.deepEqual(errors({ professorId: undefined }, false), []);
});

test("explains each missing or wrong answer", () => {
  assert.deepEqual(reservationErrors(normalizeReservation({}), { needsProfessor: true, now }), [
    "Select a room.", "Select a valid date.", "Start and end times must be on the hour or half hour.",
    "Describe the purpose in 5 to 300 characters.", "Enter how many people will use the room, from 1 to 500.",
    "Select the professor who will review this request.",
  ]);
  assert.deepEqual(errors({ start: "11:30", end: "11:30" }), ["The end time must be after the start time."]);
  assert.deepEqual(errors({ start: "10:15" }), ["Start and end times must be on the hour or half hour."]);
  assert.deepEqual(errors({ attendees: 2.5 }), ["Enter how many people will use the room, from 1 to 500."]);
});

test("uses Manila time to decide what has passed", () => {
  assert.deepEqual(errors({ start: "09:00" }), ["Choose a start time that has not passed."]);
  assert.deepEqual(errors({ start: "09:30" }), []);
  const waiting = { status: "awaiting_custodian", date: "2027-01-05", start: "09:00", end: "10:00" };
  assert.equal(currentStatus(waiting, now), "expired");
  assert.equal(currentStatus(waiting, now - 1), "awaiting_custodian");
  assert.equal(currentStatus({ ...waiting, status: "approved" }, now), "approved");
  assert.equal(hasEnded(waiting, now), false);
  assert.equal(hasEnded(waiting, now + 3600e3), true);
});

test("writes the schedule in words", () => {
  assert.equal(whenText({ date: "2027-01-05", start: "09:00", end: "13:30" }).replace(/\s/g, " "), "Jan 5, 2027, 9:00 AM to 1:30 PM");
});
