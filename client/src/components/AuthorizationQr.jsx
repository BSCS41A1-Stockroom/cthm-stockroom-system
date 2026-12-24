import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { FaCheck, FaCopy } from "react-icons/fa";

export default function AuthorizationQr({ token, professorName }) {
  const [src, setSrc] = useState("");
  const [copyState, setCopyState] = useState("idle");
  const url = token ? `${window.location.origin}/authorize/${token}` : "";

  useEffect(() => {
    if (!url) return;
    QRCode.toDataURL(url, { width: 400, margin: 2, errorCorrectionLevel: "M" }).then(setSrc);
  }, [url]);

  useEffect(() => {
    if (copyState !== "copied") return undefined;
    const timer = window.setTimeout(() => setCopyState("idle"), 2500);
    return () => window.clearTimeout(timer);
  }, [copyState]);

  if (!token) return null;

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(url);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  }

  return (
    <section className="authorization-qr" aria-labelledby="authorization-qr-title">
      {src && <img src={src} alt="Professor authorization QR code" />}
      <div className="authorization-qr-copy">
        <span className="authorization-qr-step">Next step</span>
        <h3 id="authorization-qr-title">Ask {professorName || "your professor"} to authorize</h3>
        <p>Show this QR code or send the link. They need to sign in to review your request.</p>
        <button type="button" onClick={copyLink} aria-live="polite">
          {copyState === "copied" ? <FaCheck aria-hidden="true" /> : <FaCopy aria-hidden="true" />}
          {copyState === "copied" ? "Link copied" : "Copy link"}
        </button>
        {copyState === "failed" && (
          <label className="authorization-qr-manual">Copy this link yourself:
            <input readOnly value={url} onFocus={(event) => event.target.select()} />
          </label>
        )}
      </div>
    </section>
  );
}
