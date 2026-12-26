import { useCallback, useEffect, useState } from "react";
import { useFeedback } from "../components/common/feedbackContext";
import { authenticatedFetch } from "../lib/api";
import { recall, startKeeping } from "../lib/pageCache";
import { dayLabel, rangeLabel } from "../utils/roomReservations";

const PATH = "/api/room-reservations";
const describe = (request) => `${request.roomName}, ${dayLabel(request.date)}, ${rangeLabel(request)}`;

export async function sendReservation(path, body) {
  const response = await authenticatedFetch(`${PATH}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(result.message || "The request could not be sent. Try again."), { reasons: result.reasons });
  return result.reservation;
}

export default function useReservations() {
  const { toast, confirm, prompt } = useFeedback();
  const [reservations, setReservations] = useState(() => recall(PATH) ?? []);
  const [state, setState] = useState(() => (recall(PATH) ? "ready" : "loading"));
  const [busyId, setBusyId] = useState(null);

  const reload = useCallback(async () => {
    const keep = startKeeping();
    try {
      const response = await authenticatedFetch(PATH);
      const body = await response.json();
      if (!response.ok) throw new Error(body.message);
      keep(PATH, body.reservations);
      setReservations(body.reservations);
      setState("ready");
    } catch {
      setState((current) => (current === "ready" ? "stale" : "error"));
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(reload, 0);
    window.addEventListener("focus", reload);
    return () => { window.clearTimeout(timer); window.removeEventListener("focus", reload); };
  }, [reload]);

  async function send(request, path, body, done) {
    setBusyId(request.id);
    try {
      await sendReservation(`/${request.id}/${path}`, body);
      toast(done, "success");
    } catch (error) {
      toast(error.message, "error");
    } finally {
      await reload();
      setBusyId(null);
    }
  }

  async function askReason(title, confirmLabel, message) {
    const labels = { title, confirmLabel, dismissLabel: "Go back" };
    let reason = await prompt(message, labels);
    while (reason && reason.length < 5) reason = await prompt(`${message}\n\nWrite at least 5 characters.`, { ...labels, initialValue: reason });
    return reason?.slice(0, 500);
  }

  const decisionPath = (request) => (request.status === "awaiting_professor" ? "professor-decision" : "decision");

  async function approve(request) {
    const next = request.status === "awaiting_professor" ? "It goes to the Lab Custodian next." : "It will appear on the calendar.";
    if (await confirm(`${describe(request)}\nFor ${request.requesterName}. ${next}`, { title: "Approve this room request?", confirmLabel: "Approve" })) {
      await send(request, decisionPath(request), { decision: "approve" }, "Room request approved.");
    }
  }

  async function reject(request) {
    const reason = await askReason("Reject this room request?", "Reject", `${describe(request)}\nWrite the reason. ${request.requesterName} will see it.`);
    if (reason) await send(request, decisionPath(request), { decision: "reject", reason }, "Room request rejected.");
  }

  async function cancel(request) {
    if (request.mine) {
      if (await confirm(describe(request), { title: request.status === "approved" ? "Cancel this reservation?" : "Cancel this request?", confirmLabel: request.status === "approved" ? "Cancel reservation" : "Cancel request", dismissLabel: "Go back", danger: true })) await send(request, "cancel", {}, "Cancelled.");
      return;
    }
    const reason = await askReason("Cancel this reservation?", "Cancel reservation", `${describe(request)}\nWrite the reason. ${request.requesterName} will see it.`);
    if (reason) await send(request, "cancel", { reason }, "Reservation cancelled.");
  }

  return { reservations, state, reload, busyId, approve, reject, cancel };
}
