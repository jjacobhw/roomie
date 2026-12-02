# Roomie — Release Summary Document (v1.0)

**Course:** CSE 115A, UC Santa Cruz (Fall 2026)  
**Release Date:** December 4, 2026  
**Repository:** `jjacobhw/roomie`  
**Team:** Sopeck (Frontend), Nikhil & Austin (Backend), Jacob & Enoch (Database)  

---

## 1. Release Overview

**Roomie v1.0** consolidates shared household management into a single cross-platform mobile (iOS/Android via Expo) and web application. Across Sprints 1 through 4, the team built and verified core workflows covering user authentication, single-household membership, real-time household messaging with signed-URL file attachments, chore scheduling and ownership enforcement, integer-cent expense splitting, and unified dashboard status tracking.

---

## 2. Key User Stories & Acceptance Criteria

### G1: Accounts & Households
* **US-1.1 (Account Creation & Sign-In):** As a student, I want to create an account and sign in so that my household activity is tied to my identity.
  * **Acceptance Criteria:**
    * Users can register (`POST /users`) with a unique username (1–50 characters, case-insensitive) and password ($\ge 8$ characters), or sign in via Google authentication.
    * Authenticated requests derive user identity strictly from the `Authorization: Bearer <token>` header; unauthorized requests return `401 Unauthorized`.
    * Users can update their display username (`PATCH /users/me`) with automatic whitespace trimming while preserving their active session.
* **US-1.2 (Household Creation & Joining):** As a roommate, I want to create a household or join an existing one with an invite code so my apartment shares one workspace.
  * **Acceptance Criteria:**
    * Creating a household (`POST /conversations`) assigns the creator as owner and generates a unique invite code (`201 Created`).
    * Roommates can join via invite code (`POST /conversations/:inviteCode/members`) and view all members (`GET /conversations/:inviteCode/users`).
    * Each user is restricted to one active household at a time, and non-members receive `403 Forbidden` on all household endpoints.

### G2: Household Communication & Attachments
* **US-2.1 (Shared Message Board):** As a roommate, I want to post and read messages on a shared board so everyone stays updated on household needs.
  * **Acceptance Criteria:**
    * Authenticated members can post text messages (`POST /messages/:inviteCode`) and read messages in chronological order (`GET /messages/:inviteCode`).
    * A server-enforced 3-second cooldown per sender blocks rapid spam with `429 Too Many Requests`.
    * Unread message counts display on chat and bottom-tab badges and clear when viewed.
* **US-2.2 (Media & File Attachments):** As a roommate, I want to attach photos or documents to messages so I can share receipts, utility bills, or household photos.
  * **Acceptance Criteria:**
    * Clients request a 5-minute signed S3 upload URL (`POST /conversations/:inviteCode/attachments`) for valid image (`JPEG`, `PNG`, `GIF`, `WebP`), `PDF`, or `text/plain` files up to 10 MB.
    * Uploads must be finalized (`POST /attachments/:attachmentId/complete`) with verified byte size before attaching up to 5 files per message; unconfirmed or reused attachment IDs return `400 Bad Request`.

### G3: Chores & Scheduling
* **US-3.1 (Personal & Shared Chore Lists):** As a roommate, I want to create personal and whole-house chore lists with due dates so tasks are clearly tracked.
  * **Acceptance Criteria:**
    * Members can create lists assigned to a specific roommate (`assignee: "<username>"`) or shared across the house (`assignee: null`) with titles $\le 80$ characters and items $\le 200$ characters.
    * Chores support due dates, deadlines, exact scheduled times, completion toggles (`PATCH /chores/items/:itemId`), and push notifications for assigned tasks.
* **US-3.2 (Chore Ownership & Rotation):** As a roommate, I want chore permissions and rotations enforced fairly so nobody alters someone else's personal list or skips turns.
  * **Acceptance Criteria:**
    * Only the assigned roommate may add, edit, or delete items on a personal list; unauthorized attempts return `403 Forbidden` (`"You can only manage your own chores."`).
    * Any household member may manage items on shared (`assignee: null`) lists.
    * Rotating chores advance deterministically by member join order (`joined_at`) inside a single database transaction.

