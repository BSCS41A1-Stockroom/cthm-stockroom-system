import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../../auth/useAuth";
import { sendReservation } from "../../hooks/useReservations";
import { authenticatedFetch } from "../../lib/api";
import { blockedTimes, dayLabel, endChoices, groupRooms, manilaNow, overlap, startChoices, timeLabel } from "../../utils/roomReservations";
import DaySchedule from "./DaySchedule";

const EMPTY = { roomId: "", date: "", start: "", end: "", attendees: "", purpose: "", professorId: "" };

async function read(path) {
  const response = await authenticatedFetch(path);
  const body = await response.json();
  if (!response.ok) throw new Error(body.message);
  return body;
}

export default function ReservationForm({ onSent, onClose }) {
  const { profile } = useAuth();
  const student = profile?.role === "student";
  const [form, setForm] = useState(EMPTY);
  const [options, setOptions] = useState(null);
  const [day, setDay] = useState(null);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);

  const loadOptions = useCallback(() => read("/api/room-reservations/options").then(setOptions, () => setOptions("failed")), []);
  useEffect(() => { loadOptions(); }, [loadOptions]);

  const wanted = form.roomId && form.date ? `/api/room-reservations/availability?roomId=${form.roomId}&date=${form.date}` : "";
  const loadDay = useCallback(async () => {
    if (!wanted) return;
    try { setDay({ path: wanted, ...(await read(wanted)) }); }
    catch { setDay({ path: wanted, failed: true }); }
  }, [wanted]);
  useEffect(() => { const timer = window.setTimeout(loadDay, 0); return () => window.clearTimeout(timer); }, [loadDay]);

  const shown = day?.path === wanted ? day : null;
  const schedule = shown && !shown.failed ? shown : null;
  const blocked = blockedTimes(schedule ?? {});
  const starts = startChoices(form.date, blocked);
  const start = starts.some((choice) => choice.value === form.start && !choice.disabled) ? form.start : "";
  const ends = endChoices(start, blocked);
  const end = ends.includes(form.end) ? form.end : "";
  const chosen = start && end ? { start, end } : null;
  const full = schedule && starts.every((choice) => choice.disabled);
  const shared = chosen && schedule?.requested.some((time) => overlap(time, chosen));

  const set = (event) => setForm((current) => ({ ...current, [event.target.name]: event.target.value }));

  async function submit(event) {
    event.preventDefault();
    setSending(true); setError("");
    try {
      await sendReservation("", { ...form, start, end, attendees: Number(form.attendees), professorId: student ? form.professorId : null });
      onSent();
    } catch (sendError) {
      setError(sendError.reasons?.join(" ") || sendError.message);
      loadDay();
    } finally { setSending(false); }
  }

  if (options === "failed") return <section className="panel reservation-form"><p className="panel-empty" role="alert">The rooms could not be loaded. <button type="button" className="ui-button" onClick={() => { setOptions(null); loadOptions(); }}>Try again</button></p></section>;
  if (!options) return <section className="panel reservation-form"><p className="panel-empty" role="status">Loading rooms...</p></section>;
  if (!options.rooms.length) return <section className="panel reservation-form"><p className="panel-empty">No rooms can be reserved right now. Ask the stockroom staff.</p></section>;

  const room = options.rooms.find((item) => String(item.id) === form.roomId);
  return (
    <section className="panel reservation-form" aria-labelledby="reservation-form-title">
      <div className="panel-head"><h2 id="reservation-form-title">Request a room</h2></div>
      <div className="reservation-form-columns">
        <form onSubmit={submit}>
          <label className="wide">Room
            <select name="roomId" value={form.roomId} onChange={set} required>
              <option value="">Select a room</option>
              {groupRooms(options.rooms, profile?.department_id).map((group) => <optgroup key={group.name} label={group.name}>
                {group.rooms.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </optgroup>)}
            </select>
          </label>
          <label>Date<input type="date" name="date" value={form.date} min={manilaNow().date} onChange={set} required /></label>
          <label>Number of people<input type="number" name="attendees" value={form.attendees} min="1" max="500" step="1" inputMode="numeric" onChange={set} required /></label>
          <label>Start time
            <select name="start" value={start} onChange={set} disabled={!schedule || full} required>
              <option value="">{schedule ? "Select a time" : "Room and date first"}</option>
              {starts.map((choice) => <option key={choice.value} value={choice.value} disabled={choice.disabled}>{timeLabel(choice.value)}</option>)}
            </select>
          </label>
          <label>End time
            <select name="end" value={end} onChange={set} disabled={!start} required>
              <option value="">{start ? "Select a time" : "Start time first"}</option>
              {ends.map((time) => <option key={time} value={time}>{timeLabel(time)}</option>)}
            </select>
          </label>
          {student && <label className="wide">Professor who will review it
            <select name="professorId" value={form.professorId} onChange={set} required>
              <option value="">Select your professor</option>
              {options.professors.map((item) => <option key={item.id} value={item.id}>{item.name}{item.departmentName && !profile?.department_id ? ` (${item.departmentName})` : ""}</option>)}
            </select>
          </label>}
          <label className="wide">Purpose<textarea name="purpose" rows="3" value={form.purpose} minLength="5" maxLength="300" onChange={set} required /></label>
          <div className="wide" role="status">
            {full && <p className="reservation-note">This room has no free time left on this day. Choose another date.</p>}
            {shared && <p className="reservation-note">Another request asks for this time. Only one can be approved.</p>}
          </div>
          {error && <p className="field-error wide" role="alert">{error}</p>}
          <div className="reservation-form-buttons wide">
            {onClose && <button type="button" className="ui-button" onClick={onClose}>Close</button>}
            <button type="submit" className="ui-button primary" disabled={sending || !schedule}>{sending ? "Sending..." : "Send request"}</button>
          </div>
        </form>
        <div className="reservation-day">
          <h3>{room && form.date ? `${room.name}, ${dayLabel(form.date)}` : "Room schedule"}</h3>
          {!wanted && <p className="reservation-hint">Select a room and a date to see which times are taken.</p>}
          {wanted && !shown && <p className="reservation-hint" role="status">Loading the schedule...</p>}
          {shown?.failed && <p className="reservation-hint" role="alert">The schedule could not be loaded. <button type="button" className="ui-button" onClick={loadDay}>Try again</button></p>}
          {schedule && <DaySchedule availability={schedule} chosen={chosen} />}
        </div>
      </div>
    </section>
  );
}
