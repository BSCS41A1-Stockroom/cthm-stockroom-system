// Keep in step with server/utils/studentId.js, which has the final say.
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// True when the account still holds the email (or account id) saved in place of a student ID.
export function needsStudentId(profile) {
  if (profile?.role !== "student") return false;
  const text = String(profile.student_id ?? "").trim();
  return !text || text.includes("@") || UUID.test(text);
}

export function studentIdError(value) {
  const text = String(value ?? "").trim();
  if (!text) return "Enter your student ID.";
  if (text.includes("@")) return "Enter the student ID number, not an email address.";
  if (UUID.test(text) || !/^[A-Za-z0-9][A-Za-z0-9-]{2,29}$/.test(text) || !/\d/.test(text)) {
    return "Enter a valid student ID: 3 to 30 letters, numbers or dashes, for example 2021-00123.";
  }
  return "";
}
