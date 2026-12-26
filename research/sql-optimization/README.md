# SQL optimization: implementation and benchmark log

## Round 24 — December 27, 2026: remembering pages (caching)

**Problem:** going back to a page loaded the same lists again, and Home and My Requests asked for the same list separately.

**Change:** `client/src/lib/pageCache.js` keeps the last answer of each list in the tab's memory. A page shows it at once and still asks the server for the newest one.

Rules: never used after 5 minutes; cleared by any save (`authenticatedFetch` with a method other than GET) and when the account, role or department changes; nothing is written to the device. Borrow Items stock, Inventory, Users, Activity Logs and the QR scanner always load fresh.

Also: Borrow Items asks for stock and rooms at the same time instead of one after the other, a stock change no longer replaces the form with a loading screen, and Student Home reads only the inventory columns it adds up.

Time from the tap until the list is on the screen (median of 10 runs, emulated slow phone):

| Tap | Original, US | Round 23, US | Round 24, US | Speedup over round 23 (95% range) | Round 23, Singapore (estimate) | Round 24, Singapore (estimate) |
| --- | --- | --- | --- | --- | --- | --- |
| Home to My Requests, first tap | 1.41 s | 1.18 s | 0.16 s | 7.1× (6.4–7.7) | 0.42 s | 0.18 s |
| Back to Home | 1.52 s | 1.04 s | 0.05 s | 19.5× (18.2–24.0) | 0.34 s | 0.05 s |
| Home to Borrow Items, first tap | 1.88 s | 1.67 s | 1.67 s | no clear gain | 0.61 s | 0.46 s |
| Borrow Items again | 1.86 s | 1.39 s | 0.27 s | 5.1× (4.9–5.3) | 0.48 s | 0.31 s |
| Professor: Dashboard to Pending Requests, first tap | 1.34 s | 1.14 s | 0.10 s | 11.6× (9.2–12.2) | 0.37 s | 0.10 s |
| Professor: back to Dashboard | 1.53 s | 1.07 s | 0.04 s | 25.4× (23.6–29.4) | 0.35 s | 0.04 s |
| Staff: Dashboard to Borrow Requests, first tap | 1.66 s | 1.44 s | 1.44 s | no clear gain | 0.45 s | 0.46 s |
| Staff: Borrow Requests again | 1.58 s | 1.09 s | 0.06 s | 18.2× (17.6–18.9) | 0.35 s | 0.06 s |
| Staff: back to Dashboard | 2.39 s | 1.88 s | 0.07 s | 28.9× (26.9–30.0) | 0.27 s | 0.06 s |

Caches already in place before this round: hashed files for a year, browser permission checks for 2 hours, and `304 Not Modified` answers from the API when a list has not changed.

**Checks:** 54 screens against round 23 (52 identical, 2 with 1 and 7 pixels), caching rules 11/11, menu and form behaviour 17/17, website tests 52, lint and build. Server code did not change. **Not deployed.**

A new page that shows a list can use `recall` and `startKeeping`; do not use them for numbers people act on.

## Rounds 17 to 23 — December 27, 2026: distance, fewer trips and lighter pages

Full explanation, calculations, script to read aloud and panel questions: `LMO-Final-Speed-Report-2026-12-27.docx`. Every run: `LMO-Final-Speed-Data-2026-12-27.xlsx`.

**Main finding:** the API ran in the United States (`iad1`) and the database is in Singapore. One question between them took 217 ms on the live site (30 paired read-only requests: 495 ms with one question, 278 ms with none). The queries themselves average under 5 ms. `waiting time = trips × time per trip` predicts 21 page requests at 18.2 s; measured 19.3 s.

| Round | Change | Files |
| --- | --- | --- |
| 17 | Page files start downloading with the main file; a returning user's page opens with the remembered account while it is checked again; hashed files are cached for a year | `client/vite.config.js`, `src/routes/pageFiles.js`, `src/auth/rememberedProfile.js`, `client/vercel.json` |
| 18 | API runs in Singapore (`sin1`) after the next deployment; browser permission checks remembered for 2 hours | `server/vercel.json`, `server/app.js` |
| 19 | Sign-in token verified on the server; session, account and profile read in one question. 84 trips became 63 over 21 requests | `server/middleware/auth.js` |
| 20 | Form library loaded only when a form is made. Start-up 306 ms to 284 ms | `server/generateBorrowerForm.js` |
| 21 | Dashboard bar chart drawn by our own code; `recharts` removed | `src/components/admin/Dashboard/` |
| 22 | One stylesheet per account type, made at build time. Sign-in page styles 59 KB to 8 KB compressed | `client/scripts/portalStyles.js`, `src/styles/portalStyles.js` |
| 23 | Student home and styles fetched while the visitor is on the sign-in page | `src/routes/AppRoutes.jsx` |

**First visit, website alone** (no server time, nothing estimated; median of 10 runs):

| Page | Before | After | Speedup (95% range) |
| --- | --- | --- | --- |
| Sign-in page | 2.43 s | 1.46 s | 1.7× (1.6–1.7) |
| Student home | 2.81 s | 2.00 s | 1.4× (1.4–1.5) |
| Student borrowing form | 3.49 s | 2.67 s | 1.3× (1.3–1.4) |
| Professor dashboard | 3.06 s | 2.14 s | 1.4× (1.3–1.5) |
| Staff requests | 2.79 s | 2.12 s | 1.3× (1.3–1.4) |
| Admin dashboard | 2.98 s | 2.24 s | 1.3× (1.3–1.4) |

**Until the page is complete, server time included:**

| Situation | Today | New code, API still in the US | New code, API in Singapore (estimate) | Speedup (95% range) |
| --- | --- | --- | --- | --- |
| Student: Home to My Requests | 1.39 s | 1.17 s | 0.40 s | 3.4× (3.2–3.7) |
| Student: Home to Borrow Items | 1.94 s | 1.72 s | 0.53 s | 3.7× (3.6–3.7) |
| Staff: Dashboard to Borrow Requests | 1.69 s | 1.46 s | 0.48 s | 3.5× (3.4–3.6) |
| First visit: Student home | 4.39 s | 3.30 s | 2.39 s | 1.8× (1.7–1.9) |
| First visit: Student borrowing form | 4.60 s | 3.67 s | 2.80 s | 1.6× (1.6–1.7) |
| First visit: Professor dashboard | 4.45 s | 3.39 s | 2.44 s | 1.8× (1.7–1.9) |
| First visit: Staff requests | 4.56 s | 3.47 s | 2.67 s | 1.7× (1.6–1.8) |
| First visit: Admin dashboard | 5.33 s | 4.13 s | 2.42 s | 2.2× (2.2–2.2) |
| Coming back: Sign-in page | 0.53 s | 0.36 s | 0.36 s | 1.5× (1.1–1.5) |
| Coming back: Student home | 2.02 s | 1.46 s | 0.78 s | 2.6× (2.6–2.9) |
| Coming back: Student borrowing form | 2.42 s | 1.84 s | 0.95 s | 2.5× (2.5–2.7) |
| Coming back: Professor dashboard | 2.04 s | 1.51 s | 0.76 s | 2.7× (2.5–2.8) |
| Coming back: Staff requests | 2.09 s | 1.56 s | 0.79 s | 2.7× (2.4–2.9) |
| Coming back: Admin dashboard | 3.24 s | 2.32 s | 0.73 s | 4.5× (4.1–4.6) |
| Student signs in | 2.07 s | 1.94 s | 1.13 s | 1.8× (1.7–1.9) |
| Staff signs in (first time) | 3.23 s | 3.20 s | 1.44 s | 2.2× (2.1–2.4) |

Emulated slow phone in Chrome (1.6 Mbps, 150 ms, processor slowed 4 times). US server time uses the live measurements: 245 ms per request plus 217 ms per trip. Singapore uses 30 ms plus 15 ms per trip, an estimate to be replaced by a live measurement after deployment.

**Correction to round 16:** splitting the pages made signed-in pages ask for their data about 250 ms later, because React holds content back for up to 300 ms after a placeholder. Round 17 removes that wait.

**Checks:**

- Screens compared dot by dot, desktop and phone: 54 compared: 50 identical, 4 with 1 to 11 differing dots
- Screens and dialogs searched for elements that lost a style: 609 states, none found
- Borrower's Form preview and print window: Print window identical; preview differs only in the clock time of the draft number
- Borrowing process, from request to return: 263 of 263 passed
- Student ID sign-in and items without a room: All passed
- Answers of the 21 page requests, old and new server: All identical
- Signing in, coming back, role changes, signing out, deactivation, missing files: 20 of 20 passed
- Menus, updates while a tab is open, form preview: 17 of 17 passed
- Chart drawings, old and new, with animations on: 120 compared: 99 identical, 21 with faint differences of at most 91 dots
- Server unit tests: 259 passed
- Website unit tests, and page errors during the timing runs: 46 passed, no page errors

**Not deployed.** The live site does not have these changes. Staff see the page frame slightly later on their first sign-in, because their styles load after signing in; the finished page still comes sooner. New page addresses must be added to `src/routes/pageFiles.js`.

## Round 16 — December 27, 2026: a smaller first download for the website

No SQL, schema or server code changed. This supports the system; it is not evidence for the query strategy question.

**Why the website:** the live database's own statistics (read-only) put the common page queries under 5 ms on average. A slow phone still spent over two seconds on a first visit, because every page of every account type was one download.

**Change:**
- 22 of the 23 pages load on demand (`client/src/routes/lazyPage.js`, `AppRoutes.jsx`). Sign-in stays in the first download.
- After sign-in, the other pages of that account type are fetched while the browser is idle. This is skipped when data saving is on.
- The Borrower's Form viewer loads when a student opens the preview.
- `client/src/styles/pageStyles.js` lists every page stylesheet in the original order. Add new ones there, or the build stops.
- A tab left open during an update reloads once to get the new version, then shows a message if the page file is still missing.
- The tab icon is `favicon.png` (18 KB) instead of the full logo (719 KB).

| First visit to | Before | After | Less time | Speedup (95% interval) |
| --- | --- | --- | --- | --- |
| Sign-in page | 2.30 s | 1.63 s | 29% | 1.41× (1.39–1.42) |
| Student home | 2.48 s | 2.00 s | 19% | 1.24× (1.24–1.25) |
| Student borrowing form | 2.66 s | 2.21 s | 17% | 1.20× (1.19–1.22) |
| Professor dashboard | 2.51 s | 2.03 s | 19% | 1.24× (1.23–1.25) |
| Staff requests | 2.48 s | 2.04 s | 17% | 1.21× (1.21–1.22) |

Time until the page content is shown, median of 15 runs per version. Emulated slow phone in Chrome: 1.6 Mbps, 150 ms delay, processor slowed 4 times, sample data answered instantly. Compressed page code before the content is shown fell from 250 KB to 137–159 KB. The tab icon is not in these times.

**Same pages:** the built stylesheet is byte for byte the same. Of 54 views (desktop and phone), 51 were pixel-identical and 3 differed by 1–10 pixels, which is rendering noise.

**Tests on 27 Dec:** website `npm test` 34 passed (4 new), lint and build passed, 17 behaviour checks passed (updates, missing files, menus for all five account types, form preview).

**Not tested:** a real phone or mobile network, the live website.

## Round 15 — December 24, 2026: a smaller borrower form in the archive

Follows the round 9 finding that archived forms were 87% of the live database. No SQL, schema or server code changed: only the template `server/templates/LOA-Borrowers-Form.docx`.

**Change:** `tools/slim_form_template.py` removes the six embedded font files the form never uses, and cuts the six it does use (Calibri in four styles, EB Garamond Bold, Arial Narrow) down to Latin letters, accents, punctuation and currency signs, including ₱ and ñ. Characters outside that set use a substitute font. Run the tool again whenever the template is re-saved from Word.

This is not the "only EB Garamond" option measured in round 9. That test was made on a PC with Calibri installed. The browser preview loads Calibri from the form itself, so removing it could change the form on phones and Macs.

| One generated form | Before | After |
| --- | --- | --- |
| File size | 5,021,996 bytes | 778,251 bytes (−84.5%) |
| Stored in PostgreSQL, per row | 5,213,440 bytes | 809,728 bytes (−84.5%) |
| Generating it (median of 9) | about 40 ms | about 16 ms |
| INSERT (median of 30) | 75.4 ms | 12.3 ms |

INSERT and stored size: local PostgreSQL 17.11, alternating order, temporary tables, rolled back. Temporary tables write no WAL, and COMMIT and network time are not included.

**Same form:**
- Word PDF export: 2 pages each, no differing pixels at 150 dpi, same text.
- Browser preview: no differing pixels; it loads exactly the six kept fonts.
- Every other part of the .docx is byte for byte the same (test data with ñ, ₱, curly quotes, ½ and °).

**Tests on 24 Dec:** server `npm test` 244 passed, including new checks on the template's size and fonts; `test:sql:return` 9 passed (Supabase test project).

**Not changed:** the 30 forms already archived. Their stored SHA-256 is used to verify them, so rewriting them would break verification. The saving applies to new forms only.

**Not tested:** a real phone or Mac, the LibreOffice preview route, the live database.

## Round 14 — December 23, 2026: a release's and a return's calendar writes and receipt in fewer statements

A release (`updateBorrowRequestStatus`, status Borrowed) and a return (`processBorrowingReturn`) each wrote their calendar rows and their receipt with its audit entry as separate statements.
- **Release, before:** upsert the borrowing day; upsert the return deadline; insert the claim receipt; (archive the form); write the receipt's audit entry. 4 statements for these writes.
- **Return, before:** insert the return's calendar event; if the return completes the request, delete the deadline; (the return's audit entry and notice, round 13); insert the return receipt; write its audit entry. 4 statements (3 for a partial return).
- **Now:**
  - `server/utils/borrowingCalendar.js` (new): `RELEASE_CALENDAR`, one two-row upsert that keeps the deadline's title and description on a conflict (CASE on `excluded.event_type`); `RETURN_CALENDAR`, the deadline's DELETE in a CTE in front of the INSERT, with the completion as a parameter.
  - `server/utils/transactionReceipt.js`: `createReceiptWithAudit` sends `RECEIPT_WITH_AUDIT`, the unchanged receipt INSERT in a CTE with the audit INSERT reading its id and number; if the receipt already exists it falls back to the original path (SELECT, then `writeAuditLog`).
  - Release and completed return: 4 → 2 statements; partial return: 3 → 2.
