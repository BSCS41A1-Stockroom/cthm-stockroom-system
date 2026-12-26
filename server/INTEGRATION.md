# CSP Database Integration

Task 5 connects borrowing validation, inventory state, requests, and calendar scheduling through PostgreSQL transactions and Supabase Realtime.

## Borrowing transaction lifecycle

| Transition | Inventory effect | Calendar effect |
| --- | --- | --- |
| Create `Pending` | Increase `reserved_quantity` | None |
| `Pending` → `Approved` | Reservation remains | Create linked borrowing event |
| `Approved` → `Borrowed` | Move units from reserved to borrowed | Keep linked event |
| `Borrowed` → `Returned` | Release borrowed units | Keep history event |
| `Pending/Approved` → `Rejected` | Release reserved units | Remove linked event |

Every change locks the request and inventory rows and commits all related changes together. A failed operation rolls back the entire transition.

## Calendar CSP integration

Custodian, Lab Custodian and Admin calendar writes use `/api/calendar/events`. When a laboratory room is selected, the backend builds the scheduling CSP from:

- The selected room and its capacity/features
- Requested date, start time, end time, and duration
- Existing timed events for the same room/date

Conflicting events return HTTP `422` and are not written. General events without a room are persisted without a room-conflict constraint.

## Room reservations and the Lab Custodian (migration 055)

Apply `migrations/055_room_reservations.sql` **before** deploying the server code that uses it. It adds the `lab_custodian` role (a department is required), the `room_reservations` table and `calendar_events.room_reservation_id`. It is safe to run again and changes no existing records.

| Status | Who decides next | Calendar effect |
| --- | --- | --- |
| `awaiting_professor` (students only) | The professor the student chose | None |
| `awaiting_custodian` | Lab Custodian of the room's department, or the Custodian Head (`admin`) | None |
| `approved` | Requester, Lab Custodian or Custodian Head may cancel until it ends | One linked event, titled "Reserved: room name" |
| `rejected`, `cancelled` | Nobody | Linked event removed |

A waiting request whose start time has passed is reported as `expired`. That is worked out when it is read and is not stored.

- API: `/api/room-reservations` (`GET /`, `GET /options`, `GET /availability`, `POST /`, `POST /:id/professor-decision`, `POST /:id/decision`, `POST /:id/cancel`).
- Requests and approvals use the same room and date lock as calendar events (`validateRoomSchedule`), so a room cannot be booked twice.
- The browser cannot read `room_reservations`; only the server can. Calendar titles carry no names, because every account can read room events.
- Linked events cannot be changed in the calendar. Professors no longer write calendar events; they send a request.
- A new closure notifies everyone with an approved reservation inside it. It does not cancel them.
- `/api/borrowings` and `/api/accountability` name the roles they serve. Add a new role there on purpose, or it gets nothing.

## Realtime tables

The migration adds these tables to `supabase_realtime`:

- `inventory`
- `borrow_requests`
- `borrow_request_items`
- `calendar_events`
- `laboratory_rooms`

Student borrowing, admin inventory, admin requests, and both calendars subscribe to the relevant table changes and refresh automatically.

## Migration

The idempotent migration is `migrations/001_csp_database_integration.sql`. It creates:

- `inventory.reserved_quantity`
- `inventory.borrowed_quantity`
- `borrow_requests.updated_at`
- `laboratory_rooms`
- `calendar_events`
- Supporting checks, indexes, a default Kitchen Laboratory room, and Realtime publication membership

It also rebuilds reservation counters from existing active request records.

## APIs

- `POST /api/borrowings` — validate, reserve, and create
- `POST /api/borrowings/validate` — validate without writing
- `PATCH /api/borrowings/:id/status` — transactional lifecycle transition

Borrowing creation also rejects active duplicate requests, overlapping
same-student borrowing periods, and insufficient inventory with HTTP `422`.
Apply `migrations/002_borrowing_conflict_detection.sql` to add the supporting
student schedule index.
- `GET /api/calendar/events`
- `POST /api/calendar/events`
- `PUT /api/calendar/events/:id`
- `DELETE /api/calendar/events/:id`
- `GET /api/calendar/rooms`
