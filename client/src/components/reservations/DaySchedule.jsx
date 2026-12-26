import { halfHours, joinTimes, rangeLabel, scheduleRows, timeLabel } from "../../utils/roomReservations";

const HOURS = halfHours().filter((time) => time.endsWith("00"));

function Block({ time, kind, label }) {
  const rows = scheduleRows(time);
  if (!rows) return null;
  return <li className={`day-block day-${kind}`} style={{ gridRow: `${rows.from} / ${rows.to}` }}><strong>{label}</strong><span>{rangeLabel(time)}</span></li>;
}

export default function DaySchedule({ availability, chosen }) {
  const { taken, requested, closures } = availability;
  const free = !taken.length && !requested.length && !closures.length;
  return (
    <>
      {free && <p className="day-free">Nobody has asked for this room on this day.</p>}
      <div className="day-schedule">
        <ol className="day-hours" aria-hidden="true">{HOURS.map((time, index) => <li key={time} style={{ gridRow: index * 2 + 1 }}>{timeLabel(time).replace(":00", "")}</li>)}</ol>
        <ul className="day-blocks" aria-label="Times already asked for">
          {joinTimes(requested).map((time) => <Block key={`r${time.start}`} time={time} kind="requested" label="Requested" />)}
          {taken.map((time) => <Block key={`t${time.start}`} time={time} kind="taken" label="Reserved" />)}
          {closures.map((closure, index) => <Block key={`c${index}`} time={{ start: closure.start ?? "07:00", end: closure.end ?? "21:00" }} kind="closed" label={`Closed: ${closure.title}`} />)}
          {chosen && <Block time={chosen} kind="chosen" label="Your request" />}
        </ul>
      </div>
    </>
  );
}
