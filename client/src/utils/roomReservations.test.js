import assert from "node:assert/strict";
import test from "node:test";
import { blockedTimes, clashNote, endChoices, groupRooms, joinTimes, manilaNow, rangeLabel, scheduleRows, startChoices } from "./roomReservations.js";

const open = (choices) => choices.filter((choice) => !choice.disabled).map((choice) => choice.value);

test("offers only start times that are free and still ahead", () => {
  const blocked = blockedTimes({ taken: [{ start: "09:00", end: "11:00" }], closures: [{ title: "Half day", start: "13:00", end: "21:00" }] });
  assert.deepEqual(open(startChoices("2027-01-06", blocked, { date: "2027-01-05", time: "10:00" })), ["07:00", "07:30", "08:00", "08:30", "11:00", "11:30", "12:00", "12:30"]);
  assert.deepEqual(open(startChoices("2027-01-05", blocked, { date: "2027-01-05", time: "11:30" })), ["12:00", "12:30"]);
  assert.deepEqual(open(startChoices("2027-01-06", blockedTimes({ closures: [{ title: "Holiday", start: null, end: null }] }), { date: "2027-01-05", time: "10:00" })), []);
});

test("offers end times up to the next booking or the end of the day", () => {
  const taken = [{ start: "13:00", end: "14:00" }, { start: "09:00", end: "11:00" }];
  assert.deepEqual(endChoices("08:00", taken), ["08:30", "09:00"]);
  assert.deepEqual(endChoices("11:00", taken), ["11:30", "12:00", "12:30", "13:00"]);
  assert.equal(endChoices("14:00", taken).at(-1), "21:00");
  assert.deepEqual(endChoices("", taken), []);
});

test("places times on the day schedule", () => {
  assert.deepEqual(scheduleRows({ start: "07:00", end: "08:00" }), { from: 1, to: 3 });
  assert.deepEqual(scheduleRows({ start: "00:00", end: "24:00" }), { from: 1, to: 29 });
  assert.deepEqual(scheduleRows({ start: "09:10", end: "09:20" }), { from: 5, to: 6 });
  assert.equal(scheduleRows({ start: "05:00", end: "06:00" }), null);
  assert.deepEqual(joinTimes([{ start: "10:00", end: "12:00" }, { start: "09:00", end: "11:00" }, { start: "12:00", end: "13:00" }]), [{ start: "09:00", end: "12:00" }, { start: "12:00", end: "13:00" }]);
});

test("warns about requests for the same room and time", () => {
  const request = { id: 1, roomId: 1, date: "2027-01-05", start: "09:00", end: "11:00", status: "awaiting_custodian" };
  const other = (change) => ({ ...request, id: 2, ...change });
  assert.match(clashNote(request, [request, other({ status: "approved" })]), /already reserved/);
  assert.match(clashNote(request, [request, other({ start: "10:30", end: "12:00" })]), /Only one/);
  for (const change of [{ start: "11:00", end: "12:00" }, { roomId: 3 }, { date: "2027-01-06" }, { status: "rejected" }]) assert.equal(clashNote(request, [request, other(change)]), "");
});

test("writes times for people and reads the date in Manila", () => {
  assert.equal(rangeLabel({ start: "00:30", end: "12:00" }), "12:30 AM to 12:00 PM");
  assert.deepEqual(manilaNow(new Date("2027-01-04T17:05:00Z")), { date: "2027-01-05", time: "01:05" });
});

test("lists the person's own department first", () => {
  const rooms = [{ id: 9, departmentId: null, departmentName: null }, { id: 1, departmentId: 1, departmentName: "Engineering" }, { id: 2, departmentId: 3, departmentName: "Hospitality" }];
  assert.deepEqual(groupRooms(rooms, "3").map((group) => group.name), ["Hospitality", "Shared rooms", "Engineering"]);
  assert.deepEqual(groupRooms(rooms, null).map((group) => group.name), ["Shared rooms", "Engineering", "Hospitality"]);
});
