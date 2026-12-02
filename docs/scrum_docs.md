# Roomie Design Document

**CSE 115A, UC Santa Cruz, Fall 2026**  
**Team:** Sopeck (frontend), Nikhil and Austin (backend), Jacob and Enoch (database)  
**Status:** Draft, October 14, 2026  

## 1. Overview

Roomie is a mobile and web app that gives roommates one shared place to run their household. Today roommates coordinate chores, groceries and shared bills across group chats, payment apps and notes, or don't track them at all. That leads to forgotten tasks, uneven workloads and arguments over money. Roomie brings the household's conversation, chores, expenses and grocery list into one app, with a dashboard that shows what's due and who owes whom.

## 2. Goals and non-goals

### Goals for this release (ends December 4)

* **G1 Accounts and households:** sign up, log in, create a household, invite roommates and join by link or code.
* **G2 Communication:** a shared household message board, the first feature built.
* **G3 Chores:** create, assign and automatically rotate chores, and mark them complete.
* **G4 Expenses and groceries:** add shared expenses, split them, see balances, and keep a shared grocery list.
* **G5 Dashboard:** one screen showing what's due and what's owed.

### Non-goals

* Moving real money. Roomie records who owes whom; payment happens in Venmo, Zelle or cash.
* Membership in more than one household at a time.
* Receipt scanning, AI features or public app store release.

## 3. Users and key scenarios

* A student creates a household for their apartment and shares the invite link in the group chat. Roommates tap the link, sign up and land in the household.
* A roommate posts "we're out of dish soap" on the board, and everyone sees it right away.
* The household sets up weekly chores. When a chore is completed, the next one goes to the next roommate in the rotation.
* A roommate pays $60 for groceries and splits it evenly between four people. Everyone's balance updates, and the dashboard shows who owes whom.

## 4. Architecture

Roomie has four parts. The app never connects to the database directly, and no database credentials ship in the app.

| Component | Technology | Responsibility |
| :--- | :--- | :--- |
| Roomie app | React Native + Expo (Expo Router), JavaScript/TypeScript | All screens for iOS, Android and web from one codebase. Signs the user in with Firebase and calls the API with the user's ID token. |
| Firebase Authentication | Firebase (email and password) | Owns identity only: emails, passwords, password reset. Issues ID tokens. |
| Roomie API | Node.js + Express, `firebase-admin`, `pg` | Verifies every request's token, checks household membership, runs business logic (rotation, splits, balances) and talks to Postgres. |
| Database | PostgreSQL 17 (local now, Neon later) | Stores all app data. Never stores passwords. |

### Request flow

1. The app signs the user in with Firebase and receives an ID token.
2. The app calls the API over HTTPS with the header `Authorization: Bearer <Firebase ID token>`.
3. The API calls `verifyIdToken(token)` to get the Firebase uid, then looks up (or lazily creates) the matching row in `users`.
4. For any household data, the API checks that the user is a member of that household before reading or writing.
5. The API runs parameterized SQL through one shared `pg` Pool built from `DATABASE_URL` and returns JSON.

## 5. Data model

All tables use `household_id` to keep each household's data separate. Schema changes are numbered SQL migration files applied with `psql`; a merged migration is never edited.

### Built (`001_init.sql`)

| Table | Key columns | Notes |
| :--- | :--- | :--- |
| `users` | `id` (uuid), `firebase_uid` (unique), `display_name`, `avatar_url`, `created_at` | Created on a user's first authenticated request. |
| `households` | `id`, `name`, `invite_code` (unique, 6 hex chars), `created_by`, `created_at` | Creator is added as owner in the same transaction. |
| `household_members` | `household_id`, `user_id`, `role` (owner or member), `joined_at` | One household per user (unique index on `user_id`). |
| `posts` | `id`, `household_id`, `author_id`, `body` (1 to 2000 chars), `created_at` | Message board. Read newest first. |

### Planned (later migrations)

| Table | Key columns | Sprint |
| :--- | :--- | :--- |
| `chores` | `id`, `household_id`, `title`, `effort` (1 to 5), `repeat_every_days`, `rotation_enabled`, `created_by` | 3 |
| `chore_assignments` | `id`, `chore_id`, `assignee_id`, `due_date`, `completed_at`, `completed_by` | 3 |
| `expenses` | `id`, `household_id`, `description`, `amount_cents`, `paid_by`, `created_at` | 3 |
| `expense_splits` | `expense_id`, `user_id`, `share_cents` | 3 |
| `settlements` | `id`, `household_id`, `from_user`, `to_user`, `amount_cents`, `created_at` | Stretch |
| `grocery_items` | `id`, `household_id`, `name`, `added_by`, `purchased_at`, `purchased_by` | 4 |

