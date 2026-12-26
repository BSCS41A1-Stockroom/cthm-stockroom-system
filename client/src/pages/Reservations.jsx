import { useState } from "react";
import { FaPlus } from "react-icons/fa";
import "../styles/reservations.css";
import { useAuth } from "../auth/useAuth";
import { useFeedback } from "../components/common/feedbackContext";
import ReservationForm from "../components/reservations/ReservationForm";
import ReservationList from "../components/reservations/ReservationList";
import useReservations from "../hooks/useReservations";

export default function Reservations() {
  const { profile } = useAuth();
  const { toast } = useFeedback();
  const professor = profile?.role === "professor";
  const { reservations, state, reload, busyId, approve, reject, cancel } = useReservations();
  const [asking, setAsking] = useState(false);
  const mine = reservations.filter((request) => request.mine);
  const waiting = reservations.filter((request) => !request.mine && request.canDecide);
  const reviewed = reservations.filter((request) => !request.mine && !request.canDecide);
  const loaded = state === "ready" || state === "stale";

  function sent() {
    setAsking(false);
    toast(professor ? "Request sent to the Lab Custodian." : "Request sent to your professor.", "success");
    reload();
  }

  return (
    <div className="reservations-page">
      <header className="page-head">
        <div>
          <h1>Room Reservations</h1>
          <p>{professor ? "Request a room and review the requests of your students. The Lab Custodian makes the final decision." : "Request a laboratory or function room. Your professor reviews it first, then the Lab Custodian."}</p>
        </div>
        {!asking && <div className="page-head-actions"><button type="button" className="ui-button primary" onClick={() => setAsking(true)}><FaPlus aria-hidden="true" /> Request a room</button></div>}
      </header>

      {asking && <ReservationForm onSent={sent} onClose={() => setAsking(false)} />}
      {state === "stale" && <p className="reservation-note" role="alert">The newest changes could not be loaded. Check your connection.</p>}

      {professor && <section className="panel" aria-labelledby="student-rooms-title">
        <div className="panel-head"><h2 id="student-rooms-title">Student requests to review</h2></div>
        {loaded && !waiting.length && <p className="panel-empty">No student requests are waiting for you.</p>}
        {state === "loading" && <p className="panel-empty">Loading requests...</p>}
        {state === "error" && <p className="panel-empty" role="alert">The requests could not be loaded. <button type="button" className="ui-button" onClick={reload}>Try again</button></p>}
        <ReservationList items={waiting} showRequester busyId={busyId} onApprove={approve} onReject={reject} />
      </section>}

      <section className="panel" aria-labelledby="my-rooms-title">
        <div className="panel-head"><h2 id="my-rooms-title">Your room requests</h2></div>
        {loaded && !mine.length && <p className="panel-empty">You have not requested a room yet.</p>}
        {state === "loading" && <p className="panel-empty">Loading your requests...</p>}
        {state === "error" && <p className="panel-empty" role="alert">Your requests could not be loaded. {!professor && <button type="button" className="ui-button" onClick={reload}>Try again</button>}</p>}
        <ReservationList items={mine} busyId={busyId} onCancel={cancel} />
      </section>

      {professor && reviewed.length > 0 && <section className="panel" aria-labelledby="reviewed-rooms-title">
        <div className="panel-head"><h2 id="reviewed-rooms-title">Student requests already reviewed or closed</h2></div>
        <ReservationList items={reviewed} showRequester />
      </section>}
    </div>
  );
}