- **One audit entry moves:** a release's receipt audit entry is now written with the receipt, before the archived form (the archive reads neither table; rows and order identical).
- **Unchanged:** `createTransactionReceipt` and `writeAuditLog`; the approval's calendar upsert; the originals are kept in `server/benchmarks/receiptTailBaseline.js`. No migration.

**Candidates set aside:**
- Merging the form archive's advisory lock, version read and insert: rejected as unsafe (a statement's snapshot is taken before the lock is granted, so two forms could get the same version).
- Asset inspection reminders: no live serialized assets or inspection notices to check against.

Harness `benchmarks/receiptTail.js` (`npm run benchmark:sql:receipttail`):
- Design: {original, round 14} × {live indexes, + 050–052}, for releases, full returns and partial returns with 1 and 5 items, plus a control (the original in both versions).
- Data: 100,000 synthetic requests; `calendar_events`, `transaction_receipts` (sequence, verification code, immutability trigger), `borrowing_returns` and the return columns have their live definitions (`benchmarks/receiptTailSupport.js`).
- Runs: 30 timed runs and 5 warm-ups per cell, interleaved, on one pooled connection; each run is BEGIN, the request prepared (untimed), the timed statements, then ROLLBACK.
- Checks before timing: the request's calendar rows, the receipt, the audit row and the returned receipt were identical in both versions.
- Statistics: bootstrap 95% CIs (5,000 resamples) of the ratio of medians.

| Workload | Statements | Live indexes A → B, A ÷ B (CI) | + 050–052 C → D, C ÷ D (CI) | Modelled at 32.5 ms RTT |
| --- | --- | --- | --- | --- |
| release, 1 item | 4 → 2 | 2.58 ms → 2.34 ms, 1.11× (0.98–1.20) | 2.83 ms → 2.61 ms, 1.08× (1.03–1.14) | 132.5 ms → 67.3 ms |
| release, 5 items | 4 → 2 | 2.58 ms → 2.32 ms, 1.11× (1.03–1.21) | 2.80 ms → 2.66 ms, 1.05× (1.02–1.13) | 132.5 ms → 67.3 ms |
| full return, 1 item | 4 → 2 | 2.08 ms → 1.91 ms, 1.09× (1.01–1.15) | 2.70 ms → 2.52 ms, 1.07× (1.01–1.21) | 132.0 ms → 66.9 ms |
| full return, 5 items | 4 → 2 | 2.14 ms → 1.98 ms, 1.08× (1.03–1.15) | 2.67 ms → 2.59 ms, 1.03× (0.83–1.10) | 132.1 ms → 66.9 ms |
| partial return, 1 item | 3 → 2 | 1.79 ms → 1.75 ms, 1.02× (0.95–1.10) | 2.46 ms → 2.48 ms, 0.99× (0.88–1.04) | 99.2 ms → 66.7 ms |
| partial return, 5 items | 3 → 2 | 1.83 ms → 1.84 ms, 0.99× (0.95–1.07) | 2.46 ms → 2.49 ms, 0.99× (0.91–1.16) | 99.3 ms → 66.8 ms |
| control (original vs original) | 4 → 4 | 2.59 ms → 2.69 ms, 0.96× (0.84–1.04) | 2.60 ms → 2.73 ms, 0.95× (0.80–1.07) | 132.5 ms → 132.6 ms |

**What the numbers show:**
- **Changed workloads:** faster with 95% confidence in 6/12 comparisons, slower in 0.
- **Control:** 0.96× (0.84–1.04) live, 0.95× (0.80–1.07) with 050–052.
- **With 050–052 (A ÷ C, B ÷ D, two passes compared):** 0.71–1.00×: these writes are slower with the migrations in both versions, most for returns (050 adds an `audit_logs` index and 052 a `calendar_events` index to maintain).
- **The gain is the saved round trips:** 132.5 ms → 67.3 ms for a one-item release at the measured round trip (model).

**Whole actions:** statements were counted by driving the real server over HTTP at c977f13 and after, on a local copy of the live schema with fictional data.
- The 7 releases and returns tried sent 160 statements before and 147 after: two fewer each, one fewer for the partial return (22 → 21).
- All wrote the same 7 calendar rows, 7 receipts, 33 notices and 32 audit entries, with the same HTTP statuses; every verification code well-formed.

**Live database (read-only, 2026-12-23 14:54 UTC):**
- Receipts: 16 claim, 19 return; 27 receipt audit entries. Calendar: borrowing 16, return_completed 13, return_due 1, return_partial 4.
- The only trigger on the written tables is `transaction_receipts_immutable` (BEFORE UPDATE OR DELETE): it never fires on the receipt's INSERT.

**Network (model, not measured from production):**
- Modelled time = local median + statements × round trip.
- From this PC to the live Supabase pooler, `SELECT 1` takes a median of 32.5 ms (p95 36.7 ms, 60 runs, read-only, 2026-12-23 15:06 UTC; the middle of three runs).
- The Vercel function's region is not in the repository.

Tests on 23 Dec:
- **Server `npm test`:** 242 passed. New unit tests: the merged receipt statement's values, the existing-receipt path, input rejected before any query, both calendar statements' values against the originals, the return handler's single calendar statement.
- **`test:sql:receipttail`:** 9 passed, in both index states: every workload gives the same rows and receipt; a deadline already on the calendar; an existing receipt; the same errors (an actor without a profile, a request that does not exist).
- **Earlier rounds' tests also passed:** `test:sql:submission` 11, `test:sql:auditnotices` 7, `test:sql:return` 9, `test:sql:overhead` 13, `test:sql:writepath` 9, `test:sql:handover` 9, `test:sql:expiry` 11, `test:sql:job` 1; `test:sql`, `test:sql:permanent`, `test:sql:peak`, `test:sql:app` and `test:sql:rls`.
- **Mutation check:** 16 of 16 deliberate mutations were caught by the unit tests, the integration test and the handler-row comparison. The no-op control survived.
- **Process harness:** 263 passed, 0 failed against the changed server.

Not tested:
- **Not timed:** only the changed statements are timed; the rest of each handler is unchanged and counted, not timed.
- **Not measured:** the production round trip.
- **In the demo:** single local runs of the release and the full return took 3.74 → 3.05 ms and 3.52 → 2.64 ms (single-run noise; the benchmark medians are in the table).

Still waiting for the team's decision:
- the `calendar_events(borrow_request_id)` index (round 11);
- the template's embedded fonts (round 9);
- rebuilding the round 8 report;
- the global closure lock (round 7);
- the calendar RLS rule.

Raw reports (locally ignored, `research/sql-results/`):
- `receipt-tail-2026-12-23T15-08-56-835Z-1ca86a.json`: SHA-256 `c58ae556c805fdd756ecc339cd62008356b08841e9c3a51b2383b0396b4a73fb`

Report and data (outside the repo, `Projects/Optimized docu/`):
- `LMO-SQL-Optimization-Round14-Report-2026-12-23.docx`: SHA-256 `dfe8557e18ca3d3c87d03cb813d7c2ebc79c1f07313ba537064a953c314faa44`
- `LMO-SQL-Optimization-Round14-Data-2026-12-23.xlsx`: SHA-256 `026fcb7456507d4332294fa9f80d5d66ec3cf175de3cfe1ccee2a76ff1ca737e`

`report-build-2026-12-23-round14/` holds the build scripts, the handler-row comparison, the live checks, the mutation run and the presentation demo (`demo/live-demo.js`, with its tested output alongside).

## Round 13 — December 23, 2026: an action's audit entry and notices in one statement

Ten request handlers end the same way: an audit entry (`writeAuditLog`), then the notices (`notifyUser`/`notifyRoles`/`notifyAll`), as two statements with nothing in between.
- **Handlers changed:** professor authorization and rejection; custodian verification; Custodian Head approval; staff and student cancellations and withdrawals; release and status changes; each return line's accountability case and the end of a return; account QR issue/revoke/replace/print; accountability case updates.
  - Files: `authorizationController.js`, `borrowController.js`, `qrController.js`, `accountabilityController.js`.
- **Now:** they call round 12's `auditWithNotices` (`server/utils/actionRecord.js`), which picks one of three forms:
  - **No notice kept:** `writeAuditLog`'s own statement, unchanged.
  - **One notice to one user:** `AUDIT_WITH_USER_NOTICE`, the audit INSERT in a CTE in front of `notifyUser`'s single-row VALUES.
  - **Anything else:** `AUDIT_WITH_NOTICES`, as in round 12.
- **Same targets and texts:** the notices and their conditions are unchanged, and a notice whose target is missing is still skipped.
- **Unchanged code:**
  - `targetKind` is now exported from `utils/notifications.js`.
  - `writeAuditLog` and the notify helpers send what they sent before.
  - The original pair is kept in `server/benchmarks/auditNoticesBaseline.js`.
  - No migration.

**Design finding (one notice to one user):**
- The first version sent every notice list through `NOTIFY_ALL`. For one user notice that was slower locally than the original's two statements, because the general statement plans a lookup for every target kind.
- A probe of the Custodian Head approval (live indexes, 100,000 requests, 30 runs of each way) measured the three ways:
  - original, 2 statements: 0.578 ms;
  - one statement through `NOTIFY_ALL`: 0.892 ms (planning 0.171 ms);
  - one statement with a one-row VALUES: 0.451 ms (planning 0.019 ms).
- Round 13 uses the one-row form for that case.

Harness `benchmarks/auditNotices.js` (`npm run benchmark:sql:auditnotices`):
- Design: {original, round 13} × {live indexes, + 050–052}, for five notice shapes, each built as the named handler builds it (`benchmarks/auditNoticesSupport.js`).
- Data: 100,000 synthetic requests, with 400,000 notices and 300,000 audit entries; both tables have the live columns, defaults, checks, foreign keys and the live profile indexes.
- Runs: 30 timed runs and 5 warm-ups per cell, interleaved, on one pooled connection; each run is BEGIN, then the timed statement(s), then ROLLBACK.
- Checks before timing: every notice and audit row both versions wrote was identical.
- Statistics: bootstrap 95% CIs (5,000 resamples) of the ratio of medians.

| Shape | Timed with | Statements | Live indexes A → B, A ÷ B (CI) | + 050–052 C → D, C ÷ D (CI) | Modelled at 35.3 ms RTT |
| --- | --- | --- | --- | --- | --- |
| no notice (control) | account QR printed (no notice) | 1 → 1 | 0.328 ms → 0.280 ms, 1.17× (1.03–1.37) | 0.313 ms → 0.313 ms, 1.00× (0.83–1.19) | 35.7 ms → 35.6 ms |
| 1 user | custodian head approval | 2 → 1 | 0.578 ms → 0.427 ms, 1.36× (1.18–1.45) | 0.521 ms → 0.394 ms, 1.32× (1.24–1.47) | 71.3 ms → 35.8 ms |
| user + admins | custodian verification | 2 → 1 | 1.03 ms → 0.874 ms, 1.18× (1.01–1.25) | 0.982 ms → 0.839 ms, 1.17× (1.06–1.25) | 71.7 ms → 36.2 ms |
| admins, staff, user | professor authorization | 2 → 1 | 1.06 ms → 0.934 ms, 1.14× (1.05–1.36) | 1.02 ms → 0.805 ms, 1.27× (1.12–1.31) | 71.7 ms → 36.3 ms |
| user, staff, admins | staff cancellation, validated | 2 → 1 | 1.04 ms → 0.944 ms, 1.10× (1.02–1.25) | 1.06 ms → 0.863 ms, 1.23× (1.09–1.34) | 71.7 ms → 36.3 ms |

**What the numbers show:**
- **Shapes with notices:** faster with 95% confidence in 8/8 comparisons, slower in 0.
- **The control was a false positive:** the no-notice row sends the same statement in both versions, yet it came out 1.17× (1.03–1.37) under the live indexes.
  - A confirmation run (`audit-notices-2026-12-23T12-49-50-990Z-239f3f.json`, 200 runs per version) measured:

    | Shape | Live indexes | + 050–052 |
    | --- | --- | --- |
    | control | 1.00× (0.95–1.08) | 1.00× (0.93–1.07) |
    | one user | 1.33× (1.28–1.38) | 1.21× (0.95–1.45); this pass was noisy and its interval includes 1 |
  - Only the one-notice gain is claimed as clearly above the method's noise. The several-notice gains (1.10–1.27×) are within the range the control showed.
- **The gain is the saved round trip:** 71.3 ms → 35.8 ms for one user notice at the measured round trip (model).

**Whole actions:** statements were counted by driving the real server over HTTP at 3aae964 and after, on a local copy of the live schema with fictional data.
- The 18 actions tried sent 222 statements before and 204 after:
  - 16 actions sent one statement fewer (about 35.3 ms each at the measured round trip, model);
  - the return with a damaged unit sent two fewer (27 → 25);
  - printing an account QR is unchanged (it sends no notice).
- All 18 actions wrote the same 60 notices and 40 audit entries, with the same HTTP statuses.

**Live database (read-only, 2026-12-23 12:22 UTC):**
- No trigger on `notifications` or `audit_logs` besides PostgreSQL's own foreign-key triggers.
- 174 notices and 342 audit entries (70 of them from the changed borrowing and accountability actions).
- 1 active admin and 6 active staff.

**Network (model, not measured from production):**
- Modelled time = local median + statements × round trip.
- From this PC to the live Supabase pooler, `SELECT 1` takes a median of 35.3 ms (p95 41.6 ms, 60 runs, read-only, 2026-12-23 12:35 UTC; the middle of three runs).
- The Vercel function's region is not in the repository.

Tests on 23 Dec:
- **Server `npm test`:** 235 passed. New unit tests cover the one-user form's values (the audit values, then `notifyUser`'s), a single role notice still using `AUDIT_WITH_NOTICES`, the no-notice case matching `writeAuditLog`, and the rejection of incomplete notices.
- **`test:sql:auditnotices`:** 7 passed, in both index states:
  - every shape gives the same rows;
  - notices with missing targets are skipped;
  - the same errors in both versions (an incomplete notice, a title too long with several notices and with one user notice, an unknown recipient, an unknown actor).
