// Room times are school time (Asia/Manila) as "HH:mm", offered every half hour within these hours.
export const DAY_START = "07:00";
export const DAY_END = "21:00";

export const STATUS = {
  awaiting_professor: { label: "Waiting for professor", tone: "pending" },
  awaiting_custodian: { label: "Waiting for Lab Custodian", tone: "validated" },
  approved: { label: "Approved", tone: "approved" },
  rejected: { label: "Rejected", tone: "rejected" },
  cancelled: { label: "Cancelled", tone: "" },
  expired: { label: "Not decided in time", tone: "" },
};

export const isWaiting = (request) => ["awaiting_professor", "awaiting_custodian"].includes(request.status);
const minutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const clock = (value) => `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
export const overlap = (a, b) => a.start < b.end && b.start < a.end;

export function halfHours(from = DAY_START, to = DAY_END) {
  const times = [];
  for (let value = minutes(from); value <= minutes(to); value += 30) times.push(clock(value));
  return times;
}

export function timeLabel(time) {
  const hour = Number(time.slice(0, 2));
  return `${hour % 12 || 12}:${time.slice(3, 5)} ${hour % 24 < 12 ? "AM" : "PM"}`;
}
export const rangeLabel = ({ start, end }) => `${timeLabel(start)} to ${timeLabel(end)}`;
export const dayLabel = (date, options = { weekday: "short", month: "short", day: "numeric", year: "numeric" }) => new Date(`${date}T00:00:00`).toLocaleDateString("en-PH", options);

export function manilaNow(now = new Date()) {
  const [date, time] = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Manila", dateStyle: "short", timeStyle: "short" }).format(now).split(" ");
  return { date, time };
}

// Times nobody can ask for: approved bookings and closures. A closure without hours covers the day.
export const blockedTimes = ({ taken = [], closures = [] } = {}) => [
  ...taken, ...closures.map((closure) => ({ start: closure.start ?? "00:00", end: closure.end ?? "24:00" })),
];

export function startChoices(date, blocked, now = manilaNow()) {
  return halfHours().slice(0, -1).map((value) => ({
    value, disabled: (date === now.date && value <= now.time) || blocked.some((block) => overlap(block, { start: value, end: clock(minutes(value) + 30) })),
  }));
}

// From half an hour after the start up to the next blocked time.
export function endChoices(start, blocked) {
  if (!start) return [];
  const next = blocked.map((block) => block.start).filter((time) => time > start).sort()[0] ?? DAY_END;
  return halfHours().filter((time) => time > start && time <= next);
}

export function joinTimes(times) {
  const joined = [];
  for (const time of [...times].sort((a, b) => a.start.localeCompare(b.start))) {
    const last = joined.at(-1);
    if (last && time.start < last.end) last.end = time.end > last.end ? time.end : last.end;
    else joined.push({ ...time });
  }
  return joined;
}

// Rows of the day schedule (one per half hour), kept inside the hours it shows.
export function scheduleRows({ start, end }) {
  const inside = (value) => Math.min(Math.max(value, minutes(DAY_START)), minutes(DAY_END));
  const first = Math.floor((inside(minutes(start)) - minutes(DAY_START)) / 30);
  const last = Math.ceil((inside(minutes(end)) - minutes(DAY_START)) / 30);
  return last > first ? { from: first + 1, to: last + 1 } : null;
}

// What the Lab Custodian should know before approving.
export function clashNote(request, all) {
  const same = all.filter((other) => other.id !== request.id && other.roomId === request.roomId && other.date === request.date && overlap(other, request));
  if (same.some((other) => other.status === "approved")) return "This room is already reserved during this time.";
  return same.some(isWaiting) ? "Another request asks for this room during this time. Only one can be approved." : "";
}

export function groupRooms(rooms, departmentId) {
  const groups = new Map();
  for (const room of rooms) {
    const name = room.departmentName ?? "Shared rooms";
    if (!groups.has(name)) groups.set(name, { name, own: departmentId != null && String(room.departmentId) === String(departmentId), rooms: [] });
    groups.get(name).rooms.push(room);
  }
  return [...groups.values()].sort((a, b) => b.own - a.own);
}
