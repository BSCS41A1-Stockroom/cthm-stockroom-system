// The last answer of each list, so a page opened again shows it at once while it asks for the newest one.
// Kept in this tab's memory only: nothing is written to the device, and a refresh starts empty.
// Pages where people act on stock numbers or edit accounts (Borrow Items stock, Inventory, Users, Scan QR) do not use it.
const MAX_AGE_MS = 5 * 60 * 1000;
const MAX_COPIES = 40;

const copies = new Map();
let round = 0;
let owner = null;

export function recall(path, now = Date.now()) {
  const copy = copies.get(path);
  return copy && now - copy.savedAt < MAX_AGE_MS ? copy.value : null;
}

// Call before asking the server; pass the answer to the returned function.
// An answer that was asked for before a save or a change of account is not kept.
export function startKeeping() {
  const started = round;
  return (path, value, now = Date.now()) => {
    if (started !== round) return;
    copies.delete(path);
    copies.set(path, { value, savedAt: now });
    if (copies.size > MAX_COPIES) copies.delete(copies.keys().next().value);
  };
}

export function clearPageCache() {
  round += 1;
  copies.clear();
}

// A copy belongs to one account with one role and department.
export function setCacheOwner(profile) {
  const next = profile ? [profile.user_id, profile.role, profile.department_id].join("|") : null;
  if (next === owner) return;
  owner = next;
  clearPageCache();
}
