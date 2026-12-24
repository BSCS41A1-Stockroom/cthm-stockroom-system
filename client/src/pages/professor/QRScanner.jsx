import { useCallback, useEffect, useRef, useState } from "react";
import { FaRedo } from "react-icons/fa";
import { useNavigate } from "react-router-dom";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function authorizationToken(value) {
  const input = String(value || "").trim();
  if (UUID.test(input)) return input;
  try {
    const url = new URL(input, window.location.origin);
    const match = url.pathname.match(/^\/authorize\/([^/]+)\/?$/);
    return match && UUID.test(match[1]) ? match[1] : null;
  } catch { return null; }
}

const cameraMessage = (error) => {
  const text = error?.message || String(error || "");
  if (error?.name === "NotAllowedError" || /permission|denied/i.test(text)) return "Camera access is blocked. Allow the camera for this site in your browser, then try again.";
  if (error?.name === "NotFoundError" || /not found|no camera|requested device/i.test(text)) return "No camera was found on this device.";
  return "The camera could not start. Close other apps that use it, then try again.";
};

export default function QRScanner() {
  const navigate = useNavigate();
  const scanner = useRef(null);
  const handled = useRef(false);
  const [code, setCode] = useState("");
  const [codeError, setCodeError] = useState("");
  const [scanError, setScanError] = useState("");
  const [cameraError, setCameraError] = useState("");
  const [ready, setReady] = useState(false);
  const [cameraAttempt, setCameraAttempt] = useState(0);

  const openReview = useCallback((value) => {
    const token = authorizationToken(value);
    if (!token) return false;
    if (!handled.current) {
      handled.current = true;
      navigate(`/authorize/${token}`);
    }
    return true;
  }, [navigate]);

  useEffect(() => {
    let cancelled = false;
    handled.current = false;
    (async () => {
      try {
        const { Html5Qrcode } = await import("html5-qrcode");
        if (cancelled) return;
        const instance = new Html5Qrcode("professor-authorization-reader");
        scanner.current = instance;
        await instance.start({ facingMode: "environment" }, { fps: 10, qrbox: { width: 240, height: 240 } }, (value) => {
          if (!openReview(value)) setScanError("That QR code is not a borrowing request. Ask the student to open the request and show its QR code.");
        }, () => {});
        if (!cancelled) setReady(true);
      } catch (error) {
        if (!cancelled) setCameraError(cameraMessage(error));
      }
    })();
    return () => {
      cancelled = true;
      const activeScanner = scanner.current;
      scanner.current = null;
      if (activeScanner?.isScanning) activeScanner.stop().catch(() => {}).finally(() => activeScanner.clear());
      else activeScanner?.clear?.();
    };
  }, [openReview, cameraAttempt]);

  const retryCamera = () => {
    setCameraError("");
    setScanError("");
    setReady(false);
    setCameraAttempt((attempt) => attempt + 1);
  };

  const submitCode = (event) => {
    event.preventDefault();
    setCodeError(openReview(code) ? "" : "That link does not open a borrowing request. Copy the whole link and try again.");
  };

  return <div className="request-scanner">
    <header className="page-head"><div><h1>Scan a request</h1><p>Scan the QR code on a student's borrowing request to review it.</p></div></header>
    <div className="request-scanner-grid">
      <section className="panel" aria-labelledby="scanner-camera-title">
        <div className="panel-head"><h2 id="scanner-camera-title">Camera</h2></div>
        <div className="request-scanner-view">
          <div id="professor-authorization-reader" className="request-scanner-reader" />
          {cameraError
            ? <div className="request-scanner-message" role="alert"><strong>Camera not available</strong><p>{cameraError}</p><button type="button" className="ui-button" onClick={retryCamera}><FaRedo aria-hidden="true" /> Try again</button></div>
            : !ready && <div className="request-scanner-message" role="status"><p>Starting the camera...</p></div>}
        </div>
        {cameraError && <p className="request-scanner-hint">No camera on this computer? Scan the request QR with your phone&apos;s camera app and sign in there.</p>}
        {ready && !cameraError && <p className={`request-scanner-hint${scanError ? " error" : ""}`} role="status">{scanError || "Hold the QR code inside the frame. The request opens by itself."}</p>}
      </section>

      <section className="panel" aria-labelledby="scanner-link-title">
        <div className="panel-head"><h2 id="scanner-link-title">Have a link instead?</h2></div>
        <form className="request-scanner-form" onSubmit={submitCode}>
          <label htmlFor="professor-authorization-code">Request link</label>
          <input id="professor-authorization-code" value={code} onChange={(event) => { setCode(event.target.value); setCodeError(""); }} placeholder="Paste the link the student sent you" autoComplete="off" aria-invalid={Boolean(codeError)} />
          {codeError && <p className="field-error" role="alert">{codeError}</p>}
          <button type="submit" className="ui-button primary" disabled={!code.trim()}>Open request</button>
        </form>
        <p className="request-scanner-note"><strong>Opening a request does not sign it.</strong> You see the full form first and choose whether to authorize it.</p>
      </section>
    </div>
  </div>;
}
