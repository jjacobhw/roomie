# Roomie — Release Documentation Package (v1.0)

**Course:** CSE 115A, UC Santa Cruz (Fall 2026)  
**Release Date:** December 4, 2026  
**Repository:** `jjacobhw/roomie`  
**Team:** Sopeck (Frontend), Nikhil & Austin (Backend), Jacob & Enoch (Database)  

---

## Document 1: README & Installation Guide

### 1. Project Overview
**Roomie** is a cross-platform household management app built with React Native (Expo), Node.js/Express, PostgreSQL 17, and S3-compatible object storage. It unifies roommate communication, chore assignment and rotation, integer-cent expense splitting, and shared grocery lists into one dashboard.

### 2. Prerequisites
* **Node.js:** v22+ (`npm` included)
* **PostgreSQL:** v17 (via Homebrew on macOS or Neon Postgres for cloud deployment)
* **Expo CLI / Expo Go:** For iOS, Android, and Web client testing (`eas-cli` optional for Android APK builds)
* **Object Storage (Optional for File Attachments):** AWS S3, Cloudflare R2, or MinIO bucket with `PUT` CORS enabled

### 3. Local Setup & Installation

#### Step 1: Clone & Configure Environment Variables
```bash
git clone https://github.com
cd roomie
cp .env.example .env
```
Populate `.env` at the repository root with your local or cloud credentials:
```env
DATABASE_URL=postgresql://localhost/roomie_dev
S3_BUCKET=your-bucket-name
S3_REGION=auto
S3_ENDPOINT=https://your-s3-endpoint
S3_ACCESS_KEY_ID=your-access-key
S3_SECRET_ACCESS_KEY=your-secret-key
CORS_ORIGINS=http://localhost:8081
```

#### Step 2: Initialize PostgreSQL Database
Run the automated local setup script (macOS with Homebrew) to install Postgres 17, create `roomie_dev`, run all numbered SQL migrations (`database/migrations/`), and load seed data:
```bash
./database/setup-local.sh
```
*(Note: Re-run `./database/setup-local.sh` or `./database/migrate.sh` whenever pulling new schema migrations.)*

#### Step 3: Start the Backend API
```bash
cd backend
npm install
npm run dev
```
Verify the server is running:
```bash
curl http://localhost:3000/health
```

#### Step 4: Start the Frontend Client (Mobile & Web)
```bash
cd ../frontend
npm install
npm start
```
* **Web:** Press `w` in the Expo terminal or run `npm run build:web` to export static files to `dist/`.
* **Physical Phone (Expo Go):** Ensure your phone and computer are on the same Wi-Fi network and set `EXPO_PUBLIC_API_URL=http://<YOUR-LAN-IP>:3000`.

### 4. Running Automated Tests
Run the database check and automated `.test.mjs` test suites from the root directory:
```bash
node tests/db-check.mjs
node --test tests/*.test.mjs
```

### 5. Cloud Deployment Guide
* **Database (Neon):** Create a Neon PostgreSQL 17 instance and run `./database/migrate.sh` against your production `DATABASE_URL`.
* **Backend (Render Web Service):**
  * **Root Directory:** `backend`
  * **Build Command:** `npm install && npm run build`
  * **Start Command:** `npm start`
  * **Env Vars:** `DATABASE_URL`, `NODE_VERSION=22`, `S3_*` keys, and optional `CORS_ORIGINS`.
* **Web Frontend (Render Static Site):**
  * **Root Directory:** `frontend`
  * **Build Command:** `npm ci && npm run build:web`
  * **Publish Directory:** `dist`
  * **Env Vars:** `EXPO_PUBLIC_API_URL` (must be set before build time).
* **Android Preview APK:**
  ```bash
  npm install -g eas-cli
  eas login
  cd frontend && eas build -p android --profile preview
  ```

---

## Document 2: System Dependencies & Stack Reference