- **Round 9's `test:sql:return`:** 9 passed. Its statement counts now expect one fewer statement per accountability case and at the end of the return.
- **Earlier rounds' tests also passed:**
  - `test:sql:submission` 11, `test:sql:overhead` 13, `test:sql:writepath` 9 and `test:sql:handover` 9;
  - `test:sql:expiry` 11, `test:sql:job` 1;
  - `test:sql`, `test:sql:permanent`, `test:sql:peak`, `test:sql:app` and `test:sql:rls`.
- **Mutation check:** 16 of 16 deliberate mutations were caught by the unit tests, the integration test, the return test and the handler-row comparison. The no-op control survived.
- **Process harness:** 263 passed, 0 failed against the changed server.

Not merged or not tested:
- **One pair not merged:** when a return reports serialized assets missing, it writes one audit entry per asset and then one notice to the admins. It was left as it is.
- **Not timed:** only the audit-and-notices pair is timed; the rest of each handler is unchanged and counted, not timed.
- **Not measured:** the production round trip.
- **In the demo:** the local authorization line came out 0.86× in one run (single-run noise; the benchmark medians are in the table).

Still waiting for the team's decision:
- the `calendar_events(borrow_request_id)` index (round 11);
- the template's embedded fonts (round 9);
- rebuilding the round 8 report;
- the global closure lock (round 7);
- the calendar RLS rule.

Raw reports (locally ignored, `research/sql-results/`):
- `audit-notices-2026-12-23T12-44-00-775Z-f893ec.json`: SHA-256 `6f65c38285d4774b64d277ec757dc59133d277235c29e2f1d0c0af8d789c5209`
- `audit-notices-2026-12-23T12-49-50-990Z-239f3f.json` (confirmation): SHA-256 `4e594992100d201f98a8183f461365b29ae0d03e3d5d59d63571a4756def249c`

Report and data (outside the repo, `Projects/Optimized docu/`):
- `LMO-SQL-Optimization-Round13-Report-2026-12-23.docx`: SHA-256 `749660ded3f40b9b9433180cf66aebbdb69c8da833a74d9b1f6c210b764c95e0`
- `LMO-SQL-Optimization-Round13-Data-2026-12-23.xlsx`: SHA-256 `e327f8e8a3cbec060a75c44833132a38e2abe40c943af69e4e4b5c75f22924e3`

`report-build-2026-12-23-round13/` holds the build scripts, the handler-row comparison, the live checks, the one-notice probe, the mutation run and the presentation demo (`demo/live-demo.js`, with its tested output alongside).

## Round 12 — December 23, 2026: a submission's writes in two statements

`withValidation` (`server/controllers/borrowController.js`) checks a submitted borrowing request and then writes it. Submitting a request and rescheduling one (which submits its replacement) both go through it.
- **Before:** seven write statements after the checks: the request (`INSERT … RETURNING *`), the borrower's signature, the professor authorization row (returning its review token), the items and the reserved units (round 7: one statement each), the audit entry, and the notices (round 10: one statement). Six without a signature.
- **Now:** two (`persistSubmission`):
  1. `SAVE_SUBMISSION` writes the request, signature, authorization, items (in submission order) and reservations as data-modifying CTEs. It returns the request row as `RETURNING *` did, plus the review token. Foreign keys are checked at the end of the statement, when the request row exists. The request's BEFORE INSERT trigger runs per row as before, and the low-stock AFTER trigger fires at the end of statement 1, before the submission's notices.
  2. `auditWithNotices` (`server/utils/actionRecord.js`, new) writes the audit entry and the notices as one statement: `AUDIT_WITH_NOTICES` = the audit INSERT in a CTE in front of round 10's `NOTIFY_ALL`.
  - The audit entry stores the returned row as JavaScript serializes it (ids as text, ISO timestamps), so it has to wait for that row: two statements, not one.
- `writeAuditLog` and `notifyAll` send exactly what they sent before. Their text and values were moved into `AUDIT_INSERT`/`auditValues` (`utils/auditLog.js`) and `noticeRows`/`noticesJson` (`utils/notifications.js`) so they can be shared.
- The checks before the writes are unchanged. The original tail is kept unchanged in `server/benchmarks/submissionTailBaseline.js`. No migration is needed.

