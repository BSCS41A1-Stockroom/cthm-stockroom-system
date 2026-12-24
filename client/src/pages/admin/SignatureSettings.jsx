import { useEffect, useRef, useState } from "react";
import { FaUpload } from "react-icons/fa";
import { authenticatedFetch } from "../../lib/api";
import { useAuth } from "../../auth/useAuth";
import { prepareSignature } from "../../utils/signatureCheck";

const MAX_BYTES = 262144; // The server refuses anything larger; bigger files are shrunk to fit.
const MAX_FILE_BYTES = 25 * 1024 * 1024;

// Department heads have no signing step since migration 038 (final approval is the Custodian Head's),
// so this serves students, professors, custodians and the Custodian Head only.
const ROLES = {
    student: { endpoint: "/api/authorizations/student-signature", use: "Added to each borrowing request you submit." },
    admin: { endpoint: "/api/authorizations/admin-signature", use: "Added when you give final approval to a request." },
    staff: { endpoint: "/api/authorizations/custodian-signature", use: "Added when you verify requests, release items and receive returns." },
    professor: { endpoint: "/api/authorizations/signature", use: "Added when you authorize a borrowing request." },
};

export default function SignatureSettings() {
    const { profile } = useAuth();
    const { endpoint, use } = ROLES[profile?.role] || ROLES.professor;
    const [saved, setSaved] = useState("");
    const [picked, setPicked] = useState("");
    const [loading, setLoading] = useState(true);
    const [message, setMessage] = useState(null);
    const [saving, setSaving] = useState(false);
    const [dragging, setDragging] = useState(false);
    const fileInput = useRef(null);
    const latestPick = useRef(0);
    const image = picked || saved;

    useEffect(() => {
        let active = true;
        authenticatedFetch(endpoint)
            .then(async (response) => {
                const result = await response.json();
                if (!response.ok) throw new Error(result.message || "Unable to load your signature.");
                if (active) setSaved(result.image || "");
            })
            .catch((error) => { if (active) setMessage({ error: true, text: error.message || "Unable to load your signature." }); })
            .finally(() => { if (active) setLoading(false); });
        return () => { active = false; };
    }, [endpoint]);

    const choose = async (file) => {
        if (!file || saving) return;
        if (file.size > MAX_FILE_BYTES) {
            setMessage({ error: true, text: "That file is too large. Choose an image under 25 MB." });
            return;
        }
        const pick = ++latestPick.current;
        let result;
        try { result = await prepareSignature(file, MAX_BYTES); }
        catch { result = { ok: false, reason: "Unable to open that file. Choose a PNG or JPEG image." }; }
        if (pick !== latestPick.current) return;
        if (!result.ok) { setMessage({ error: true, text: result.reason }); return; }
        setPicked(result.source);
        setMessage(null);
    };

    const save = async () => {
        setSaving(true);
        setMessage(null);
        try {
            const response = await authenticatedFetch(endpoint, {
                method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ image: picked }),
            });
            const result = await response.json();
            if (!response.ok) throw new Error(result.message || "Unable to save signature.");
            setSaved(picked);
            setPicked("");
            setMessage({ text: "Signature saved." });
        } catch (error) {
            setMessage({ error: true, text: error.message || "Unable to save signature." });
        } finally { setSaving(false); }
    };

    const drop = (event) => {
        event.preventDefault();
        setDragging(false);
        choose(event.dataTransfer.files?.[0]);
    };

    const status = loading ? "Loading" : picked ? "Not saved yet" : saved ? "Saved" : "Not set";

    return (
        <div className="signature-panel">
            <div
                className={`signature-panel-preview${dragging ? " dragging" : ""}`}
                onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
                onDragLeave={() => setDragging(false)}
                onDrop={drop}
            >
                {image
                    ? <img src={image} alt="Your signature" />
                    : <p>{loading ? "Loading your signature..." : <><strong>No signature yet</strong>Drop an image here or choose a file.</>}</p>}
            </div>

            <div className="signature-panel-side">
                <span className={`signature-panel-status${!picked && saved ? " saved" : picked ? " unsaved" : ""}`}>{status}</span>
                <p className="signature-panel-use">{use} Your name and the date are filled in for you.</p>
                <ul>
                    <li>Dark ink on plain white paper, cropped close</li>
                    <li>A photo, scan or PNG. Large images are resized for you</li>
                    <li>A PNG with a transparent background looks best</li>
                    <li>Only upload your own signature</li>
                </ul>

                <div className="signature-panel-actions">
                    <input ref={fileInput} type="file" accept="image/*" hidden onChange={(event) => { choose(event.target.files?.[0]); event.target.value = ""; }} />
                    {picked && <button type="button" className="primary" onClick={save} disabled={saving}>{saving ? "Saving..." : "Save signature"}</button>}
                    <button type="button" className={image ? "" : "primary"} onClick={() => fileInput.current?.click()} disabled={loading || saving}>
                        <FaUpload aria-hidden="true" /> {picked ? "Choose another" : saved ? "Replace signature" : "Choose image"}
                    </button>
                    {picked && <button type="button" className="quiet" onClick={() => { setPicked(""); setMessage(null); }} disabled={saving}>Discard</button>}
                </div>
                {message && <p className={message.error ? "profile-setting-error" : "profile-setting-success"} role={message.error ? "alert" : "status"}>{message.text}</p>}
            </div>
        </div>
    );
}
