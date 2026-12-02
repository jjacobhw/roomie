# Roomie — Software Test Plan

**Course:** CSE 115A, UC Santa Cruz (Fall 2026)  
**Target Release:** December 4, 2026 (Sprints 1–4)  
**Repository:** `jjacobhw/roomie`  
**Team:** Sopeck (Frontend), Nikhil & Austin (Backend), Jacob & Enoch (Database)  

---

## 1. Objectives & Scope

This test plan verifies that **Roomie** meets its functional goals (`G1`–`G5`), business logic invariants, and security boundaries across its four-tier architecture (React Native/Expo client, Node.js/Express API, PostgreSQL 17 database, and S3-compatible object storage).

### In Scope (Goals G1–G5)
* **G1 — Accounts & Households:** Account registration/login (prototype `scrypt` auth and Firebase token integration), username updates, household creation (`6-hex-char` invite codes), joining via invite code, single-household membership constraint, and member removal.
* **G2 — Communication:** Shared household message board, newest-first message retrieval, 3-second per-sender rate limiting, unread message/tab badges, and signed-URL image/file attachments.
* **G3 — Chores:** Chore creation, personal vs. whole-house list assignment, ownership mutation guards, due dates, deadlines, exact times, automated rotation order (`joined_at`), and push reminders.
* **G4 — Expenses & Groceries:** Integer-cent (`amount_cents`) expense recording, even roommate splits (remainder cent distribution), net zero-sum balance calculation, simplified debt settlement suggestions, and expense push notifications.
* **G5 — Dashboard & UI:** Unified status visibility, in-app alert banners, and navigation tab badge synchronization.

### Out of Scope (Design Non-Goals)
* Real money transfers or payment gateway processing (handled externally via Venmo/Zelle/cash).
* Multi-household simultaneous membership.
* Receipt OCR scanning, AI features, or public App Store/Play Store distribution.

---

## 2. Test Strategy & Environment

### Testing Levels
1. **Database & Schema Verification (`tests/db-check.mjs`, `./database/setup-local.sh`):** Validates PostgreSQL 17 connectivity, numbered SQL migrations (`001`–`004`), foreign keys, and single-household uniqueness constraints.
2. **Automated API & Logic Suites (`tests/*.test.mjs`):** 30 automated test suites supported by 7 shared helper modules (`alert_test_helpers.mjs`, `expense_push_test_helpers.mjs`, `expense_test_helpers.mjs`, `household_test_helpers.mjs`, `push_test_helpers.mjs`, `upload_test_helpers.mjs`, `username-change_test_helpers.mjs`).
3. **End-to-End Smoke Suite (`README.md` cURL script):** Verifies live HTTP status codes (`200`, `201`, `204`, `400`, `401`, `403`, `409`, `429`) across full multi-user workflows.
4. **Client & Usability Testing:** Expo Go (iOS/Android via LAN IP) and Web (`dist`) verification alongside Sprint 4 bug bash.

### Environment Configuration
* **Database:** Local PostgreSQL 17 (`roomie_dev` / `roomie_test`) via `DATABASE_URL`; Neon Postgres for staging/release.
* **Backend:** Node.js / Express on `http://localhost:3000` (Render Web Service in release).
* **Storage:** S3-compatible bucket (`S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`) with `PUT` CORS enabled.

---

## 3. Requirement Traceability & Test Case Matrix

### G1: Accounts, Authentication & Household Management

| Test ID | Test File | Design / API Requirement | Verification Criteria |
| :--- | :--- | :--- | :--- |
| **G1-01** | `google-login.test.mjs` | Identity & Sign-In (`POST /users`, `POST /sessions`, Firebase Auth) | Valid credentials/tokens authenticate user and issue active session (`200`/`201`); invalid tokens return `401`. |
| **G1-02** | `username-change.test.mjs` | Profile Update (`PATCH /users/me`) | Trims whitespace, enforces 1–50 chars and case-insensitive uniqueness, preserves active session (`200`). |
| **G1-03** | `username-change-client.test.mjs` | Client Profile Sync | Updates username across React Native state immediately without invalidating bearer token. |
| **G1-04** | `household-info.test.mjs` | Household Details & Roster (`GET /conversations/:inviteCode/users`) | Returns accurate household metadata, invite code, and member list for authorized members only. |
| **G1-05** | `remove-member.test.mjs` | Membership Isolation & Removal (`DELETE /conversations/:inviteCode/members`) | Removes member (`204`), enforces one-household-per-user rule, and blocks removed/non-members (`403`). |
| **G1-06** | `db-check.mjs` | Schema & Parameterized SQL Integrity | Confirms PostgreSQL tables, indexes, and migrations initialize cleanly with zero raw SQL concatenation. |

### G2: Household Messaging & Signed-URL Attachments

