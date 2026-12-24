import { useCallback, useEffect, useState } from "react";
import QRCode from "qrcode";
import { FaDownload } from "react-icons/fa";
import { authenticatedFetch } from "../../lib/api";
import { useAuth } from "../../auth/useAuth";

async function fetchAccountQr() {
  const response = await authenticatedFetch("/api/qr/me");
  const account = await response.json();

  if (!response.ok) {
    throw new Error(
      account.message || "Unable to load your QR code."
    );
  }

  if (!account.token) {
    throw new Error("No QR token was returned.");
  }

  const image = await QRCode.toDataURL(account.token, {
    width: 360,
    margin: 2,
    errorCorrectionLevel: "M",
  });

  return { image, account };
}

// Shown inside the student's profile page.
export default function AccountQr() {
  const { profile } = useAuth();

  const [qrData, setQrData] = useState("");
  const [account, setAccount] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  // loading starts as true, so only a retry has to set it.
  const loadQr = useCallback(() => {
    fetchAccountQr()
      .then(({ image, account: loadedAccount }) => {
        setQrData(image);
        setAccount(loadedAccount);
      })
      .catch((err) => {
        console.error("QR load error:", err);
        setError(
          err.message ||
            "Unable to load your QR code. Please try again."
        );
      })
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    loadQr();
  }, [loadQr]);

  const retry = () => {
    setLoading(true);
    setError("");
    loadQr();
  };

  const accountName = account?.full_name || account?.name || profile?.full_name || "Student";
  const studentId = account?.student_id || account?.studentId || profile?.student_id || "";
  const status = String(account?.status || "active").replaceAll("_", " ");

  const handleDownload = () => {
    if (!qrData) return;

    const link = document.createElement("a");
    link.href = qrData;
    link.download = `student-qr-${studentId || "account"}.png`;
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  if (loading) {
    return <div className="panel account-qr-state" role="status">Loading your QR code…</div>;
  }

  if (error) {
    return (
      <div className="panel account-qr-state" role="alert">
        <p>{error}</p>
        <button type="button" className="ui-button" onClick={retry}>Try again</button>
      </div>
    );
  }

  return (
    <div className="panel account-qr">
      <div className="account-qr-image">
        <img src={qrData} alt="Student identification QR code" />
      </div>
      <div className="account-qr-details">
        <dl>
          <div><dt>Name</dt><dd>{accountName}</dd></div>
          <div><dt>Student ID</dt><dd>{studentId || "Not set"}</dd></div>
          <div><dt>Status</dt><dd className="account-qr-status">{status}</dd></div>
        </dl>
        <p>Show it only to stockroom staff, and don&apos;t send it to anyone else. It does not contain your password.</p>
        <button type="button" className="ui-button primary" onClick={handleDownload}>
          <FaDownload aria-hidden="true" /> Download QR code
        </button>
      </div>
    </div>
  );
}