**Finding: the benchmark's profiles lacked the live indexes.**
- The synthetic `profiles` (shared by every round's harness) had only their primary key. The live table, read-only, also has `profiles_role_active_idx (role, is_active)` (migration 009) and partial indexes for active professors and staff by department.
- So the notices' lookup of the admins read all 20,050 synthetic profiles. On the server the notices statement took 2.29 ms without those indexes and 0.45 ms with them; with the audit entry in front, 2.59 ms → 0.44 ms (median of 15 EXPLAIN ANALYZE runs).
- `submissionIndexes` (`benchmarks/submissionTailSupport.js`) now adds them. `profiles_professor_section_idx` is left out because the synthetic profiles have no `section_id`.
- The first full run, made without them, is kept as evidence. Original medians, first run → second run: 1 item 4.67 ms → 2.69 ms, 2 items 5.29 ms → 2.87 ms, 3 items 4.89 ms → 2.89 ms, 10 items 5.22 ms → 3.42 ms. A ÷ B in the first run: 1.06×, 1.06×, 1.08×, 1.04×.
- Round 10's notice benchmark had the same gap in both versions. It was not re-measured.

Harness `benchmarks/submissionTail.js` (`npm run benchmark:sql:submission`):
- Design: {original, round 12} × {live indexes, + 050–052}, for one submission with K items and the borrower's signature (7,712 bytes, the live median).
- Data: 100,000 synthetic requests; the written tables have the live columns, defaults, checks, foreign keys and insert triggers.
- 30 timed runs and 5 warm-ups per cell, in shuffled order, on one pooled connection.
- Each run: sequences reset, BEGIN, inventory rows locked (untimed), the tail (timed), ROLLBACK.
- Before timing, every row both versions wrote was identical in every workload.
- Bootstrap 95% CIs (5,000 resamples) of the ratio of medians.

| Items | Statements | Live indexes A → B, A ÷ B | + 050–052 C → D, C ÷ D | Modelled at 30.8 ms RTT |
| --- | --- | --- | --- | --- |
| 1 | 7 → 2 | 2.69 ms → 2.72 ms, 0.99× (CI 0.95–1.07) | 2.65 ms → 2.55 ms, 1.04× (CI 0.93–1.13) | 218 ms → 64.3 ms |
| 2 | 7 → 2 | 2.87 ms → 2.60 ms, 1.10× (CI 1.04–1.20) | 2.97 ms → 2.77 ms, 1.07× (CI 1.01–1.13) | 218 ms → 64.2 ms |
| 3 | 7 → 2 | 2.89 ms → 2.62 ms, 1.10× (CI 1.02–1.16) | 2.95 ms → 2.74 ms, 1.08× (CI 0.97–1.17) | 218 ms → 64.2 ms |
| 10 | 7 → 2 | 3.42 ms → 3.00 ms, 1.14× (CI 0.96–1.23) | 3.52 ms → 3.11 ms, 1.13× (CI 1.01–1.24) | 219 ms → 64.6 ms |

- Faster with 95% confidence in 4/8 comparisons, slower in 0, no clear difference in 4. On the database alone the gain is small, and one item (the live system's most common case) shows no clear difference.
- One EXPLAIN per workload shows more server time for round 12 in 7 of 8 workloads: the larger statement plans slower in all of them.
- The gain is the five saved round trips: 218 ms → 64.3 ms per submission at the measured round trip (model).

**Whole actions (statements counted by driving the real server over HTTP at b2edb7e and after, local copy of the live schema, fictional data):**
- submission: create, 1 item: 25 → 20 (−5, about 154 ms at the measured round trip, model).
- submission: create, 2 items: 25 → 20 (−5, about 154 ms at the measured round trip, model).
- submission: create, 3 items: 25 → 20 (−5, about 154 ms at the measured round trip, model).
- reschedule, 1 item: 36 → 31 (−5, about 154 ms at the measured round trip, model).
- reschedule, 2 items: 36 → 31 (−5, about 154 ms at the measured round trip, model).
- reschedule, 3 items: 36 → 31 (−5, about 154 ms at the measured round trip, model).
- The other 42 counted actions are unchanged.

**Live database (read-only, 2026-12-23 11:17 UTC):** 26 requests (17 with 1 item, 9 with 2), 6 borrower signatures (7,283–7,712 bytes), 21 submissions in the audit log, 1 active admin (so 2 notices per submission; the benchmark writes 3).

**Network (model, not measured from production):** modelled time = local median + statements × round trip. From this PC to the live Supabase pooler, `SELECT 1` takes a median of 30.8 ms (p95 33.8 ms, 60 runs, read-only, 2026-12-23 11:25 UTC). The Vercel function's region is not in the repository.

Tests on 23 Dec:
- Server `npm test`: 234 passed. New unit tests cover the two statements with their values, a submission without a signature, and the audit-and-notices helper (order, skipped targets, no notices, incomplete entries).
- `test:sql:submission`: 11 passed, both index states, covering:
  - 1, 2, 3 and 10 items: the same returned row and rows, 2 statements against 7;
  - an item listed twice; no signature (6 against 2); a reschedule;
  - the low-stock trigger's notices before the submission's;
  - a refused academic assignment and a missing item: the same error, nothing written.
- `test:sql:writepath` 9, `test:sql:overhead` 13, `test:sql:expiry` 11 and `test:sql:job` 1 passed.
- It caught 17 of 17 deliberate mutations; the no-op control survived.
- The process harness (263 checks over every role) passes against the changed server.

Not tested: concurrent submissions (they wait on the same inventory locks in both versions; not timed); the 17 check statements and COMMIT are not timed; the production round trip. Still waiting for the team's decision: the `calendar_events(borrow_request_id)` index (round 11), the template's embedded fonts (round 9), rebuilding the round 8 report, the global closure lock (round 7), the calendar RLS rule.

Raw report (locally ignored, `research/sql-results/`): `submission-tail-2026-12-23T11-36-10-275Z-b1b918.json` — SHA-256 `5d385b3df6bf7f4a63f394e8ae853ebb81886e7a2acaba2ef6ffbdf96ab4c354`

Report and data (outside the repo, `Projects/Optimized docu/`): `LMO-SQL-Optimization-Round12-Report-2026-12-23.docx` (SHA-256 `bb7e2c409564ea801bbe379e752eb789f34206b0f78df7ef44fe3b7cde51b9aa`), `LMO-SQL-Optimization-Round12-Data-2026-12-23.xlsx` (SHA-256 `8d152889555d0240957f8e11bf9df74bc0f5a0db023beea9bbd3e930cfc6da83`). Build scripts, statement counts, live checks, the notice probe, the first run's raw file, the mutation run and the presentation demo (`demo/live-demo.js`, tested output alongside) are in `report-build-2026-12-23-round12/`.

## Round 11 — December 23, 2026: expiring requests in one statement

`processExpiredRequests` (`server/controllers/overdueController.js`) expires borrowing requests nobody picked up by their date. The nightly job runs it, and since round 10 so does the first request list, form check, submission, status change or reschedule after a request falls due.
- **Before:** BEGIN, try-lock, `SELECT … FOR UPDATE`, then for each expired request: lock its items, give each item's reserved units back (`releaseReservedItems`), mark it Expired, delete its calendar events, notify the student, write the audit entry; COMMIT. That is 4 + 5 or 6 statements per request (6 with an account to notify).
- **Now:** the same BEGIN, try-lock and SELECT, then one statement of nine common table expressions for all the expired requests, then COMMIT: 5 statements however many expire, 4 (unchanged) when none do.
  - Items are locked request by request in item order (`MATERIALIZED … ORDER BY … FOR UPDATE`); inventory rows in id order; reserved units are subtracted once per row as the sum over the requests.
  - The notices and audit entries are inserted in the original order (`unnest … WITH ORDINALITY`, `ORDER BY ord`), so their ids come out as before.
  - Where a row holds fewer reserved units than the requests give back, the server rolls back the whole transaction and names the request the original would have stopped at (`Inventory reservation is inconsistent for expired request '…'.`), as before.
- The inventory triggers stay quiet: the audit trigger skips the server's writes (`auth.uid()` is null), and the low-stock trigger fires only when available units fall.
- The original function is kept unchanged in `server/benchmarks/expiryBatchBaseline.js`. No migration is needed.

**Finding: the original read two whole tables per request.** Under the live indexes (synthetic 100,000 requests, 199,923 items, 143,332 events):
- `calendar_events` has no index that starts with `borrow_request_id` that a plain `WHERE borrow_request_id = $1` can use: the only one is partial (`event_type IN ('borrowing','return_due')`). Each request's event delete was a sequential scan: 11.9 ms, 3,111 pages.
- `borrow_request_items` has only an `(inventory_id, request_id)` index, so locking one request's items walked all of it: 3.28 ms, 773 pages (0.03 ms with migration 050's `(request_id, inventory_id)`).
- Round 11 reads each once for all the expired requests. With one request there is nothing to share, and it plans one larger statement (1.65 ms planning).

Harness `benchmarks/expiryBatch.js` (`npm run benchmark:sql:expiry`): {original, round 11} × {live indexes, + 050–052}, 30 timed runs and 5 warm-ups per cell in shuffled order, one pooled connection whose COMMIT becomes ROLLBACK. Before timing, the rows each version would commit were identical (hash) in every workload. Bootstrap 95% CIs (5,000 resamples) of the ratio of medians.

| Due | Statements | Live indexes A → B, A ÷ B | + 050–052 C → D, C ÷ D | Modelled at 32.0 ms RTT |
| --- | --- | --- | --- | --- |
| 0 | 4 → 4 | 0.58 ms → 0.59 ms, 0.99× (CI 0.83–1.11) | 0.44 ms → 0.44 ms, 1.01× (CI 0.90–1.10) | 129 ms → 129 ms |
| 1 | 10 → 5 | 19.3 ms → 20.2 ms, 0.95× (CI 0.89–0.99) | 15.1 ms → 16.8 ms, 0.90× (CI 0.85–0.93) | 340 ms → 180 ms |
| 3 | 22 → 5 | 59.5 ms → 37.9 ms, 1.57× (CI 1.46–1.65) | 46.2 ms → 20.1 ms, 2.30× (CI 2.09–2.50) | 764 ms → 198 ms |
| 10 | 64 → 5 | 171 ms → 34.3 ms, 4.99× (CI 4.86–5.24) | 147 ms → 19.8 ms, 7.42× (CI 6.43–8.05) | 2.22 s → 194 ms |
| 30 | 184 → 5 | 525 ms → 38.2 ms, 13.7× (CI 12.24–14.29) | 439 ms → 22.1 ms, 19.8× (CI 18.54–20.27) | 6.42 s → 198 ms |

- Faster with 95% confidence in 6/10 comparisons; **slower in 2** (1 due, live indexes: 0.95×; 1 due, with 050–052: 0.90×). One expired request at a time is the live system's usual case: on the database alone round 11 is slightly slower there, and the five saved round trips outweigh that on every modelled network, 1 ms included (29.3 ms → 25.2 ms); break-even is a round trip of about 0.19 ms (0.34 ms with 050–052).

**Index probe (not proposed as a migration yet; decision for the team):** an index on `calendar_events(borrow_request_id)`, under the live indexes, 15 runs per cell:

| Due | Original without → with | Round 11 without → with | Original ÷ round 11 |
| --- | --- | --- | --- |
| 1 | 20.5 ms → 8.11 ms | 21.8 ms → 8.14 ms | 0.94× → 1.00× |
| 10 | 179 ms → 55.3 ms | 36.7 ms → 22.3 ms | 4.87× → 2.48× |
| 30 | 565 ms → 163 ms | 41.1 ms → 25.0 ms | 13.7× → 6.50× |

- The event delete becomes an index scan (0.03–0.14 ms). The index helps the original most; round 11 stays faster from 10 due, and equal at 1.

**Whole actions (statements counted by driving the real server over HTTP at 24331fd and after, local copy of the live schema, fictional data):**
- list: staff (1 due, expired): 13 → 8 (−5, about 160 ms at the measured round trip, model).
- list: staff (3 due, expired): 25 → 8 (−17, about 545 ms at the measured round trip, model).
- overdue job (3 expired: K=1,2,3): 34 → 17 (−17, about 545 ms at the measured round trip, model).
- The other 42 counted actions are unchanged (nothing due).

**Live database (read-only, 2026-12-23 10:30 UTC):** 26 requests (1 borrowed, 7 expired, 3 rejected, 15 returned); 0 expirable now. Every past expiry run expired exactly one request (5 runs); expired requests held 1 item (5) or 2 (2); 2 had no account to notify. Neither the `borrow_request_id` event index nor a request-first item index exists live.

**Network (model, not measured from production):** modelled time = local median + statements × round trip. From this PC to the live Supabase pooler, `SELECT 1` takes a median of 32.0 ms (p95 33.8 ms, 60 runs, read-only, 2026-12-23 10:39 UTC). The Vercel function's region is not in the repository.

Tests on 23 Dec:
- Server `npm test`: 229 passed (new unit tests: same statements for 1 or 300 requests, none when nothing expired, the named request on a short reservation).
- `test:sql:expiry`: 11 passed, both index states, covering:
  - 0, 1, 2, 5 and 25 expired requests (same rows, statement counts as above), and each active status alone;
  - an item listed twice, a request without an account, a notice that already exists;
  - short reservations: an exact fit, the second request short, no reservation recorded (same error, same request named, nothing committed);
  - another session holding the expiry lock;
  - reserved units and an item quantity changed by another session while the expiry waits for its row lock (both versions see the committed values).
- `test:sql:overhead`: 13 passed; `test:sql:job` passes.
- It caught 16 of 18 deliberate mutations; the no-op control survived. Survivors: “items: locked in the plan's order”, “inventory: not locked before the update” — lock order, which one session cannot observe.
- The process harness (263 checks over every role) passes against the changed server.

Not tested: whether the new lock order avoids deadlocks with other paths (argued: inventory rows in id order, as the other multi-row paths lock them since round 8); lock waiting and COMMIT are not timed; the production round trip. Still waiting for the team's decision: the `calendar_events(borrow_request_id)` index (this round), the template's embedded fonts (round 9), rebuilding the round 8 report, the global closure lock (round 7), the calendar RLS rule.

Raw report (locally ignored, `research/sql-results/`): `expiry-batch-2026-12-23T10-29-42-678Z-1a4a6f.json` — SHA-256 `1a2204042515547af9d46bffa015b88022491ae56cb843c3eb67de239e2ac86e`

Report and data (outside the repo, `Projects/Optimized docu/`): `LMO-SQL-Optimization-Round11-Report-2026-12-23.docx` (SHA-256 `a494f631cbf7c875e50d848a72982133d9d0abfbbe68d252a1173ba3fadf71f1`), `LMO-SQL-Optimization-Round11-Data-2026-12-23.xlsx` (SHA-256 `b46d092b9bca0d9ef4e508e2b785f48cdae8f19506fd83152f6aade90cb34ff3`). Build scripts, statement counts, live checks, the index probe, the mutation run and the presentation demo (`demo/live-demo.js`, tested output alongside) are in `report-build-2026-12-23-round11/`.

## Round 10 — December 23, 2026: the lazy expiry and an action's notices

Work that many actions repeat, whatever the request:
- **Lazy expiry.** Five handlers in `server/controllers/borrowController.js` (request list, form check, submission, status change, reschedule) called `processExpiredRequests` first: BEGIN, try-lock, `SELECT … FOR UPDATE`, COMMIT — 4 statements even when nothing has expired (almost always).
  - They now call `expireDueRequests` (`server/controllers/overdueController.js`). It asks one read-only question first and runs the unchanged original only when a request is due: 4 → 1 statement in the usual case, +1 when a request is due.
  - The question is `LEAST(min(borrow_date) per active status) < today (Manila)`: each `min()` reads one entry of the live `borrow_requests_status_dates_idx`.
  - The nightly job still calls `processExpiredRequests`.
- **Notices.** `notifyAll` (`server/utils/notifications.js`) sends two or more notices of one action as one `INSERT … SELECT` over a JSON array read into typed columns (`jsonb_to_recordset … WITH ORDINALITY`), ordered by the notice's position.
  - It finds the same recipients with the same conditions (active profiles; role; department and role) and skips the same missing targets.
  - It checks every entry before sending anything. One notice keeps its original statement.
  - Changed: professor authorization 3 → 1, staff verification 2 → 1, submission 2 → 1, cancellation of a validated request 3 → 1, release without the QR 2 → 1.

**Finding: `EXISTS` was the wrong probe.** The first version asked `SELECT EXISTS (… status IN (…) AND borrow_date < today)`.
- The planner expects a match and plans a sequential scan that stops at the first one. When nothing is due (the usual case) it reads the whole table.
- At 100,000 requests: 15.8 ms and 2,223 pages, against 0.02 ms for the original's own SELECT (index).
- The `min()` form reads 9 pages (0.055 ms) at any size.

**Second plan lesson (notices):** reading the JSON fields inside the profile scan's filter re-read them for each of 20,000 profiles: 4.000 ms server-side against 3.242 ms for the three original statements; typed columns once per notice: 3.369 ms (planning + execution, median of 35, local).
- Live (read-only, 26 requests): every form is a few hundredths of a millisecond.

The originals are kept: `processExpiredRequests` is unchanged, and `server/benchmarks/actionOverheadBaseline.js` makes the notice calls the handlers made. No migration is needed.

Harness `benchmarks/actionOverhead.js` (`npm run benchmark:sql:overhead`, support in `actionOverheadSupport.js`):
- Expiry runs go through a counting pool whose COMMIT becomes ROLLBACK. Notices run inside a rolled-back transaction. One pooled connection.
- Vacuum: before each workload; between runs only a plain VACUUM after runs that wrote rows. A first full run that ran `VACUUM (ANALYZE)` after every run is not used: the ANALYZE added about 2 ms to the next run's first statement (measured).
- Before timing, the rows each version would commit or wrote were identical in every workload.

| Code | Case | Statements | Live indexes A → B, A ÷ B | + 050–052 C ÷ D | Modelled at 33.1 ms RTT |
| --- | --- | --- | --- | --- | --- |
| lazy expiry | 0 due | 4 → 1 | 0.700 → 0.610 ms, 1.15× (CI 1.05–1.28) | 0.97× (CI 0.95–0.99) | 133 ms → 33.8 ms |
| lazy expiry | 1 due | 10 → 11 | 17.937 → 18.709 ms, 0.96× (CI 0.92–1.00) | 0.98× (CI 0.88–1.10) | 349 ms → 383 ms |
| lazy expiry | 10 due | 64 → 65 | 181.763 → 179.903 ms, 1.01× (CI 0.94–1.07) | 1.00× (CI 0.96–1.07) | 2.30 s → 2.33 s |
| notices | submission | 2 → 1 | 2.830 → 2.793 ms, 1.01× (CI 0.89–1.09) | 0.99× (CI 0.91–1.05) | 69.1 ms → 35.9 ms |
| notices | professor authorization | 3 → 1 | 4.187 → 4.129 ms, 1.01× (CI 0.95–1.10) | 1.02× (CI 0.89–1.16) | 104 ms → 37.3 ms |
| notices | staff verification | 2 → 1 | 2.308 → 2.497 ms, 0.92× (CI 0.88–1.01) | 0.97× (CI 0.92–1.03) | 68.6 ms → 35.6 ms |
| notices | cancellation (validated) | 3 → 1 | 3.876 → 3.817 ms, 1.02× (CI 0.91–1.14) | 1.02× (CI 0.93–1.09) | 103 ms → 37.0 ms |

- Faster with 95% confidence in 1/14 comparisons; slower in 1 (lazy expiry 0 due with 050–052 0.97×).
- With requests due, round 10 sends one statement more and then does the original's work.

**Whole actions (statements counted by driving the real server over HTTP at 7a568ff and after, local copy of the live schema, fictional data, nothing due):**
- Each action that runs the expiry check saves 3: form check 3, submission 4 (with its notices), each request list 3, QR release 3, release without QR 4, staff rejection 3.
- Notices alone: professor authorization 2, verification 1, cancellation of a validated request 2.
- Approval, return, withdrawal, professor rejection and the nightly job are unchanged (controls).
- A one-item request from form check to return: 143 → 130 statements, 13 round trips, about 431 ms at the measured round trip (model).

**Network (model, not measured from production):** modelled time = local median + statements × round trip.
- From this PC to the live Supabase pooler, `SELECT 1` takes a median of 33.1 ms (p95 40.9 ms, 60 runs, read-only, 2026-12-22 23:44 UTC).
- The Vercel function's region is not in the repository, so the production round trip is unknown.

Tests on 23 Dec:
- Server `npm test`: 227 passed.
- `test:sql:overhead`: 13 passed, both index states, covering:
  - nothing due (nothing committed, 4 → 1);
  - 1, 3 and 10 due, and one due request alone in each active status (same rows, +1);
  - another session holding the expiry lock;
  - each action's notices (same rows in id order and as a set);
  - inactive and missing recipients, one notice (same statement), none;
  - invalid entries and malformed ids.
- It caught 19 of 20 deliberate mutations; the no-op control passed. The survivor (notifyAll: no ORDER BY (order left to the plan)) is unobservable: the plan already keeps array order.
- The process harness (263 checks over every role) passes against the changed server.

Not timed: lock waiting, COMMIT. Not changed: the nightly job's expiry; notices separated by other statements (a return's incident notices, the low-stock trigger). Still waiting for the team's decision: the template's embedded fonts (round 9), rebuilding the round 8 report with full code sections, the global closure lock (round 7).

Raw report (locally ignored, `research/sql-results/`): `action-overhead-2026-12-22T23-37-58-908Z-8d275e.json` — SHA-256 `5a35e9301837a36d1e6d5b7f29c45fbfdc2c31051e69e60786295137b169eb34`

Report and data (outside the repo, `Projects/Optimized docu/`): `LMO-SQL-Optimization-Round10-Report-2026-12-23.docx` (SHA-256 `f9378af98b8454ec81dd59f0973440de44fe815bf2066fae5c1142fe95beff4a`), `LMO-SQL-Optimization-Round10-Data-2026-12-23.xlsx` (SHA-256 `3e9ef4c9932ce4f0580cb77184a62da0334ea727c6e0c7bdc6c6e12687c6a11d`). Build scripts, statement counts, the round-trip and probe-plan measurements, and the presentation demo (`demo/live-demo.js`, tested output alongside) are in `report-build-2026-12-23-round10/`.

## Round 9 — December 23, 2026: return lines and the form archive

Two places still sent more statements than they need:
- **Return lines.** `recordReturnItems`, taken out of `processBorrowingReturn` in `server/controllers/borrowController.js`, sent 2 statements per returned item (an INSERT of the line, an UPDATE of the counters). For two or more items it now sends 2 statements in all:
  - `INSERT … SELECT FROM unnest(...) WITH ORDINALITY … ORDER BY ord`, so the lines keep submission order;
  - `UPDATE … FROM unnest(...)` with the original guard on every row; the error names the first short item in submission order.
  - The inventory rows were already locked `FOR UPDATE` in id order earlier in the handler, so no lock is added or reordered.
  - A return never lowers usable stock, so the low-stock trigger cannot fire.
  - Accountability cases (3 statements per incident) and one-item returns are unchanged.
- **Form archive.** `archiveBorrowingDocument` (`server/utils/borrowingDocumentArchive.js`) read the next version in a separate statement. It is now a column of the document read: 4 → 3 statements per archive, at professor authorization, staff verification, admin approval, release and every return.
  - The advisory lock stays a separate, earlier statement. Under READ COMMITTED a read that waited for the lock inside itself would not see an archive committed meanwhile (the round 7 lesson); the two-session test and a mutation confirm this.

The originals are kept in `server/benchmarks/returnPathBaseline.js` (the return loop byte for byte from e51d4a9, and the archive module of e51d4a9). No migration is needed.

