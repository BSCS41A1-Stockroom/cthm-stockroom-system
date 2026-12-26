"use strict";

const pool = require("../config/db");
const { isValidDate } = require("../algorithms/borrowingValidation");
const { auditWithNotices } = require("../utils/actionRecord");
const { findClosure } = require("../utils/calendarClosures");
const { ID, WAITING, currentStatus, hasEnded, normalizeReservation, reservationErrors, whenText } = require("../utils/roomReservationRules");
const { validateRoomSchedule } = require("./calendarController");

const hasCustodian = (department) => `EXISTS (SELECT 1 FROM public.profiles custodian
    WHERE custodian.role='lab_custodian' AND custodian.is_active=true AND custodian.department_id=${department})`;

const RESERVATION = `SELECT reservation.id,reservation.room_id,room.name AS room_name,room.department_id,department.name AS department_name,
    reservation.requester_user_id,requester.full_name AS requester_name,requester.role AS requester_role,requester.student_id,
    reservation.professor_user_id,professor.full_name AS professor_name,
    to_char(reservation.reservation_date,'YYYY-MM-DD') AS date,to_char(reservation.start_time,'HH24:MI') AS start,to_char(reservation.end_time,'HH24:MI') AS "end",
    reservation.purpose,reservation.attendees,reservation.status,reservation.professor_approved_at,
    reservation.decided_at,decider.full_name AS decided_by_name,reservation.decision_reason,reservation.created_at,${hasCustodian("room.department_id")} AS has_custodian
  FROM public.room_reservations reservation
  JOIN public.laboratory_rooms room ON room.id=reservation.room_id
  LEFT JOIN public.academic_departments department ON department.id=room.department_id
  JOIN public.profiles requester ON requester.user_id=reservation.requester_user_id
  LEFT JOIN public.profiles professor ON professor.user_id=reservation.professor_user_id
  LEFT JOIN public.profiles decider ON decider.user_id=reservation.decided_by`;

// Who may see a reservation: the person who asked, the professor it was sent to, the Lab Custodian
// of the room's department, and the Custodian Head.
const VISIBLE = `($1::text='admin' OR reservation.requester_user_id=$2::uuid
    OR ($1::text='professor' AND reservation.professor_user_id=$2::uuid)
    OR ($1::text='lab_custodian' AND room.department_id=$3::bigint))`;
const viewer = (user) => [user.role, user.id, user.department_id ?? null];

function serialize(row, user) {
  const status = currentStatus(row);
  const mine = row.requester_user_id === user.id;
  const decides = user.role === "admin" || user.role === "lab_custodian";
  return {
    id: row.id, roomId: row.room_id, roomName: row.room_name, departmentName: row.department_name,
    requesterName: row.requester_name, requesterRole: row.requester_role,
    studentId: row.requester_role === "student" ? row.student_id : null,
    professorName: row.professor_name, date: row.date, start: row.start, end: row.end,
    purpose: row.purpose, attendees: row.attendees, status, mine,
    decidedAt: row.decided_at, decidedByName: row.decided_by_name, reason: row.decision_reason, createdAt: row.created_at,
    canDecide: (status === "awaiting_custodian" && decides)
      || (status === "awaiting_professor" && user.role === "professor" && row.professor_user_id === user.id),
    canCancel: !hasEnded(row) && ((mine && [...WAITING, "approved"].includes(status)) || (decides && status === "approved")),
  };
}

const problem = (status, error, message) => Object.assign(new Error(message), { reply: { status, body: { error, message } } });

async function inTransaction(res, next, work) {
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    const reply = await work(client);
    await client.query("COMMIT");
    return res.status(reply.status ?? 200).json(reply.body);
  } catch (error) {
    await client?.query("ROLLBACK").catch(() => {});
    return error.reply ? res.status(error.reply.status).json(error.reply.body) : next(error);
  } finally {
    client?.release();
  }
}

async function lockVisible(client, req) {
  if (!ID.test(req.params.id)) throw problem(400, "INVALID_RESERVATION_ID", "Reservation ID is invalid.");
  const result = await client.query(`${RESERVATION} WHERE ${VISIBLE} AND reservation.id=$4 FOR UPDATE OF reservation`, [...viewer(req.user), req.params.id]);
  if (!result.rowCount) throw problem(404, "RESERVATION_NOT_FOUND", "Room reservation was not found.");
  return result.rows[0];
}

