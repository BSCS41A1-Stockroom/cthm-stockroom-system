import { dayLabel, rangeLabel, STATUS } from "../../utils/roomReservations";

// One list for every account type. noteFor adds a warning line; onApprove and onReject are only given where people decide.
export default function ReservationList({ items, showRequester, busyId, noteFor, onApprove, onReject, onCancel }) {
  return (
    <ul className="reservation-list">
      {items.map((request) => {
        const status = STATUS[request.status];
        const note = noteFor?.(request);
        const busy = busyId === request.id;
        const about = `${request.roomName}, ${dayLabel(request.date)}`;
        return (
          <li key={request.id}>
            <div className="reservation-what">
              <h3>{request.roomName}</h3>
              <span className={`status-badge ${status.tone}`}>{status.label}</span>
              <p className="reservation-when">{dayLabel(request.date)}, {rangeLabel(request)}</p>
              <p>{request.purpose}</p>
              <dl>
                {showRequester && <div><dt>Requested by</dt><dd>{request.requesterName}{request.studentId ? `, ${request.studentId}` : ""}</dd></div>}
                <div><dt>People</dt><dd>{request.attendees}</dd></div>
                {request.professorName && <div><dt>Professor</dt><dd>{request.professorName}</dd></div>}
                {request.decidedByName && request.status !== "awaiting_custodian" && <div><dt>Decided by</dt><dd>{request.decidedByName}</dd></div>}
              </dl>
              {request.reason && <p className="reservation-reason"><strong>Reason:</strong> {request.reason}</p>}
              {note && <p className="reservation-note">{note}</p>}
            </div>
            <div className="reservation-actions">
              {request.canDecide && onReject && <button type="button" className="ui-button" disabled={busy} onClick={() => onReject(request)} aria-label={`Reject ${about}`}>Reject</button>}
              {request.canDecide && onApprove && <button type="button" className="ui-button primary" disabled={busy} onClick={() => onApprove(request)} aria-label={`Approve ${about}`}>Approve</button>}
              {request.canCancel && onCancel && <button type="button" className="ui-button" disabled={busy} onClick={() => onCancel(request)} aria-label={`Cancel ${about}`}>Cancel</button>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