Harness `benchmarks/returnPath.js` (`npm run benchmark:sql:return`, support in `returnPathSupport.js`):
- It builds the return or the archived request inside a rolled-back transaction (untimed), calls each piece of code as the app does on one pooled connection, and counts statements.
- Before timing, the answers and every row written (lines, counters, cases, audit, notices, the stored archive and its document) were identical in every workload.

| Code | Size | Statements | Live indexes A → B, A ÷ B | + 050–052 C ÷ D | Modelled at 32.3 ms RTT |
| --- | --- | --- | --- | --- | --- |
| return lines, all good | K = 1 | 2 → 2 | 0.805 → 0.822 ms, 0.98× (CI 0.87–1.17) | 0.97× (CI 0.92–1.06) | 65.4 ms → 65.4 ms |
| return lines, all good | K = 2 | 4 → 2 | 1.228 → 0.976 ms, 1.26× (CI 1.09–1.44) | 1.26× (CI 1.14–1.41) | 130 ms → 65.6 ms |
| return lines, all good | K = 3 | 6 → 2 | 1.552 → 0.872 ms, 1.78× (CI 1.55–1.98) | 2.09× (CI 1.95–2.27) | 195 ms → 65.5 ms |
| return lines, all good | K = 10 | 20 → 2 | 4.638 → 1.048 ms, 4.43× (CI 4.04–4.70) | 4.90× (CI 4.52–5.36) | 651 ms → 65.7 ms |
| return lines, each damaged | K = 1 | 5 → 5 | 2.263 → 2.371 ms, 0.95× (CI 0.78–1.24) | 0.99× (CI 0.95–1.05) | 164 ms → 164 ms |
| return lines, each damaged | K = 2 | 10 → 8 | 2.882 → 2.609 ms, 1.10× (CI 1.03–1.25) | 1.07× (CI 1.02–1.15) | 326 ms → 261 ms |
| return lines, each damaged | K = 3 | 15 → 11 | 3.818 → 3.211 ms, 1.19× (CI 1.10–1.32) | 1.25× (CI 1.17–1.31) | 488 ms → 359 ms |
| return lines, each damaged | K = 10 | 50 → 32 | 11.351 → 7.909 ms, 1.44× (CI 1.31–1.52) | 1.49× (CI 1.36–1.58) | 1.63 s → 1.04 s |
| archive the form | K = 1 | 4 → 3 | 139.405 → 131.750 ms, 1.06× (CI 0.98–1.09) | 0.96× (CI 0.93–1.05) | 269 ms → 229 ms |
| archive the form | K = 2 | 4 → 3 | 106.704 → 107.049 ms, 1.00× (CI 0.94–1.04) | 0.96× (CI 0.90–1.01) | 236 ms → 204 ms |
| archive the form | K = 3 | 4 → 3 | 108.058 → 110.278 ms, 0.98× (CI 0.92–1.08) | 1.01× (CI 0.94–1.08) | 237 ms → 207 ms |
| archive the form | K = 10 | 4 → 3 | 114.896 → 108.986 ms, 1.05× (CI 0.97–1.10) | 1.00× (CI 0.95–1.03) | 244 ms → 206 ms |

- Faster with 95% confidence in 12/24 comparisons; slower in 0. K = 1 return lines send the same statements in both versions.
- The archive's local ratio is noise around 1: building and storing the 5 MB form dominates. Its saving is one round trip, exact by count.

**Whole actions (statements counted by driving the real server over HTTP at e51d4a9 and after, local copy of the live schema, fictional data):**
- Authorization, verification, approval and release save 1 each. A return saves 1 + 2(K − 1): a 2-item return goes 27 → 24. Rejections, cancellations, withdrawals and the nightly job are unchanged (controls).
- A one-item request's whole life saves 5 round trips, about 162 ms at the measured round trip (model).
- Live, read-only on 23 Dec: 19 returns (16 × 1 item; 3 × 2 items); averaged over them a return saves 1.32 statements. Small today.

**Finding: the archived forms are 87% of the live database** (157.11 MB of 181.53 MB, read-only):
- 30 forms of 5.03 MB–5.06 MB each. The template `server/templates/LOA-Borrowers-Form.docx` (5.02 MB) embeds 12 font files.
- The fonts are already compressed, so neither DEFLATE nor PostgreSQL's TOAST shrinks them.
- Measured on scratch copies (the committed template was not changed):

  | Template | One form | Sent to the live pooler (this PC, read-only) |
  | --- | --- | --- |
  | as committed | 5.02 MB | 868 ms |
  | no embedded fonts | 51.7 kB | 46.6 ms |
  | only EB Garamond embedded | 642.7 kB | 154 ms |

- Rendering in Word on this PC: Word opened all three forms and exported them to PDF, 2 pages each. With only EB Garamond embedded the pages are pixel for pixel the same as the committed template's form. Without embedded fonts 0.42% and 0.77% of the pixels differ (pages 1 and 2, 100 dpi), all in the top quarter of the page: the only text set in EB Garamond is one space character at the top of each page, and with a substitute font the lines below it move by about a pixel. No visible text changes font, and we could not see the difference at normal size. This PC has the standard Windows and Office fonts installed; a computer without them, a phone or a Mac was not tested.
- If the project is on Supabase's Free plan (500 MB; not checked), the space left holds roughly 63 more archives.
- The choice changes how the official form looks on some computers, so it is left to the team.
- Update, 24 Dec: done another way in round 15, which keeps the fonts the form uses.

**Network (model, not measured from production):** modelled time = local median + statements × round trip.
- From this PC to the live Supabase pooler, `SELECT 1` takes a median of 32.3 ms (p95 42.7 ms, 60 runs, read-only, 2026-12-22 21:08 UTC).
- The Vercel function's region and bandwidth are not in the repository, so the production round trip and upload time are unknown.

Tests on 23 Dec:
- Server `npm test`: 221 passed.
- `test:sql:return`: 9 passed, both index states, covering:
  - return lines for 1, 2 and 10 items, out of id order, partial, previously partly returned, with incidents and an existing case;
  - short counters on the first, second, second and third, and out-of-order items (same error);
  - archives with 0, 3 and 1 earlier versions (same row, same .docx part by part), a missing request;
  - two sessions archiving the same request: the waiter takes the next version.
- It caught 12 of 13 deliberate mutations; the no-op control passed. The survivor (return lines: no ORDER BY submission order) is unobservable: unnest returns rows in order today.
- The process harness (263 checks over every role) passes against the changed server.

Not timed: lock waiting, COMMIT (and its WAL write of the 5 MB form), serialized assets. Not changed: the accountability-case loop of a return; the template's embedded fonts (the team's decision); the global closure lock (round 7 finding).

Raw report (locally ignored, `research/sql-results/`): `return-path-2026-12-22T20-57-40-742Z-748d9f.json` — SHA-256 `4d37be8d8e20cea4489bf9cadf4f890b4a2e4b7e960f0fdb271fd26426964a59`

Report and data (outside the repo, `Projects/Optimized docu/`): `LMO-SQL-Optimization-Round9-Report-2026-12-23.docx` (SHA-256 `9ecca0adf161a55efc3dc9595f13e2d4ede2086ee5cf5f04ce9f10f7b06bed1c`), `LMO-SQL-Optimization-Round9-Data-2026-12-23.xlsx` (SHA-256 `a4b9b44e236c2032f810d3a0da4b6fd5a9b37a10ccb25ba42294d5aef104fb21`). Build scripts, statement counts, the round-trip and archive measurements, and the presentation demo (`demo/live-demo.js`, tested output alongside) are in `report-build-2026-12-23-round9/`.

## Round 8 — December 23, 2026: handing items over and giving reservations back

The actions after a submission worked one item at a time, each statement a round trip inside a transaction holding row locks:
- A staff status change (`applyStatusInventory`, taken out of `updateBorrowRequestStatus` in `server/controllers/borrowController.js`) locked each inventory row, ran the commitment query for it at release, and updated its counters: 3K statements at release, 2K at a rejection. It now locks all rows in one `SELECT … WHERE id = ANY($1) ORDER BY id FOR UPDATE`, reads all commitments in one query, runs the same per-item checks in JavaScript in the same order, and writes all counters in one `UPDATE … FROM unnest(...)`: 3 and 2 statements. Serialized assets are still written per asset.
- The commitment query (the event-based peak-demand thesis query, rounds 1–2) has a multi-item form, `byInventory` in `server/utils/peakDemandQueries.js`: `= ANY($1)`, `PARTITION BY inventory_id`, and a zero row for an item without bookings. `loadInventoryCommitments` (`server/utils/inventoryCommitments.js`) uses it for two or more items.
  A plain join was slower than the separate queries from 3 items in a first, discarded run (commitment check 0.61×, release 0.73× at K = 3): the planner under-estimated active requests (about 9,600 estimated against 31,000) and hashed all of them. Each line now looks its request up by primary key in a `CROSS JOIN LATERAL (… OFFSET 0)`, the single-item query's plan; the plain join stays faster only from about 10 items (exploratory 15-run comparison: 10 items 34.1 against 38.1 ms), which no live request reaches.
- Giving reservations back (cancellation, withdrawal, professor rejection, reschedule, nightly expiry) sent one UPDATE per item from four copies of the same loop. `releaseReservedItems` (`server/utils/reservations.js`) now sends one statement: a MATERIALIZED CTE locks the rows `ORDER BY id FOR UPDATE`, then one UPDATE; the error names the same first short item.
- One item keeps the original statements everywhere.

Lock order is kept: every new multi-row statement locks in inventory id order before writing (a bare `UPDATE … FROM` locks in plan order). READ COMMITTED re-checks a row changed by a committed concurrent transaction, so such a change is counted. Both are tested with two sessions.

The originals are kept in `server/benchmarks/handoverBaseline.js` (the release loop byte for byte from 05ef765). No migration is needed.

Harness `benchmarks/handover.js` (`npm run benchmark:sql:handover`, support in `handoverSupport.js`):
- It builds the request inside a rolled-back transaction (untimed), calls each piece of code as the app does on one pooled connection, and counts statements.
- The live inventory triggers are reproduced.
- Before timing, the answers and every row written were identical in every workload.

| Code | Size | Statements | Live indexes A → B, A ÷ B | + 050–052 C ÷ D | Modelled at 32.2 ms RTT |
| --- | --- | --- | --- | --- | --- |
| staff release | K = 1 | 3 → 3 | 7.688 → 7.548 ms, 1.02× (CI 0.95–1.05) | 1.00× (CI 0.90–1.14) | 104 ms → 104 ms |
| staff release | K = 2 | 6 → 3 | 13.419 → 11.347 ms, 1.18× (CI 1.12–1.26) | 1.20× (CI 1.15–1.26) | 207 ms → 108 ms |
| staff release | K = 3 | 9 → 3 | 17.754 → 14.586 ms, 1.22× (CI 1.15–1.28) | 1.33× (CI 1.21–1.38) | 308 ms → 111 ms |
| staff release | K = 10 | 30 → 3 | 54.070 → 35.326 ms, 1.53× (CI 1.42–1.58) | 1.40× (CI 1.32–1.46) | 1.02 s → 132 ms |
| staff rejection | K = 1 | 2 → 2 | 0.534 → 0.620 ms, 0.86× (CI 0.80–1.00) | 1.01× (CI 0.92–1.04) | 64.9 ms → 65.0 ms |
| staff rejection | K = 2 | 4 → 2 | 0.969 → 0.634 ms, 1.53× (CI 1.41–1.65) | 1.56× (CI 1.46–1.66) | 130 ms → 65.0 ms |
| staff rejection | K = 3 | 6 → 2 | 1.354 → 0.632 ms, 2.14× (CI 2.02–2.24) | 2.12× (CI 2.01–2.23) | 195 ms → 65.0 ms |
| staff rejection | K = 10 | 20 → 2 | 4.128 → 0.765 ms, 5.40× (CI 5.21–5.79) | 6.00× (CI 5.57–6.42) | 648 ms → 65.2 ms |
| give reservations back | K = 1 | 1 → 1 | 0.293 → 0.314 ms, 0.93× (CI 0.83–1.21) | 0.98× (CI 0.94–1.04) | 32.5 ms → 32.5 ms |
| give reservations back | K = 2 | 2 → 1 | 0.511 → 0.517 ms, 0.99× (CI 0.89–1.08) | 1.03× (CI 0.98–1.11) | 64.9 ms → 32.7 ms |
| give reservations back | K = 3 | 3 → 1 | 0.726 → 0.523 ms, 1.39× (CI 1.28–1.46) | 1.44× (CI 1.31–1.50) | 97.3 ms → 32.7 ms |
| give reservations back | K = 10 | 10 → 1 | 2.136 → 0.666 ms, 3.21× (CI 2.96–3.45) | 4.00× (CI 3.66–4.25) | 324 ms → 32.9 ms |
| commitment check | K = 1 | 1 → 1 | 6.658 → 6.784 ms, 0.98× (CI 0.93–1.03) | 0.93× (CI 0.87–1.04) | 38.9 ms → 39.0 ms |
| commitment check | K = 2 | 2 → 1 | 12.220 → 10.704 ms, 1.14× (CI 1.08–1.20) | 1.20× (CI 1.09–1.33) | 76.6 ms → 42.9 ms |
| commitment check | K = 3 | 3 → 1 | 17.736 → 14.306 ms, 1.24× (CI 1.19–1.37) | 1.21× (CI 1.17–1.25) | 114 ms → 46.5 ms |
| commitment check | K = 10 | 10 → 1 | 55.246 → 42.252 ms, 1.31× (CI 1.18–1.36) | 1.36× (CI 1.30–1.43) | 377 ms → 74.5 ms |

- Faster with 95% confidence in 22/32 comparisons; slower in 0. K = 1 sends the same statements in both versions.