function readDecision(body) {
  const approve = body?.decision === "approve";
  const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
  if (!approve && body?.decision !== "reject") throw problem(422, "INVALID_DECISION", "Choose to approve or reject the request.");
  if (!approve) requireReason(reason);
  return { approve, reason };
}

function requireReason(reason) {
  if (reason.length < 5 || reason.length > 500) throw problem(422, "REASON_REQUIRED", "Give a reason of 5 to 500 characters.");
}

const notice = (to, title, message, relatedPath, id) => ({ to,
  entry: { type: "room_reservation", title, message: message.slice(0, 500), relatedPath, entityType: "room_reservation", entityId: id } });
const place = (row) => `${row.room_name}, ${whenText(row)}`;
const requesterNotice = (row, title, message) => notice({ user: row.requester_user_id }, title, message,
  row.requester_role === "professor" ? "/professor/reservations" : "/reservations", row.id);

// The room's Lab Custodians; the Custodian Head when the room has none.
const deciderNotice = (row, title, message) => notice(
  row.has_custodian ? { departmentId: row.department_id, role: "lab_custodian" } : { roles: ["admin"] },
  title, message, "/admin/reservations", row.id);

// The activity log entry and the notifications travel in one statement.
const record = (client, req, action, row, newValues, notices) => auditWithNotices(client, req.user, {
  action: `room_reservation_${action}`, entityType: "room_reservation", entityId: row.id,
  oldValues: action === "requested" ? null : { status: row.status }, newValues }, notices);

async function requireOpenRoom(client, input, departmentId) {
  const closure = await findClosure(client, { borrowDate: input.date, returnDate: input.date, startTime: input.start, endTime: input.end }, departmentId);
  if (closure) throw problem(409, "CALENDAR_DATE_CLOSED", `This date is closed for ${closure.title}. Choose another date.`);
  const errors = await validateRoomSchedule(client, { ...input, title: "Room reservation", type: "activity" });
  if (errors.length) throw problem(409, "ROOM_NOT_AVAILABLE", errors[0]);
}

async function listReservations(req, res, next) {
  try {
    const result = await pool.query(`${RESERVATION} WHERE ${VISIBLE} ORDER BY reservation.reservation_date DESC,reservation.start_time DESC,reservation.id DESC`, viewer(req.user));
    return res.json({ reservations: result.rows.map((row) => serialize(row, req.user)) });
  } catch (error) { return next(error); }
}

async function getOptions(req, res, next) {
  try {
    const result = await pool.query(`SELECT
      (SELECT coalesce(jsonb_agg(jsonb_build_object('id',room.id,'name',room.name,'departmentId',room.department_id,'departmentName',department.name)
          ORDER BY department.name NULLS FIRST,room.name,room.id),'[]') FROM public.laboratory_rooms room
          LEFT JOIN public.academic_departments department ON department.id=room.department_id WHERE room.is_active=true) AS rooms,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('id',professor.user_id,'name',professor.full_name,'departmentName',department.name)
          ORDER BY professor.full_name,professor.user_id),'[]') FROM public.profiles professor
          LEFT JOIN public.academic_departments department ON department.id=professor.department_id
          WHERE $1::boolean AND professor.role='professor' AND professor.is_active=true
            AND ($2::bigint IS NULL OR professor.department_id=$2::bigint)) AS professors`,
      [req.user.role === "student", req.user.department_id ?? null]);
    return res.json(result.rows[0]);
  } catch (error) { return next(error); }
}

// Taken and requested times of one room on one day. No names: any requester may ask.
async function getAvailability(req, res, next) {
  const roomId = String(req.query.roomId ?? "");
  const date = String(req.query.date ?? "");
  if (!ID.test(roomId) || !isValidDate(date)) return res.status(422).json({ error: "INVALID_AVAILABILITY_QUERY", message: "Select a room and a valid date." });
  const times = (source) => `coalesce(jsonb_agg(jsonb_build_object('start',to_char(${source}.start_time,'HH24:MI'),'end',to_char(${source}.end_time,'HH24:MI')) ORDER BY ${source}.start_time),'[]')`;
  try {
    const result = await pool.query(`SELECT
      (SELECT ${times("event")} FROM public.calendar_events event
        WHERE event.room_id=room.id AND event.event_date=$2::date AND event.start_time IS NOT NULL AND event.end_time IS NOT NULL) AS taken,
      (SELECT ${times("request")} FROM public.room_reservations request
        WHERE request.room_id=room.id AND request.reservation_date=$2::date AND request.status IN ('awaiting_professor','awaiting_custodian')
          AND (request.reservation_date+request.start_time) AT TIME ZONE 'Asia/Manila' > now()) AS requested,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('title',closure.title,'start',to_char(closure.start_time,'HH24:MI'),'end',to_char(closure.end_time,'HH24:MI')) ORDER BY closure.id),'[]')
        FROM public.calendar_closures closure WHERE closure.is_active=true AND $2::date BETWEEN closure.start_date AND closure.end_date
          AND (closure.department_id IS NULL OR closure.department_id=room.department_id)) AS closures
      FROM public.laboratory_rooms room WHERE room.id=$1::bigint AND room.is_active=true`, [roomId, date]);
    if (!result.rowCount) return res.status(404).json({ error: "ROOM_NOT_FOUND", message: "This room is not available." });
    return res.json(result.rows[0]);
  } catch (error) { return next(error); }
}