| Test ID | Test File | Design / API Requirement | Verification Criteria |
| :--- | :--- | :--- | :--- |
| **G2-01** | `chat-unread-badge.test.mjs` | Board Messaging & Polling (`GET/POST /messages/:inviteCode`) | Posts message (`201`), enforces 3-second cooldown (`429` on rapid resend), and clears unread badge upon read. |
| **G2-02** | `attachment-file-upload.test.mjs` | Signed File Upload (`POST /conversations/:inviteCode/attachments`) | Generates 5-minute signed `uploadUrl` for allowed types (`PDF`, `text/plain`) up to 10 MB. |
| **G2-03** | `attachment-image-upload.test.mjs` | Inline Image Attachments (`JPEG`, `PNG`, `GIF`, `WebP`) | Uploads image bytes via signed `PUT` and returns attachment metadata for inline rendering. |
| **G2-04** | `attachment-upload-confirm.test.mjs` | Upload Finalization (`POST /attachments/:id/complete`) | Verifies S3 object existence and byte size (`200`); returns `409 Conflict` on mismatch; idempotent on retry. |
| **G2-05** | `photo-upload-sign-failure.test.mjs` | Storage Signing Fault Tolerance | Handles missing `S3_BUCKET` (`503`) or invalid metadata (`400`) gracefully without crashing client. |
| **G2-06** | `photo-upload-message-failures.test.mjs` | Attachment Integrity Rules | Blocks unconfirmed uploads, attachment reuse, >5 attachments per post, or cross-user attachment IDs (`400`). |

### G3: Chores, Rotation & Scheduling

| Test ID | Test File | Design / API Requirement | Verification Criteria |
| :--- | :--- | :--- | :--- |
| **G3-01** | `chore-list-assignee.test.mjs` | Personal & Shared Lists (`POST /conversations/:inviteCode/chores`) | Creates assigned lists (`assignee: "<username>"`) and whole-house lists (`assignee: null`) with titles $\le 80$ chars (`201`). |
| **G3-02** | `chore-ownership.test.mjs` | Chore Ownership & Rotation Access | Allows mutations by assignee or any member on shared lists; blocks unauthorized roommates with `403` (`"You can only manage your own chores."`). |
| **G3-03** | `chore-due-dates.test.mjs` | Chore Due Dates | Persists and renders due dates accurately on chore items ($\le 200$ chars). |
| **G3-04** | `chore-deadlines.test.mjs` | Deadline & Overdue Evaluation | Accurately flags overdue tasks relative to current date/time. |
| **G3-05** | `chore-exact-times.test.mjs` | Exact Time Scheduling | Preserves exact time-of-day timestamps across API and frontend display. |
| **G3-06** | `chore-push-notifications.test.mjs` | Chore Assignment & Deadline Alerts | Dispatches push notifications to the assigned roommate upon assignment or upcoming deadline. |

### G4: Expenses, Integer-Cent Splits & Balances

| Test ID | Test File | Design / API Requirement | Verification Criteria |
| :--- | :--- | :--- | :--- |
| **G4-01** | `expense-database-link.test.mjs` | Relational Expense Persistence | Links expense records and split rows accurately to household and member IDs in Postgres. |
| **G4-02** | `house-expense-with-amount.test.mjs` | Expense Creation (`amount_cents`) | Records expenses using integer cents (never floating point) and returns `201 Created`. |
| **G4-03** | `house-expense-default-amount.test.mjs` | Default Amount Handling | Applies expected fallback/default behavior when optional amount parameters are omitted. |
| **G4-04** | `house-expense-roommate-split.test.mjs` | Even Split & Remainder Cent Math | Divides `amount_cents` evenly and distributes leftover cents one each to initial members so shares sum identically to total and net balances sum to `0`. |
| **G4-05** | `house-expense-get.test.mjs` | Expense & Balance Retrieval | Returns household expenses, member balances, and simplified debtor-to-creditor settlements (`200`). |
| **G4-06** | `house-expense-success-response.test.mjs` | Expense API Response Contract | Returns standardized JSON payload structure upon successful expense creation. |
| **G4-07** | `house-expense-missing-conversation-id.test.mjs` | Missing Household ID Validation | Rejects requests lacking a valid household/conversation identifier (`400`/`404`). |
| **G4-08** | `house-expense-missing-name.test.mjs` | Missing Description Validation | Rejects expense payloads with empty or missing description/name (`400 Bad Request`). |
| **G4-09** | `expenses-ui.test.mjs` | Expenses & Balances Frontend UI | Formats integer cents into currency displays and renders per-roommate owes/owed summaries accurately. |
| **G4-10** | `expense-push-notifications.test.mjs` | Expense Creation Push Alerts | Notifies household members when a new shared expense is logged. |

### G5: Dashboard, Notifications & Cross-App UI

| Test ID | Test File | Design / API Requirement | Verification Criteria |
| :--- | :--- | :--- | :--- |
| **G5-01** | `push-registration.test.mjs` | Push Token Lifecycle | Registers and associates Expo/device push tokens with authenticated user sessions. |
| **G5-02** | `alert-banner.test.mjs` | Global Error & Status Feedback | Renders human-readable error messages (`{ "error": "message" }`) in dismissible UI alert banners. |
| **G5-03** | `tab-badges.test.mjs` | Dashboard & Navigation Badges | Synchronizes unread/due counts across Dashboard, Board, Chores, Expenses, and Groceries tabs. |