**Whole actions (statements counted by driving the real server over HTTP at 05ef765 and after, local copy of the live schema, fictional data):**
- A release saves 3(K − 1), a staff rejection 2(K − 1), a cancellation, withdrawal or professor rejection K − 1, the nightly job K − 1 per expired request. A 2-item release goes 31 → 28; the job with three expired requests of 1, 2 and 3 items goes 37 → 34.
- Live, read-only on 23 Dec: 26 requests with items (1 Borrowed × 2; 5 Expired × 1; 2 Expired × 2; 2 Rejected × 1; 1 Rejected × 2; 10 Returned × 1; 5 Returned × 2); none has more than 2 items; no serialized assets. Averaged over the 16 released requests a release saves 1.12 statements, about 36.2 ms at the measured round trip (model). Small today; it grows per item.

**Network (model, not measured from production):** modelled time = local median + statements × round trip.
- From this PC to the live Supabase pooler, `SELECT 1` takes a median of 32.2 ms (p95 37.6 ms, 60 runs, read-only, 2026-12-22 20:30 UTC).
- The Vercel function's region is not in the repository, so the production round trip is unknown.

Tests on 23 Dec:
- Server `npm test`: 221 passed.
- `test:sql:handover`: 9 passed, both index states, covering:
  - the multi-item commitment query against the single-item one for every item, including malformed bookings and a backwards date range;
  - status changes for 1, 2 and 10 items, a repeated item, serialized and bulk items together, every refusal on the second item, short counters;
  - giving back 1, 2 and 10 items, one or two short items, a missing row;
  - two sessions: lock order (lowest id held and moved to the end of the heap) and a concurrent committed change kept.
- It caught 15 of 15 deliberate mutations; the no-op control passed.
- The process harness (263 checks over every role) passes against the changed server.

Not timed: lock waiting, COMMIT, serialized assets. Not changed: returns (`processBorrowingReturn`) still write per item; the global closure lock (round 7 finding).

Raw report (locally ignored, `research/sql-results/`): `handover-2026-12-22T20-02-15-167Z-3b4850.json` — SHA-256 `93a48bf82dcb7f849ca19f117d234bfb7408c2ce52d70e7e3d1b1d4f439f3412`

Report and data (outside the repo, `Projects/Optimized docu/`): `LMO-SQL-Optimization-Round8-Report-2026-12-23.docx` (SHA-256 `e8912572942f0eaf0fcdde7673dfba17f5f180db6c2127ed8e7b22cafd6f5885`), `LMO-SQL-Optimization-Round8-Data-2026-12-23.xlsx` (SHA-256 `16b2bbdd0736c7a7bae9b6644b5237129a2f5039cad4e05d1f96ad9c9864383a`). Build scripts, statement counts, the round-trip measurement and the presentation demo (`demo/live-demo.js`, tested output alongside) are in `report-build-2026-12-23-round8/`.

## Round 7 — December 23, 2026: the borrowing write path

The actions people wait for sent part of their work one statement per row, each a round trip inside a transaction that holds locks:
- `lockClosureDates` (`server/utils/calendarClosures.js`), called by `findClosure` in all six borrowing paths (submission, approval, reschedule, staff status change), took the global closure lock and one lock per date with one statement each: 1 + D statements. It now takes the same keys in the same order in one statement (`SELECT count(pg_advisory_xact_lock(hashtextextended(lock_key, 0))) FROM unnest($1::text[])`).
- A submission (`withValidation` in `server/controllers/borrowController.js`) inserted and reserved each item with two statements: 2K. `reserveRequestItems` now sends one `INSERT … SELECT FROM unnest(...) WITH ORDINALITY` and one `UPDATE … FROM` for two or more items. One item keeps the original two statements: batching saved nothing there and measured slower (0.46 → 0.64 ms locally in a first, discarded run).
- Confirming a closure (`createClosure` in `server/controllers/closureController.js`) inserted each notice separately. `notifyClosureImpact` now inserts them in one statement, with the same rows in the same order; a single notice keeps the original INSERT.

The lock statement stays separate from the closure SELECT on purpose. In READ COMMITTED a statement's snapshot is taken before it waits for a lock, so a combined statement would miss a closure committed while it waited. The integration test shows both cases.

The originals are kept in `server/benchmarks/borrowWritePathBaseline.js`, copied from 8d8dccb. No migration is needed.