### G4: Expenses, Splits & Groceries
* **US-4.1 (Shared Expense Logging & Splitting):** As a roommate, I want to log shared purchases and split them evenly so everyone knows who owes whom.
  * **Acceptance Criteria:**
    * All monetary values are stored as integer cents (`amount_cents`) to eliminate floating-point rounding errors.
    * Even splits distribute leftover cents one each to the first members so shares sum identically to the total expense and household net balances always sum to zero.
    * Missing expense descriptions or invalid household IDs return `400`/`404` validation errors, and new expenses trigger push notifications to roommates.
* **US-4.2 (Shared Grocery List):** As a roommate, I want to add and check off needed grocery items so we avoid duplicate purchases.
  * **Acceptance Criteria:**
    * Household members can view, add, and mark grocery items as purchased in real time.

### G5: Dashboard & Alerts
* **US-5.1 (Unified Household Dashboard):** As a roommate, I want a single overview screen showing upcoming chores, recent board activity, and balances so I can check household status at a glance.
  * **Acceptance Criteria:**
    * The dashboard aggregates due chores, recent posts, and net expense balances, while global alert banners surface clear API error feedback.

---

## 3. Known Bugs & Problems

1. **Prototype Authentication Over HTTP (`scrypt` vs. Production Firebase):**
   * *Issue:* Local and prototype builds support username/password accounts hashed with `scrypt` alongside Google login, and local development runs over HTTP.
   * *Impact / Workaround:* Full HTTPS transport and unified Firebase ID token enforcement across all endpoints are required before exposing the app to external users.
2. **S3 Storage Configuration & CORS Sensitivity:**
   * *Issue:* When `S3_BUCKET` environment variables are omitted, attachment upload endpoints return `503 Service Unavailable`. Additionally, web uploads fail if the storage bucket lacks explicit `PUT` CORS permissions for the Render static web origin.
   * *Impact / Workaround:* Requires verified `.env` credentials and bucket CORS configuration per deployment environment.
3. **Polling Latency on Message Board:**
   * *Issue:* Live board updates rely on periodic client polling rather than persistent WebSockets, introducing a short delay before new messages or badge updates appear on other roommates' devices.
4. **Expo Go Local Network Configuration:**
   * *Issue:* Testing on physical mobile devices via Expo Go requires manually replacing `localhost` with the host machine's LAN IP (`EXPO_PUBLIC_API_URL`), which breaks if the developer switches Wi-Fi networks.
5. **Even-Only Expense Splitting:**
   * *Issue:* Current expense split calculations divide totals evenly among household members; custom/uneven item-level splits are not yet supported in the UI.

---

## 4. Product Backlog

### High Priority (Next Release)
* **Custom / Uneven Expense Splits:** Allow users to assign custom dollar/cent amounts or select specific roommates for an expense rather than splitting strictly across the whole household.
* **WebSocket Real-Time Sync:** Replace HTTP polling on the message board and dashboard with WebSockets for instant message delivery and live badge updates.
* **In-App Settlement Recording (`settlements` table):** Enable roommates to log external Venmo, Zelle, or cash repayments to zero out balances without moving real money inside the app.

### Medium Priority
* **Effort-Weighted Chore Rotation:** Upgrade chore rotation from strict round-robin (`joined_at`) to effort-weighted assignment based on each chore's `effort` score (`1`–`5`) so workloads remain balanced over time.
* **Full Production Firebase Auth Migration:** Deprecate temporary `scrypt` prototype accounts and enforce Firebase email/password + Google OAuth tokens across all environments.
* **Push Notification Preferences:** Allow users to customize quiet hours and toggle individual alert categories (chat messages vs. chore reminders vs. new expenses).

### Low Priority / Future Enhancements
* **Multi-Household Support:** Lift the single-household database constraint so users (such as students managing both an apartment and a club house) can switch between multiple households.
* **Receipt Scanning & OCR:** Parse item totals automatically from uploaded receipt photos to pre-fill expense entries.
* **Public App Store & Google Play Deployment:** Package production builds beyond preview APKs and Expo Go for public store distribution.