| Layer | Core Technologies & Packages | Purpose |
| :--- | :--- | :--- |
| **Frontend (`frontend/`)** | React Native, Expo, Expo Router, JavaScript/TypeScript, Expo Notifications | Cross-platform iOS, Android, and Web UI, bottom-tab navigation, and push notification handling. |
| **Backend (`backend/`)** | Node.js (v22), Express, `pg` (PostgreSQL pool), `firebase-admin`, `@aws-sdk/client-s3` / S3 presigner, Node `crypto` (`scrypt`) | REST API routing, bearer token authentication, household membership middleware, chore rotation, integer-cent split math, and signed S3 URL generation. |
| **Database (`database/`)** | PostgreSQL 17, `psql` migration scripts (`001`–`004`), SQL seeds | Relational persistence with household-level isolation (`household_id`), parameterized queries, and transactional integrity. |
| **Testing (`tests/`)** | Node.js built-in test runner (`node:test`), `assert`, 30 `.test.mjs` suites, 7 `*_test_helpers.mjs` modules, `curl` | Unit, integration, schema, negative validation, and end-to-end smoke testing. |

---

## Document 3: End-User Guide

### 1. Getting Started & Joining a Household
1. **Create an Account:** Open Roomie and sign up with a unique username (1–50 characters) and password ($\ge 8$ characters), or sign in with your Google account.
2. **Create or Join a Household:**
   * **Create:** Tap **Create Household**, enter your apartment or house name, and copy your unique **6-character invite code** to share with roommates.
   * **Join:** Tap **Join Household** and enter the invite code shared by your roommate. *(Note: Each account belongs to one household at a time.)*
3. **Profile Settings:** Open **Household Settings** to view current roommates, copy the invite code, update your display username, or leave a household.

### 2. Using the Household Message Board
* Navigate to the **Board** tab to view all household messages in real time.
* Type a message and tap **Send** (messages have a 3-second cooldown between posts to prevent accidental double-sends).
* **Attaching Photos & Files:** Tap the attachment icon to upload up to **5 files per message** (`JPEG`, `PNG`, `GIF`, `WebP`, `PDF`, or `.txt`, max 10 MB each). Images display inline and can be tapped for full-screen viewing.

### 3. Managing Chores & Rotations
* Open the **Chores** tab to view personal and whole-house chore lists:
  * **Personal Lists:** Assigned to a specific roommate. Everyone can view them, but **only the assigned roommate** can add, edit, or delete tasks on their own list.
  * **Shared Lists:** Created with no specific assignee (`Whole House`) so any roommate can manage tasks.
* Set **due dates, deadlines, or exact times** on tasks to receive push notification reminders. Tap a chore's checkbox to mark it complete or reopen it.

### 4. Splitting Expenses & Tracking Groceries
* Open the **Expenses** tab and tap **Add Expense** with a description and dollar amount.
* Roomie automatically splits the total evenly across household members down to the exact cent and updates each roommate's net balance on the **Dashboard**.
* Use the **Groceries** tab to add needed household items and check them off at the store so roommates avoid duplicate purchases.

---

## Document 4: Architecture & Design Summary

### 1. Four-Tier System Architecture
1. **Client Application (React Native + Expo):** Renders all mobile and web screens (`Dashboard`, `Board`, `Chores`, `Expenses`, `Groceries`). Never connects directly to PostgreSQL or holds database credentials.
2. **Authentication Layer (Firebase Auth / Prototype Session Tokens):** Issues signed bearer tokens (`Authorization: Bearer <token>`) verified on every protected API request.
3. **REST API Server (Node.js + Express):** Enforces household membership checks (`403 Forbidden` for non-members), executes parameterized SQL queries via a shared `pg` Pool, signs 5-minute S3 upload URLs, and enforces business rules.
4. **Relational Database (PostgreSQL 17):** Stores `users`, `households`, `household_members`, `posts`, `attachments`, `chores`, `chore_assignments`, `expenses`, `expense_splits`, and `grocery_items`.

### 2. Core Data & Security Invariants
* **Zero Floating-Point Currency Math:** All expenses and shares are stored as integer `amount_cents`. Remainder cents from uneven divisions are distributed one cent each to the first members so split shares always sum identically to the expense total and household balances net to zero.
* **Transactional Chore Rotation:** Rotating tasks advance strictly in member join order (`joined_at`) inside a single database transaction, skipping departed members and preventing race conditions.
* **Two-Step Verified File Uploads:** Clients upload binary files directly to S3-compatible storage via short-lived signed `PUT` URLs; the backend confirms object existence and exact byte size (`POST /attachments/:id/complete`) before allowing attachment to a message.