import { useState } from "react";
import { useAuth } from "../auth/useAuth";
import { authenticatedFetch } from "../lib/api";
import { studentIdError } from "../utils/studentId";
import "./Login.css";

export default function StudentIdSetup() {
  const { user, refreshProfile, signOut } = useAuth();
  const [studentId, setStudentId] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function handleSubmit(event) {
    event.preventDefault();
    const value = studentId.trim();
    const invalid = studentIdError(value);
    if (invalid) return setError(invalid);
    if (value.toLowerCase() !== confirmation.trim().toLowerCase()) {
      return setError("The two student IDs do not match.");
    }
    setSaving(true);
    setError("");
    try {
      const response = await authenticatedFetch("/api/profile/student-id", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ studentId: value }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok && body.error !== "STUDENT_ID_ALREADY_SET") {
        throw new Error(body.message || "Unable to save your student ID. Please try again.");
      }
      // The portal opens by itself once the profile holds a real ID.
      await refreshProfile();
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="login-page">
      <div className="login-card">
        <div className="login-brand">CTHM Stockroom</div>
        <h1>Enter your student ID</h1>
        <form className="password-form" onSubmit={handleSubmit} noValidate>
          <p>
            You are signed in as {user?.email}. Your student ID will be saved to this account and shown
            on every borrowing request. Only an administrator can change it later.
          </p>
          <label htmlFor="student-id">Student ID</label>
          <input id="student-id" autoComplete="off" required maxLength={30} placeholder="e.g. 2021-00123"
            value={studentId} onChange={(event) => setStudentId(event.target.value)} />
          <label htmlFor="confirm-student-id">Type it again</label>
          <input id="confirm-student-id" autoComplete="off" required maxLength={30}
            value={confirmation} onChange={(event) => setConfirmation(event.target.value)} />
          {error && <div className="login-error" role="alert">{error}</div>}
          <button type="submit" disabled={saving}>{saving ? "Saving..." : "Save and continue"}</button>
          <button type="button" className="student-id-signout" disabled={saving} onClick={signOut}>Sign out</button>
        </form>
      </div>
    </main>
  );
}