function createReservation(req, res, next) {
  const input = normalizeReservation(req.body ?? {});
  const student = req.user.role === "student";
  const reasons = reservationErrors(input, { needsProfessor: student });
  if (reasons.length) return res.status(422).json({ error: "INVALID_RESERVATION", message: reasons[0], reasons });
  return inTransaction(res, next, async (client) => {
    // One request at a time per person, so a double click cannot create two.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`room-requester:${req.user.id}`]);
    const found = (await client.query(`SELECT room.id AS room_id,room.name AS room_name,room.department_id,department.name AS department_name,
        ${hasCustodian("room.department_id")} AS has_custodian,professor.full_name AS professor_name,professor.user_id AS professor_user_id,
        EXISTS (SELECT 1 FROM public.room_reservations mine WHERE mine.requester_user_id=$3::uuid AND mine.room_id=room.id AND mine.reservation_date=$5::date
          AND mine.status IN ('awaiting_professor','awaiting_custodian') AND mine.start_time<$7::time AND mine.end_time>$6::time) AS duplicate
      FROM public.laboratory_rooms room
      LEFT JOIN public.academic_departments department ON department.id=room.department_id
      LEFT JOIN public.profiles professor ON professor.user_id=$2::uuid AND professor.role='professor' AND professor.is_active=true
        AND ($4::bigint IS NULL OR professor.department_id=$4::bigint)
      WHERE room.id=$1::bigint AND room.is_active=true`,
      [input.roomId, student ? input.professorId : null, req.user.id, req.user.department_id ?? null, input.date, input.start, input.end])).rows[0];
    if (!found) throw problem(422, "INVALID_ROOM", "Select an active room.");
    if (student && !found.professor_user_id) throw problem(422, "INVALID_PROFESSOR", "Select an active professor of your department.");
    if (found.duplicate) throw problem(409, "DUPLICATE_RESERVATION", "You already asked for this room at this time.");
    await requireOpenRoom(client, input, found.department_id);
    const status = student ? "awaiting_professor" : "awaiting_custodian";
    const saved = (await client.query(`INSERT INTO public.room_reservations
      (room_id,requester_user_id,professor_user_id,reservation_date,start_time,end_time,purpose,attendees,status)
      VALUES ($1,$2,$3,$4::date,$5::time,$6::time,$7,$8,$9) RETURNING id,created_at`,
      [found.room_id, req.user.id, found.professor_user_id, input.date, input.start, input.end, input.purpose, input.attendees, status])).rows[0];
    const row = { ...found, ...saved, status, date: input.date, start: input.start, end: input.end, purpose: input.purpose, attendees: input.attendees,
      requester_user_id: req.user.id, requester_name: req.user.full_name, requester_role: req.user.role, student_id: req.user.student_id };
    const message = `${row.requester_name} asked for ${place(row)}.`;
    await record(client, req, "requested", row, { ...input, status }, [student
      ? notice({ user: row.professor_user_id }, "Room request to review", message, "/professor/reservations", row.id)
      : deciderNotice(row, "Room request to review", message)]);
    return { status: 201, body: { reservation: serialize(row, req.user) } };
  });
}

function requireStatus(row, wanted) {
  const status = currentStatus(row);
  if (status === wanted) return;
  throw status === "expired"
    ? problem(409, "RESERVATION_EXPIRED", "The start time of this request has passed, so it can no longer be decided.")
    : problem(409, "RESERVATION_ALREADY_DECIDED", "This request is no longer waiting for your decision. Refresh the page to see its current status.");
}