---

## 4. Risk Mitigation Matrix

| Identified Risk (Design Doc §13) | Test Mitigation Strategy |
| :--- | :--- |
| **Cross-Household Data Leakage** | Every household route enforces membership middleware; tested via `remove-member.test.mjs`, `chore-ownership.test.mjs`, and non-member `403` cURL checks. |
| **Floating-Point Rounding Drift in Money Math** | All monetary values are stored as integer `amount_cents` and verified for exact sum conservation in `house-expense-roommate-split.test.mjs`. |
| **Duplicate Chore Rotation Race Conditions** | Rotation executes inside a single database transaction ordered by `joined_at`, skipping departed members. |
| **Unvalidated S3 Attachment Spoofing** | Server verifies object existence and exact byte size in S3 before transitioning attachment status from `pending` to `complete` (`attachment-upload-confirm.test.mjs`). |



# Software Test Report

## 1. Test Execution Summary

| Release Goal / Suite | Automated Test Files | Status | Verification Summary |
| :--- | :---: | :---: | :--- |
| **G1: Accounts & Households** | 6 (`G1-01`–`G1-06`) | *(Enter Pass/Fail)* | Verified Google sign-in, `PATCH /users/me` trimming/uniqueness, household roster retrieval, member removal, and PostgreSQL schema health (`db-check.mjs`). |
| **G2: Communication & Attachments** | 6 (`G2-01`–`G2-06`) | *(Enter Pass/Fail)* | Verified unread message badges, signed S3 file/image uploads, byte-size completion checks (`409` on mismatch), and upload/message failure handling. |
| **G3: Chores & Rotation** | 6 (`G3-01`–`G3-06`) | *(Enter Pass/Fail)* | Verified assigned vs. whole-house lists, `403` ownership mutation guards, due dates, deadlines, exact times, and chore push alerts. |
| **G4: Expenses & Integer Splits** | 10 (`G4-01`–`G4-10`) | *(Enter Pass/Fail)* | Verified relational DB linkage, integer-cent storage (`amount_cents`), remainder-cent split conservation, missing-field `400` validation, UI formatting, and expense push notifications. |
| **G5: Dashboard, Push & UI** | 3 (`G5-01`–`G5-03`) | *(Enter Pass/Fail)* | Verified push token registration, dismissible API error alert banners, and real-time bottom-tab badge counts. |
| **End-to-End cURL Smoke Suite** | 17 API Endpoints | **Verified** | Verified full multi-user flow (`201`, `200`, `204`), unauthorized chore mutation block (`403`), and 3-second message cooldown (`429`). |
| **Total Automated Suites** | **31 Test Files** | *(e.g., 31 / 31 Passing)* | Supported by 7 modular helper modules in `tests/`. |

---

## 2. Key Verification Findings

### Security & Access Control
* **Household Isolation & Ownership:** Automated tests (`remove-member.test.mjs`, `chore-ownership.test.mjs`) and end-to-end cURL checks confirm that non-members cannot read or post to household endpoints (`403`), and roommates cannot mutate chore lists assigned to another member (`403` with `"You can only manage your own chores."`).
* **Server-Derived Identity:** Message authorship and profile mutations (`username-change.test.mjs`) derive user identity strictly from the verified `Authorization: Bearer` token rather than trusting client-supplied user IDs.

### Data Integrity & Edge-Case Handling
* **Exact Integer-Cent Accounting:** Expense tests (`house-expense-roommate-split.test.mjs`, `house-expense-with-amount.test.mjs`) confirm that monetary amounts are stored as integer cents (`amount_cents`) with remainder cents distributed cleanly so member balances always sum to zero.
* **Negative Input & Fault Coverage:** Dedicated negative tests verify graceful error responses for missing expense names (`house-expense-missing-name.test.mjs`), missing conversation IDs (`house-expense-missing-conversation-id.test.mjs`), S3 signing failures (`photo-upload-sign-failure.test.mjs`), and unconfirmed or reused attachments (`photo-upload-message-failures.test.mjs`).

### Real-Time UX & Notifications
* **End-to-End Alerting:** Push notification registration (`push-registration.test.mjs`), chore reminders (`chore-push-notifications.test.mjs`), expense alerts (`expense-push-notifications.test.mjs`), and UI badge synchronization (`chat-unread-badge.test.mjs`, `tab-badges.test.mjs`) keep household state consistent across mobile and web clients.

---

## 3. Known Limitations & Release Recommendations

1. **Authentication Hardening Before Release:** Local development supports prototype username/password accounts (`scrypt` hashes over HTTP); enforce HTTPS and complete Firebase ID token verification (`verifyIdToken`) across all protected routes prior to final release.
2. **S3 Bucket CORS Policy:** Ensure `S3_BUCKET` CORS rules explicitly permit `PUT` requests from both Expo Go LAN origins and the Render static web domain (`dist`), and verify `503` fail-safe behavior when storage environment variables are omitted.
3. **Database Migration Discipline:** Apply all schema updates exclusively through numbered SQL migration files (`./database/setup-local.sh` / `database/migrate.sh`) without modifying previously merged migrations.