Money is stored as integer cents, never floating point, so totals always add up exactly.

## 6. API design

REST over HTTPS with JSON bodies. Every route requires a valid Firebase token. Household routes check membership and return `403` if the user isn't a member. Errors return `{ "error": "message" }` with a matching status code.

| Method and path | Purpose | Goal |
| :--- | :--- | :--- |
| `GET /me` | Current user and their household | G1 |
| `POST /households` | Create a household (caller becomes owner) | G1 |
| `POST /households/join` | Join with an invite code | G1 |
| `GET /households/:id/members` | List members | G1 |
| `GET /households/:id/posts` | Read the board, newest first, paginated | G2 |
| `POST /households/:id/posts` | Post a message (limit: one per 3 seconds per user) | G2 |
| `PATCH, DELETE /posts/:id` | Edit or delete your own message | G2 |
| `GET, POST /households/:id/chores` | List and create chores | G3 |
| `POST /chores/:id/complete` | Mark the current assignment done and rotate | G3 |
| `GET, POST /households/:id/expenses` | List and add expenses with splits | G4 |
| `GET /households/:id/balances` | Net balance per member and suggested payments | G4 |
| `GET, POST /households/:id/groceries` | List and add grocery items | G4 |
| `POST /groceries/:id/purchase` | Check off an item | G4 |
| `GET /households/:id/dashboard` | Chores due, recent posts, balances in one call | G5 |

Live updates on the board (Sprint 2) start with the app polling every few seconds while the board is open. If time allows, this can move to WebSockets.

## 7. Key logic

### Chore rotation

* Members are ordered by `joined_at`. When a rotating chore is completed, the next assignment goes to the next member after the last assignee, wrapping around.
* Members who leave are skipped; new members join the end of the order.
* Rotation runs inside one transaction so two people completing the same chore can't create two next assignments.
* **Stretch:** weight by effort so the next chore goes to whoever is furthest below their fair share.

### Expense splits and balances

* An even split divides `amount_cents` by the number of people; leftover cents go one each to the first members so shares always sum to the total.
* A member's balance is what they paid minus their shares, plus settlements. Balances across the household always sum to zero.
* Suggested payments match the biggest debtor with the biggest creditor until everyone is settled, which keeps the number of payments small.

## 8. Screens

* Sign up, log in, password reset
* Create or join household (with invite link)
* Bottom tabs: Dashboard, Board, Chores, Expenses, Groceries
* Household settings: members, invite code

## 9. Security and privacy

* Firebase handles passwords; Postgres never stores them.
* The API never trusts a user id or household id from the request body as proof of identity; identity comes only from the verified token.
* All SQL is parameterized. No SQL is built by string concatenation.
* Secrets (`DATABASE_URL`, Firebase service account key) live in `.env` and are never committed. A leaked secret is rotated immediately.
* The database uses SSL for any non-local connection.

## 10. Testing

* **Database:** SQL schema tests in `db/tests/` run against a throwaway `roomie_test` database with `./db/test.sh`.
* **Unit:** Jest tests for rotation, splits and balances, the logic most likely to have edge-case bugs.
* **API:** route tests that check auth, membership (`403` for non-members) and input validation.
* **CI:** GitHub Actions runs lint and tests on every pull request; main changes only through reviewed PRs.
* **Usability:** a usability test and bug bash in Sprint 4.

## 11. Deployment

* **Development:** each developer runs Postgres locally (`roomie_dev`) and the API on their machine.
* **Release:** Postgres on Neon, the API on a free Node hosting tier, the web version exported from Expo, and phone builds for demos.
* Only `DATABASE_URL` changes between environments.

## 12. Timeline

| Sprint | Dates | Focus |
| :--- | :--- | :--- |
| 1 | Oct 12 to Oct 23 | Repo and Expo scaffold, Postgres and schema, sign up and log in, create a household, post and view messages |
| 2 | Oct 26 to Nov 6 | Invites and joining, members list, live board updates, edit and delete messages, navigation, CI |
| 3 | Nov 9 to Nov 20 | Chores and rotation, expenses and splits, deployment |
| 4 | Nov 23 to Dec 4 | Balances, grocery list, dashboard, usability test, final demo |