// Saves the outcome, together with the calendar change that belongs to it.
async function finish(client, req, row, { action, status, reason = null, calendar, notices }) {
  const save = `UPDATE public.room_reservations SET status=$2,decided_by=$3,decided_at=now(),decision_reason=$4,updated_at=now() WHERE id=$1 RETURNING decided_at`;
  const values = [row.id, status, req.user.id, reason || null];
  // Every signed-in user can read room events, so the title says what is taken and not who or why.
  const saved = calendar === "add"
    ? await client.query(`WITH event AS (INSERT INTO public.calendar_events (title,event_date,start_time,end_time,event_type,room_id,room_reservation_id)
        VALUES ($5,$6::date,$7::time,$8::time,'activity',$9,$1)) ${save}`, [...values, `Reserved: ${row.room_name}`, row.date, row.start, row.end, row.room_id])
    : await client.query(calendar === "remove" ? `WITH event AS (DELETE FROM public.calendar_events WHERE room_reservation_id=$1) ${save}` : save, values);
  await record(client, req, action, row, { status, reason: reason || null }, notices);
  const updated = { ...row, status, decided_by_name: req.user.full_name, decided_at: saved.rows[0].decided_at, decision_reason: reason || null };
  return { body: { reservation: serialize(updated, req.user) } };
}

function decideAsProfessor(req, res, next) {
  return inTransaction(res, next, async (client) => {
    const { approve, reason } = readDecision(req.body);
    const row = await lockVisible(client, req);
    if (row.professor_user_id !== req.user.id) throw problem(404, "RESERVATION_NOT_FOUND", "Room reservation was not found.");
    requireStatus(row, "awaiting_professor");
    if (!approve) return finish(client, req, row, { action: "professor_rejected", status: "rejected", reason,
      notices: [requesterNotice(row, "Room request rejected", `Your professor rejected your request for ${place(row)}. Reason: ${reason}`)] });
    await client.query(`UPDATE public.room_reservations SET status='awaiting_custodian',professor_approved_at=now(),updated_at=now() WHERE id=$1`, [row.id]);
    await record(client, req, "professor_approved", row, { status: "awaiting_custodian" }, [
      requesterNotice(row, "Room request sent to the Lab Custodian", `Your professor approved your request for ${place(row)}. The Lab Custodian decides next.`),
      deciderNotice(row, "Room request to review", `${row.requester_name} asked for ${place(row)}. Their professor approved it.`),
    ]);
    return { body: { reservation: serialize({ ...row, status: "awaiting_custodian" }, req.user) } };
  });
}

function decideReservation(req, res, next) {
  return inTransaction(res, next, async (client) => {
    const { approve, reason } = readDecision(req.body);
    const row = await lockVisible(client, req);
    requireStatus(row, "awaiting_custodian");
    if (!approve) return finish(client, req, row, { action: "rejected", status: "rejected", reason,
      notices: [requesterNotice(row, "Room request rejected", `Your request for ${place(row)} was rejected. Reason: ${reason}`)] });
    await requireOpenRoom(client, { roomId: row.room_id, date: row.date, start: row.start, end: row.end }, row.department_id);
    return finish(client, req, row, { action: "approved", status: "approved", calendar: "add",
      notices: [requesterNotice(row, "Room reservation approved", `${place(row)} is reserved for you.`)] });
  });
}

function cancelReservation(req, res, next) {
  return inTransaction(res, next, async (client) => {
    const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
    const row = await lockVisible(client, req);
    const mine = row.requester_user_id === req.user.id;
    if (!serialize(row, req.user).canCancel) throw problem(409, "RESERVATION_NOT_CANCELLABLE", "This reservation can no longer be cancelled.");
    if (!mine) requireReason(reason);
    else if (reason.length > 500) throw problem(422, "REASON_TOO_LONG", "The reason cannot exceed 500 characters.");
    const notices = !mine ? [requesterNotice(row, "Room reservation cancelled", `Your reservation of ${place(row)} was cancelled. Reason: ${reason}`)]
      : row.status === "approved" ? [deciderNotice(row, "Room reservation cancelled", `${row.requester_name} cancelled ${place(row)}. The room is free again.`)] : [];
    return finish(client, req, row, { action: "cancelled", status: "cancelled", reason, calendar: "remove", notices });
  });
}

module.exports = { cancelReservation, createReservation, decideAsProfessor, decideReservation, getAvailability, getOptions, listReservations };