Harness `benchmarks/borrowWritePath.js` (`npm run benchmark:sql:writepath`, support in `borrowWritePathSupport.js`):
- It calls each piece of code as the app does, inside a rolled-back transaction on one pooled connection, counting statements.
- The live inventory triggers (the low-stock alert, and the audit trigger's API no-op) are reproduced.
- Before timing, the locks held (`pg_locks`), the rows written and the return values were identical in every workload.

| Code | Size | Statements | Live indexes A → B, A ÷ B | + 050–052 C ÷ D | Modelled at 35.2 ms RTT |
| --- | --- | --- | --- | --- | --- |
| closure check | D = 1 | 3 → 2 | 0.800 → 0.648 ms, 1.23× (CI 1.13–1.30) | 1.12× (CI 1.08–1.18) | 106 ms → 71.0 ms |
| closure check | D = 3 | 5 → 2 | 1.073 → 0.680 ms, 1.58× (CI 1.46–1.71) | 1.50× (CI 1.43–1.60) | 177 ms → 71.0 ms |
| closure check | D = 7 | 9 → 2 | 1.525 → 0.636 ms, 2.40× (CI 2.23–2.54) | 2.33× (CI 2.27–2.41) | 318 ms → 70.9 ms |
| closure check | D = 31 | 33 → 2 | 4.865 → 0.667 ms, 7.30× (CI 6.68–7.55) | 6.81× (CI 6.64–7.12) | 1.16 s → 71.0 ms |
| item writes | K = 1 | 2 → 2 | 0.440 → 0.447 ms, 0.98× (CI 0.92–1.03) | 1.00× (CI 0.95–1.04) | 70.7 ms → 70.8 ms |
| item writes | K = 2 | 4 → 2 | 0.854 → 0.640 ms, 1.33× (CI 1.24–1.43) | 1.24× (CI 1.16–1.27) | 141 ms → 70.9 ms |
| item writes | K = 3 | 6 → 2 | 1.156 → 0.683 ms, 1.69× (CI 1.61–1.81) | 1.76× (CI 1.65–1.83) | 212 ms → 71.0 ms |
| item writes | K = 10 | 20 → 2 | 3.597 → 0.794 ms, 4.53× (CI 4.31–4.81) | 4.33× (CI 3.95–4.62) | 707 ms → 71.1 ms |
| closure notices | R = 1 | 2 → 1 | 0.549 → 0.487 ms, 1.13× (CI 1.00–1.23) | 1.13× (CI 1.06–1.19) | 70.9 ms → 35.6 ms |
| closure notices | R = 10 | 15 → 1 | 2.930 → 0.650 ms, 4.51× (CI 3.99–4.77) | 4.21× (CI 3.80–4.80) | 530 ms → 35.8 ms |
| closure notices | R = 100 | 170 → 1 | 29.981 → 3.517 ms, 8.52× (CI 7.79–9.16) | 8.73× (CI 7.94–9.85) | 6.01 s → 38.7 ms |
| closure notices | R = 1,000 | 1,667 → 1 | 274.112 → 17.781 ms, 15.4× (CI 11.61–16.95) | 16.8× (CI 15.17–17.14) | 58.87 s → 52.9 ms |

- Faster with 95% confidence in 21/24 comparisons; slower in 0. The rest show no clear difference: the single-row paths (identical statements) and the smallest sizes.

**Whole actions (statements counted by running the real controllers at 8d8dccb and after, against a recording stand-in):**
- A submission saves exactly D + 2(K − 1) statements. A 3-date, 1-item request goes 24 → 21.
- Over the 26 live requests (mean 4.27 dates and 1.35 items, read-only on 23 Dec), the average saving is 5.0 statements, about 174 ms at the measured round trip (model).
- Approvals, reschedules and staff status changes save D each.

**Finding, not changed:** every borrowing action takes `calendar-closures:global` in exclusive mode and holds it to COMMIT, so submissions, approvals, reschedules and status changes run one at a time system-wide. This round shortens each one's hold by the statements it saves after the lock. Making borrowing actions take the key shared (closures keep it exclusive) is a behaviour change that needs a concurrency test and a team decision.

**Network (model, not measured from production):** modelled time = local median + statements × round trip.
- From this PC to the live Supabase pooler, `SELECT 1` takes a median of 35.2 ms (p95 36.8 ms, 60 runs, read-only, 2026-12-22 18:09 UTC = 23 Dec Manila).
- The Vercel function's region is not in the repository, so the production round trip is unknown.

Tests on 23 Dec:
- Server `npm test`: 219 passed.
- `test:sql:writepath`: 9 passed, both index states, covering:
  - locks for 1, 3, 31 and 61 dates (capped at 31), overlapping closures, an invalid range;
  - lock-wait visibility;
  - 1, 2 and 10 items, items crossing the low-stock threshold, the same item twice;
  - notices for 0, 1, 3 and 60 requests, with a borrowed request, a request without a student and one without a professor.
- It caught 10 of 11 deliberate mutations. The survivor (dropping `ORDER BY ord`) cannot be observed, because `unnest` already keeps array order.
- Live database, read-only: column types; the triggers on `inventory` (audit, low-stock); request shapes.

Raw report (locally ignored, `research/sql-results/`): `borrow-write-path-2026-12-22T17-59-36-501Z-256c26.json` — SHA-256 `90f91f63154da8fdefc37539b43f78c694c2bcc3bf6d11ddf2a1a81fc25c96b0`

Report and data (outside the repo, `Projects/Optimized docu/`): `LMO-SQL-Optimization-Round7-Report-2026-12-23.docx` (SHA-256 `fdb39012ac47119d02104d251e141b8a16f4962defc16600543aebb7030509cc`), `LMO-SQL-Optimization-Round7-Data-2026-12-23.xlsx` (SHA-256 `5b1d20d8195d4b9ba2160fc4950b3339ace1518feb0ec05910977366a2cba476`). Build scripts, statement counts, the round-trip measurement and the presentation demo (`demo/live-demo.js`, tested output alongside) are in `report-build-2026-12-23-round7/`.

## Round 6 — December 23, 2026: the daily overdue job

The Vercel cron (`GET /api/jobs/overdue`, 00:00 UTC) sent its writes one statement per request inside a locking transaction. `processOverdueBorrowings` (in `server/controllers/overdueController.js`) sent 3 statements per overdue request (student notice, staff notices, update). On first detection it also sent a case insert, one audit INSERT per case, and a detected-audit row. `processUpcomingDeadlines` sent 1 INSERT per reminder. Both now send a fixed number of statements: the overdue step 7 (6 when everything was detected before), reminders 5.

- The messages and keys are still built in JavaScript and passed as arrays (`unnest(...) WITH ORDINALITY`).
- One `INSERT … SELECT` writes the student and staff notices (cross join with active professors and admins).
- One statement writes the cases with `LEFT JOIN LATERAL` return sums, and a data-modifying CTE writes their audit rows plus the detected rows in the original order.
- `UPDATE … WHERE id = ANY($1)` marks the requests.

The original is kept byte for byte in `server/benchmarks/overdueJobBaseline.js`. No migration is needed.

Harness `benchmarks/overdueJob.js` (`npm run benchmark:sql:job`, support in `overdueJobSupport.js`):
- It calls the job functions as the controller does, through a one-connection pool wrapper. The wrapper counts statements, re-points `public.`, and turns COMMIT into an in-transaction snapshot followed by ROLLBACK, so every run starts from the same rows.
- Design: {original, set-based} × {live indexes, + 050–052} × N = 10, 100, 1,000 overdue requests × {first detection, next day, same-day rerun}, on 100,000 synthetic requests with 41 active professors and admins. Reminders are measured once per index state.
- Written rows and return values were identical in every workload before timing.

| N | State | Statements | Live indexes A → B, A ÷ B | + 050–052 C ÷ D | Modelled at 31.5 ms RTT |
| --- | --- | --- | --- | --- | --- |
| 10 | first detection | 66 → 7 | 107 ms → 28.7 ms, 3.74× (CI 3.62–4.04) | 3.54× (CI 3.32–3.74) | 2.19 s → 249 ms |
| 10 | next day | 34 → 6 | 47.3 ms → 13.1 ms, 3.60× (CI 3.38–4.28) | 3.53× (CI 3.39–3.66) | 1.12 s → 202 ms |
| 10 | same-day rerun | 34 → 6 | 32.0 ms → 6.2 ms, 5.18× (CI 4.88–5.28) | 5.04× (CI 4.89–5.29) | 1.10 s → 195 ms |
| 100 | first detection | 670 → 7 | 960 ms → 81.7 ms, 11.7× (CI 10.86–12.58) | 7.21× (CI 6.93–7.37) | 22.07 s → 302 ms |
| 100 | next day | 304 → 6 | 437 ms → 63.7 ms, 6.85× (CI 6.16–7.50) | 6.53× (CI 6.16–6.93) | 10.01 s → 253 ms |
| 100 | same-day rerun | 304 → 6 | 332 ms → 28.1 ms, 11.8× (CI 11.15–12.55) | 11.7× (CI 10.87–12.04) | 9.91 s → 217 ms |
| 1,000 | first detection | 6,775 → 7 | 9.06 s → 936 ms, 9.68× (3 runs, no CI) | 4.97× (CI 3.81–5.82) | 222.52 s → 1.16 s |
| 1,000 | next day | 3,004 → 6 | 3.91 s → 949 ms, 4.12× (CI 3.46–4.97) | 4.25× (CI 3.49–4.65) | 98.56 s → 1.14 s |
| 1,000 | same-day rerun | 3,004 → 6 | 2.71 s → 220 ms, 12.3× (CI 11.91–12.64) | 12.3× (CI 11.62–13.08) | 97.36 s → 409 ms |
| 3,060 reminders | first run | 3,064 → 5 | 10.59 s → 9.92 s, 1.07× (3 runs, no CI) | 7.81× (CI 7.21–8.13) | 107.12 s → 10.08 s |

- Faster with 95% confidence in 19/19 comparisons that have an interval; slower in 0. Runs over 5 s get only 3 timed runs, so no interval.
- Ratios below 1: none.
- Without 050, the original's per-request case insert reads all of `borrow_request_items` (live has no `request_id` index). That is why its lead is larger under the live indexes.

**Network (model, not measured from production):** modelled time = local median + statements × round trip.
- From this PC to the live Supabase pooler (ap-southeast-1), `SELECT 1` takes a median of 31.5 ms (p95 37.0 ms, 60 runs, read-only).
- The Vercel function's region is set in the dashboard, not the repo, so the production round trip is unknown.
- Statement counts are exact: the original sends 4 + 3N, plus 2N + cases on the first day.

**Found by the equivalence test:** an item listed twice on one request (the live schema allows it) made the first rewrite create the case from the other row. The cases are now ordered by `inventory_id, item.id`, which matches the original's item-id read order.

Tests on 23 Dec:
- Server `npm test`: 211 passed (unit tests rewritten for arrays, fixed statement counts, no writes when idle).
- `test:sql:job`: both index states, edge cases (no student account, 1 day, returned items, existing case, duplicate item, no items, notice already sent, reminders today and ahead), first/next day/rerun/reminders/idle, identical rows. It caught 7 of 8 deliberate mutations; the 8th (dropping `GREATEST(...,1)`) is an equivalent mutant.
- Live database, read-only: no triggers on the job's tables; 1 overdue request and 7 active professors and admins on 23 Dec.

Raw report (locally ignored, `research/sql-results/`): `overdue-job-2026-12-22T16-53-47-539Z-068283.json` — SHA-256 `0150dde38117183c90a3e11c85761e0d9783ef072f3bec47f7dfc518970c1cbf`

Report and data (outside the repo, `Projects/Optimized docu/`): `LMO-SQL-Optimization-Round6-Report-2026-12-23.docx` (SHA-256 `5fe39730e7109f368285c138841f0bcc1ccc1b2c5a245ff37e0c1faa93e864d5`), `LMO-SQL-Optimization-Round6-Data-2026-12-23.xlsx` (SHA-256 `dc91dcf0b1ab3d6fad20463ec2a7b89e87c4c16edfc372de7b84e25f31e7909d`); build scripts, the round-trip measurement and the presentation demo (`demo/live-demo.js`, tested output alongside) in `report-build-2026-12-23-round6/`.

## Round 5 — December 22–23, 2026: row-level security on the browser's Supabase reads

The browser reads `calendar_events` (student and admin Calendar), `inventory` (Borrowing, admin Inventory, Hero, LowStockAlerts), `laboratory_rooms` (admin Calendar) and `profiles` (AuthContext) directly through supabase-js, so every row passes the table's SELECT policy. The live policies call the SECURITY DEFINER helpers `current_user_role()`, `current_user_department_id()` and `current_user_is_active()` directly; PostgreSQL cannot inline them, so they (and their `profiles` lookup) run once per row checked. Migration `server/migrations/053_rls_initplan_policies.sql` rewrites the calendar, inventory and rooms policies with each call as `(select …)` (an InitPlan, once per query); the rules are otherwise the live text exactly. The student and admin calendars also stopped reading every event: they send `.gte("event_date", from)` with `from = eventWindowStart(...)` (earliest of month-grid start, selected week start, today), with a stale-load guard.

Harness: RLS mode (`benchmarks/postgrestReads.js`, PostgREST-shaped SQL with `json_agg`; `SET ROLE lmo_bench_authenticated` + `request.jwt.claims`; live helpers and `auth.uid()` recreated in the schema; the four live policies stored in `appQuerySupport.js`, identical to live `pg_policies` after normalization). 2 × 2 = {every event, windowed} × {live policies and indexes, + 050–052 indexes and 053}; for inventory, rooms and profile the request is the same in both rows (A ÷ B and C ÷ D are same-SQL noise checks).

| Calendar (100,000 requests, 143,332 events) | Events sent | 053 alone A ÷ C | Window under 053 C ÷ D | Before → after A ÷ D |
| --- | --- | --- | --- | --- |
| Student calendar, this month | 12,518 → 2,286 | 17.3× | 3.26× | 56.3× (1.72 s → 30.6 ms), CI 53.49–57.95 |
| Student calendar, 6 months back | 12,518 → 7,240 | 17.4× | 1.52× | 26.5× (1.73 s → 65.4 ms), CI 25.80–27.10 |
| Staff calendar, this month | 12,514 → 2,284 | 17.7× | 3.39× | 60.0× (1.72 s → 28.7 ms), CI 57.93–60.73 |
| Admin calendar, this month | 143,332 → 50,365 | 4.06× | 2.50× | 10.1× (2.26 s → 223 ms), CI 9.92–10.31 |
| Admin calendar, 6 months back | 143,332 → 96,162 | 4.09× | 1.39× | 5.68× (2.35 s → 413 ms), CI 5.48–5.77 |

Over all sizes 053 is faster with 95% confidence in 15/15 calendar workloads and the window in 15/15. Small tables at 100,000 (A ÷ C): inventory student 2.74× (CI 2.64–2.84); inventory staff 2.97× (CI 2.74–3.10); inventory admin 2.70× (CI 2.61–2.80); rooms staff 1.39× (CI 1.37–1.41); rooms admin 1.31× (CI 1.30–1.33); profile student 1.03× (CI 1.02–1.03); profile admin 1.01× (CI 1.00–1.02). Intervals wholly below 1 in the final run: profile 10,000 Admin A ÷ D 0.99× (CI 0.98–1.00) (053 does not touch the profiles policy, so this is drift between the two passes; profile A ÷ C over all sizes spans the drift band).

**Profiles left out on evidence:** a first run with `profiles_read_self` also wrapped made the own-profile read (one row by primary key; the live policy never calls the role helper for it) slower: 0.84× admin (CI 0.77–0.89), 0.93× student (CI 0.90–0.97), about +0.05 ms. 053 therefore leaves it as it is and the benchmark was re-run.

**Not applied to the live database** (nor 050–052). **Policy drift:** live `calendar_read_authenticated` is migration 013's rule; repo migration 030 is not on the live database, and its rule (`current_user_role() <> 'staff' or …`) would let students read every event. 053 keeps the live rule; decide which rule is intended before applying either (whichever is kept should use `(select …)`).

Behaviour change: the calendars' Schedule view now starts at the window instead of the oldest event. Browser check (mocked endpoints, before vs after): same event marks and upcoming items in month view; requests `event_date=gte.2026-11-29` on load, `gte.2026-11-01` / `gte.2026-09-27` when going back. Not changed: professors see all departments' events (existing rule).

Tests on 22–23 Dec: server `npm test` 207 passed; `test:sql:rls` (10 user kinds × 4 tables × both policy sets, windowed calendar vs reference) passed and caught 3 deliberate 053 mutations (as did the unit test); `test:sql:app`, `test:sql`, `test:sql:permanent`, `test:sql:peak` passed; client `npm test` 20 passed, lint clean, build OK. Not done: Supabase/PostgREST run (exact SQL modelled), HTTP/network, realtime policy checks.

Raw reports (locally ignored, `research/sql-results/`): final `app-queries-2026-12-22T16-17-26-760Z-efe2e1.json` — SHA-256 `f7c46172bb34ab5bbe3c60656e7d267ac30f54184fc045ed4572794b474d757c`; first run (profiles wrapped) `app-queries-2026-12-22T15-59-54-230Z-0c76b9.json` — SHA-256 `4f6f0707167b0c463ea30b7ccd97d7a371bc3054bf6b2cc3bf232f8e5673bc4d`

Report and data (outside the repo, `Projects/Optimized docu/`): `LMO-SQL-Optimization-Round5-Report-2026-12-23.docx` (SHA-256 `d4799012ac0c8b6a3eec15517bc722329e013da60ff3522e49704f1298034efe`), `LMO-SQL-Optimization-Round5-Data-2026-12-23.xlsx` (SHA-256 `15f5aa8f64eee7c034aabf6e7ad6f57bbad9572fbe73048aff405fb24c67a0c8`); build scripts and the presentation demo (`demo/live-demo.sql`, tested output alongside) in `report-build-2026-12-22-round5/`.

## Round 4 — December 22, 2026: calendar event feed

`GET /api/calendar/events` (`calendarController.listEvents`, professor Dashboard and Calendar via `useProfessorData`) returned every calendar event ever recorded, on every page load and every realtime change; the Calendar also loaded twice per visit. It now accepts optional `from`/`to` (YYYY-MM-DD; malformed or `from` after `to` → 422 `INVALID_DATE_RANGE`); without them it returns exactly what it did before. The SQL lives in `server/utils/calendarEventQueries.js`: window applied before the join and sort, department check on requests as `EXISTS`. The Dashboard sends `from=today` (Manila), the Calendar the Sunday of the week holding the 1st of the shown month (`calendarWindowStart`), and the duplicate load is removed.

Harness: windowed mode. The original gets its two parameters and returns every event; the windowed rows must equal `reference` (the original's rows cut to the window), checked in all 36 workloads, in both index states. 2 × 2 = {original, windowed} × {live indexes, + migrations 050, 051, 052}; 30 runs per cell.

| Workload (100,000 requests, 143,332 events) | Events sent | Before → after (A ÷ D) |
| --- | --- | --- |
| Professor dashboard (from today) | 143,332 → 26,111 (−82% JSON) | 5.48× (691 → 126 ms) |
| Professor calendar, this month | 143,332 → 50,118 (−65%) | 3.01× (734 → 244 ms), CI 2.83–3.07 |
| Professor calendar, 6 months back | 143,332 → 95,923 (−33%) | 1.59× |
| Staff (department 3), this month | 18,536 → 6,466 (−66%) | 3.69× |
| No window, professor / staff | unchanged | C ÷ D 1.00–1.03× / 1.10–1.28× (all sizes) |

Window C ÷ D faster with 95% confidence in 12/12 windowed workloads, slower in 0. **Regression (cross-pass):** at 10,000 requests the *original* staff no-window query got slower with the new indexes (A ÷ C 0.88×, CI 0.82–0.93, 15.5 → 17.6 ms) because migration 050's department index changes its borrow_requests read to an index-only scan; at 100,000 it is 1.05×, and the app's query in that state takes 13.8 ms.

Migration `server/migrations/052_calendar_event_order_index.sql`: `calendar_events(event_date, start_time nulls first, id)`, 5.6 MB at 100,000 requests; independent of 050/051. It removes the sort and halves PostgreSQL execution time (original 1.91–2.85×) but changes client-observed time only 1.02–1.07× (row transfer dominates), so it is **optional**. **Not applied to the live database** (nor 050, 051).

Behaviour change: the professor Calendar's schedule list now starts at the shown month (going back loads the wider window). Browser check (mocked API): Dashboard → 1 request `?from=2026-12-22`; Calendar → 1 request `?from=2026-11-29` (was 2 unbounded); Dashboard figures unchanged. Not changed: student/admin calendars read `calendar_events` directly via supabase-js, unbounded (follow-up); professors see all departments' events (existing access rule, worth a separate review).

Tests on 22 Dec: server `npm test` 203 passed; `test:sql:app` (edge windows: one-day, to-only, empty, outside data, dept 99/null), `test:sql`, `test:sql:permanent`, `test:sql:peak` passed; client `npm test` 19 passed, build OK. Not done: Supabase run, network/JSON encoding/browser parse time, concurrency, index write overhead.

Raw report (locally ignored, `research/sql-results/`): `app-queries-2026-12-22T14-32-13-584Z-92bb3c.json` — SHA-256 `48269681a35a325a7d0d8ddf25bd6d40d29ee47d6794cd16a888e8a9c2e96f60`

Report and data (outside the repo, `Projects/Optimized docu/`): `LMO-SQL-Optimization-Round4-Report-2026-12-22.docx` (SHA-256 `d94a91b4ef5cbaf586961ca561328a039b2f511ae8d0c8754a8b7be0e339331e`), `LMO-SQL-Optimization-Round4-Data-2026-12-22.xlsx` (SHA-256 `811f682797eb2643620858e92270d7bda941fecf93dca8eb333e8ad1634f1be3`); build scripts and the presentation demo (`demo/live-demo.sql`, tested output alongside) in `report-build-2026-12-22-round4/`.

## Round 3 — December 22, 2026: reports summary

`GET /api/reports/summary` (`reportController.reportSummary`, admin Dashboard and Reports page) runs six statements; their SQL now lives in `server/utils/reportSummaryQueries.js` and the controller calls `appQuery(name)`. Four were rewritten; status counts and most-borrowed are unchanged. Same harness and 2 × 2 design as round 2, now {original, optimized} × {live indexes, + migrations 050 and 051}: all 168 cells returned identical results in both index states; every statement ran under 1 s, so every cell has 30 timed runs.

| Statement | Change | Result at 100,000 requests (before → after) |
| --- | --- | --- |
| Summary totals | sargable Manila date ranges for receipts, maintenance and "returned today"; three receipt counts → one pass with FILTER; department check as `EXISTS` only when a department is given (FK, migration 024); range CTE keeps 3 columns | 2.95–6.25× (admin YTD 366 → 124 ms); rewrite with indexes (C ÷ D) 3.15–3.89×, faster in 12/12 workloads |
| Monthly chart | count per month first, then join the month list | 1.99–2.35×; department view unchanged by the rewrite (1.10×) |
| Recent requests | newest 5 first (`LIMIT` before the item list) + index on `created_at` | 51–272× (admin YTD 203 → 0.75 ms) |
| Upcoming borrowings | next 5 first, units per request by subquery (needs migration 050's items index) | 4.5–17.3×; rewrite alone without 050 only 1.07× for the admin |
| Whole page (six statements, `Promise.all`) | pool of 1 = production on Vercel; pool of 10 = long-running server | pool 1: 3.21–4.74× (admin YTD 735 → 205 ms); pool 10: 3.04–5.77× |

Migration `server/migrations/051_report_summary_indexes.sql`: `borrowing_return_items(created_at)` and `borrow_requests(created_at desc, id desc)`, 3.7 MB at 100,000 requests. **Not applied to the live database** (nor is 050); needs approval, 050 first. Candidates profiled and rejected: `borrow_requests(borrow_date)`, `transaction_receipts(created_at)`.

Correctness: `test:sql:app` now covers the report queries in both index states, with receipts, return batches and maintenance records stamped exactly at Manila midnight and 1 µs before, and "returned today" rows at today's and tomorrow's midnight; it fails if the range end is changed to `<=` or the today start to `>` (checked). `utils/reportSummaryQueries.test.js` pins all ten SQL hashes (the six originals equal the SQL removed from the controller). Tests on 22 Dec: `npm test` 197 passed; `test:sql:app`, `test:sql`, `test:sql:permanent`, `test:sql:peak` passed. Not done: Supabase run, concurrency, index write overhead, endpoint run against the live database.

Raw reports (locally ignored, `research/sql-results/`):
- `app-queries-2026-12-22T12-44-35-506Z-b8daa2.json` — SHA-256 `04ded6fee5400fad4faf2640069475f2926c55acb24bdb578f3698e9ff3a3332`
- `report-page-2026-12-22T12-50-15-369Z-77933e.json` — SHA-256 `b6a9efde6449d1a2dd64a78c9dd2fa8b4b5048f177ab0962c653f8b531ac5eb0`

Report and data (outside the repo, `Projects/Optimized docu/`): `LMO-SQL-Optimization-Round3-Report-2026-12-22.docx` (SHA-256 `1d957847c8920fe547bc9d875231615fc933de96bbb54f45e459272f84b406a5`), `LMO-SQL-Optimization-Round3-Data-2026-12-22.xlsx` (SHA-256 `3413b50f976e94d4573e11e454260eb19aabf1b25ceed9c46841bfe0d0ef2610`); build scripts and the presentation demo (`demo/live-demo.sql`, tested output alongside) in `report-build-2026-12-22-round3/`.

## Round 2 — December 22, 2026

Five more queries optimized and measured on the local benchmark PostgreSQL 17.11 (Supabase-matched settings, autocommit). Every workload is a 2 × 2 grid {original, optimized SQL} × {live indexes, + migration 050} on the same data, with results compared row by row before timing (152 of 156 cells compared and identical; the 4 others timed out at 60 s with the live indexes).

| Query (call site) | Change | Result at 100,000 requests |
| --- | --- | --- |
| Borrowing list (`borrowController.listBorrowRequests`) | `utils/borrowRequestListQueries.js` optimized + 3 indexes | student 19.7×, professor 211× (29.8 s → 141 ms), staff/admin from > 60 s to 0.59 s / 4.4 s; rewrite alone with indexes 1.06–9.2× |
| Notifications (`notificationController.listNotifications`) | `utils/notificationQueries.js`: window count → scalar count | admin 84× / 12.6× (rewrite, C ÷ D); small lists ~0.04 ms slower |
| Audit log (`auditController.listAuditLogs`) | `utils/auditLogQueries.js` (+ search form) + 1 index | page 1 14.7×, page 200 19.7×, action filter 56×; text search unchanged |
| Deadline reminders (`overdueController.processUpcomingDeadlines`) | index only; app keeps the original SQL | 311× (9.1 s → 29 ms); the rewrite was 9–11% slower with the index and is not used |
| Commitments (`borrowController.loadValidationContext`) | `perCandidateIndexed`: no `inventory_id::text` cast, ids cleaned by `canonicalInventoryIds` | vs Dec 8: no-match 40–43×, one item 1.3–4.1×, 10-item whole month 0.71–0.94× (slower; parallel-worker trade-off) |

Migration `server/migrations/050_query_performance_indexes.sql` (4 `CREATE INDEX IF NOT EXISTS`) is **not applied to the live database**; applying it needs approval. Method change: both harnesses now time in autocommit, because inside an explicit transaction the previous statement's portal clean-up (~5 ms after a heavy query) was charged to the next statement.

Tests on 22 Dec: `npm test` 192 passed; `test:sql:app`, `test:sql:permanent`, `test:sql`, `test:sql:peak` passed on the local benchmark database. Not done: Supabase confirmation run, concurrency, write overhead of the new indexes, end-to-end API run against the live database.

Raw reports (locally ignored, `research/sql-results/`):
- `app-queries-2026-12-22T11-07-53-781Z-dca5df.json` — SHA-256 `d045183367898439807f619591edaa7ba4b7add0ef986549d76c9c635afa81ac`
- `permanent-2026-12-22T11-04-19-074Z-059356.json` — SHA-256 `79776632b8c9e0509b62ce3e30179a28ba7e99a47f05bf27f04a414c180b6b1a`
- Rejected first commitments design: `permanent-2026-12-22T10-26-07-164Z-9170a4.json` — SHA-256 `f1d1b867a40768a14df4904c6c405440215999fbedb80d2f53c1f208e992c6cc`

Report and data (outside the repo, `Projects/Optimized docu/`): `LMO-SQL-Optimization-Round2-Report-2026-12-22.docx` (SHA-256 `7e3d9d03de4b8c8cdefaeedaa48ba494a56f9bd8fdf162f5ea122919aeaa2d90`), `LMO-SQL-Optimization-Round2-Data-2026-12-22.xlsx` (SHA-256 `db96da7285fc3d1f3f30e9de60d7ece4fa7403d55d781544db418d9688fcafad`); build scripts and the presentation demo (`demo/live-demo.sql`) in `report-build-2026-12-22/`.

## Evidence — November 5, 2026

Connection to the disposable Supabase test project now works. `npm run test:sql` passed its PostgreSQL equivalence test (1 passed, 0 failed, 0 skipped). This verifies the implemented fixture cases, not all possible data or concurrent behavior.

The 1,000-request smoke run completed 8 scenarios with 3 measured repetitions and 1 warm-up per strategy. The larger run completed **24 scenarios** (1,000/10,000/100,000 requests × uniform/hot-item distributions × four query shapes), using seed 42, 5 warm-ups and 30 measured repetitions per strategy: **2,160 measured executions**. Each scenario's equivalence checks passed. Cleanup reports `rolled back and disconnected`.

Raw full-run report (locally ignored): `research/sql-results/commitments-2026-11-05T15-06-30-781Z-ce75c7.json`.
SHA-256: `302e71c3f11fa9dbfe71a8802e287b6f205b81082b9eab38b671ed1d2f41e554`.
Smoke report: `research/sql-results/commitments-2026-11-05T15-06-02-908Z-21d1c1.json`.

Full-run timestamps: 2026-11-05 23:06:30–23:13:42 UTC+08:00. Database: PostgreSQL 17.11, work_mem 2184kB, shared_buffers 224MB, temp_buffers 8MB, JIT off. **The observed server statement_timeout was 2min**, despite the client constructor's 30-second option; use the recorded server setting when reporting this run. Database hardware/tier was not independently established.

Selected actual median client-observed query latencies in milliseconds:

| Requests | Distribution / query | Baseline | Restricted | Per-candidate |
| --- | --- | ---: | ---: | ---: |
| 1,000 | uniform / one-item narrow | 93.46 | 93.13 | 92.82 |
| 10,000 | uniform / ten-items narrow | 104.51 | 97.79 | 97.24 |
| 10,000 | hot-item / ten-items wide | 124.89 | 137.81 | 127.04 |
| 100,000 | uniform / ten-items narrow | 160.91 | 152.38 | 146.69 |
| 100,000 | hot-item / one-item narrow | 367.48 | 421.06 | 314.23 |
| 100,000 | hot-item / ten-items wide | 389.82 | 807.93 | 468.18 |

Interpretation: per-candidate lookup has lower observed medians in several selective workloads; the original is faster in the hot-item wide-window cases. Restricted aggregation is not universally faster and regresses substantially in the largest hot-item wide case. Small differences near the no-match latency floor should not be treated as established algorithmic wins. Results include transport/driver time; separately captured EXPLAIN timings are instrumented single observations, not the 30-run latency distribution. The JSON retains all raw samples, p95/IQR summaries and plans.

This is preliminary, single-seed, warm temporary-table evidence, not proof of production speedup, average/worst-case bounds, statistical significance, or effective adaptive selection. Repeat with additional seeds and representative permanent tables before selecting a production strategy. Production remains on the baseline. Earlier dated status sections below are historical.

## Status — October 24, 2026

Phase 1 is implemented: original SQL extracted into a backend module, two experimental alternatives, database equivalence tests, and a reproducible benchmark harness. **No database performance measurements or verified speedup exist yet.** Production explicitly calls `queryFor("baseline")`; no user input or environment flag switches it to an unverified alternative. Transactions, locks, result mapping and parameter order are unchanged.

The source of truth for the original is `../sql-baseline/2026-10-23/`. A regression test compares the production template with that snapshot, allowing only Windows/Unix line-ending differences. Baseline hashes and migration snapshots have not been changed.

## Implemented alternatives

1. `baseline`: broad grouped return aggregation, exactly the original SQL.
2. `candidateRestricted`: identify relevant item/request rows; use EXISTS to restrict returns before grouping. EXISTS avoids multiplying return sums when a candidate pair is repeated. Candidate multiplicity in final aggregation remains the original behavior.
3. `perCandidate`: a LEFT JOIN LATERAL aggregates matching returns per candidate row. The test schema supplies the same common composite indexes to all strategies; an index access path is not forced or guaranteed.

All retain original ID-to-text casts, schedule predicates, SUM arithmetic and invalid-quantity flags. No strategy silently replaces Borrowed commitments with date-filtered reservations. Candidate restriction and lateral lookup are implementation proposals, not established improvements. PostgreSQL still chooses physical plans. This is not an adaptive selector yet.

## Recorded verification

- Command: `node --test --test-isolation=none algorithms/*.test.js controllers/*.test.js middleware/*.test.js utils/*.test.js` from `server`.
- Result on October 24, 2026: **172 tests passed, 0 failed**. This includes SQL-template/parameter tests, benchmark helper tests and existing controller regression tests. These tests do not execute PostgreSQL query alternatives.
- `npm run test:sql`: **one PostgreSQL equivalence test skipped** because the disposable database/explicit opt-in configuration was not available. Skipped is not passed.
- Benchmark JavaScript syntax and `git diff --check`: passed.
- No frontend change, production migration, benchmark database connection, or adaptive optimization rollout was performed.

## Manual setup required before database tests

Use a separate disposable PostgreSQL database or Supabase test project. Do not use production. From a PowerShell terminal in `server`:

```powershell
$env:TEST_DATABASE_URL = 'YOUR_DISPOSABLE_POSTGRES_CONNECTION_STRING'
$env:SQL_BENCHMARK_ALLOW_DISPOSABLE = 'yes'
npm run test:sql
```

Do not paste the connection string into the thesis, Git, benchmark reports or chat. The runner refuses identical TEST_DATABASE_URL and DATABASE_URL values, but different URLs can still point to the same database: the operator must verify the target project. It uses session-local TEMP tables, an explicit transaction, pg_temp-only search path, and rollback/disconnection. No permanent application tables are created, altered or deleted. A single connection is held in a transaction; it must support temporary tables. Production migrations are **not required** for this isolated query experiment.

Only after the equivalence test passes, run a short smoke benchmark:

```powershell
$env:SQL_BENCHMARK_SIZES = '1000'
$env:SQL_BENCHMARK_REPETITIONS = '3'
$env:SQL_BENCHMARK_WARMUPS = '1'
npm run benchmark:sql
```

Three repetitions are a smoke test, not thesis-quality performance evidence. For the proposed full run:

```powershell
$env:SQL_BENCHMARK_SIZES = '1000,10000,100000'
$env:SQL_BENCHMARK_REPETITIONS = '30'
$env:SQL_BENCHMARK_WARMUPS = '5'
$env:SQL_BENCHMARK_SEED = '42'
npm run benchmark:sql
```

Repeat with other documented seeds on held-out datasets after calibration, if selection development is justified. Pause if the database exceeds capacity; failures are results, not something to silently omit. Statement timeout is 30 seconds. Benchmark output uses synthetic records only and is locally ignored in `research/sql-results/`. Review files before intentionally publishing them; nothing is automatically pushed.

## What the harness records

- Query text and hashes, seed, workload parameters, table counts, script hashes, runtime and client host specifications, PostgreSQL version and selected settings.
- Uniform and hot-item distributions at each scale; no-match, one-item narrow, ten-item narrow and ten-item wide windows.
- Equivalence check before timing each workload; seeded randomized strategy order within each repetition; raw timings, median, nearest-rank p95, IQR, min/max and speedup against baseline.
- EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) captured **after** timed runs so instrumentation is excluded from latency measurements.
- Table/index sizes separately; execution-plan memory fields, if supplied by PostgreSQL, must not be described as whole-query peak memory.
- Run status and safe error code on failure. Connection strings are not written. Earlier completed workload results survive a later failure. Temp data is rolled back and the connection is closed.

## Limitations and promotion criteria

This is a **warm/session-local temporary-table microbenchmark** with a small reproducible schema, not a production deployment simulation. TEMP tables can produce different buffer/parallel behavior from permanent tables. Client hardware metadata does not describe the remote database server; record its provider/tier/resources separately. The harness currently generates one item per existing request with controlled partial-return history; it does not yet vary every distribution in the thesis protocol. Database cache eviction, full-query peak memory, index construction/write overhead, and full workflow latency are not measured. No independent multi-user concurrent benchmark has been added in this phase.

Before promoting any alternative: run equivalence tests, expand representative fixtures, repeat on disposable permanent-table schemas matching deployment, verify locking/concurrent transactions, record schema/index and server-resource details, and benchmark full validation separately from query-only timing. Keep an unmodified original and a separately labeled corrected fixed baseline if simple cast fixes are later added. Preserve original error behavior, including malformed quantities and arithmetic overflow.

Build a custom selector only if stable crossover exists between strategies. Compare it against all fixed strategies, include statistics collection/selection overhead and evaluate held-out workloads. If one fixed query consistently wins, report that rather than inventing a selector advantage. The application's current active-request constraints may limit realistic query sizes; stress sizes must be labeled synthetic.

## Computational analysis to validate

Let R be return rows, C candidate pairs, R_C relevant returns, and G distinct return groups. Broad hash grouping has expected O(R) aggregation work and O(G) group state under appropriate assumptions; the planner may choose sorting/spilling instead. Restricted aggregation's input can be R_C, but finding it can still cost a scan of R. Indexed per-candidate access is conventionally modeled as O(C log(R+1) + R_C), excluding candidate discovery and other operators. Actual physical plans determine applicable assumptions. These are analysis models, not measured speed or universal SQL complexity bounds.
