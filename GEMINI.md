# Instructions for Gemini (Antigravity) on Slink

This document extends [`AGENTS.md`](AGENTS.md) and incorporates the mandatory directives from the `docs/` suite to guide engineering practices, architecture decisions, and execution standards for Gemini / Antigravity when developing **Slink**.

---

## 1. Project Nature & Core Objective

- **Slink** is an operational retail management software platform designed to be a paid commercial product for independent retail shops, fashion boutiques, cosmetics stores, food & beverage (F&B) venues, and multichannel/affiliate sellers in Vietnam.
- **Never lower product standards:** The product is not complete when it only possesses static UI mockups, local-only in-memory mutations, or source code that merely compiles. A feature is complete only when all real-world flows (currency, inventory, access control, customer debt, backups, and synchronization) operate reliably with reproducible verification evidence.
- **Designated Workspace Boundary:** In this repository, Gemini's assigned area of responsibility is the **`AoLinks/`** automation subsystem. See [`AoLinks/GEMINI.md`](AoLinks/GEMINI.md) for detailed guidelines. Unless specifically directed by the user, Gemini must operate within `AoLinks/` and respect Slink's host boundaries.

---

## 2. Mandatory Reading Order

Before making any changes, Gemini **must** read and understand the following documents in sequence:

1. [`docs/PROJECT_MANDATE.md`](docs/PROJECT_MANDATE.md): The persistent directive on the user's actual goal, working methodology, and standard of evidence.
2. [`docs/BUILD_CHARTER.md`](docs/BUILD_CHARTER.md): Acceptance criteria, definition of "done", and non-negotiable delivery release gates.
3. [`docs/DELIVERY_ROADMAP.md`](docs/DELIVERY_ROADMAP.md): The single source of truth for verified snapshot status, remaining gaps, immediate priorities, and external dependencies.
4. [`docs/EXECUTION_PLAN.md`](docs/EXECUTION_PLAN.md): Active operational backlog of open slices to tackle.
5. [`docs/PRODUCT.md`](docs/PRODUCT.md): Detailed business workflows, domain logic, and user experience specifications.
6. [`docs/README.md`](docs/README.md): Master documentation map outlining the role of each reference document.

---

## 3. Technical Architecture & Tech Stack

- **Runtime & Language:** Node.js `>=24.11` (CI / container standard: `24.22.0` pinned via `.nvmrc`). Package manager: `pnpm` (11.25.0).
- **Backend:** Fastify v5 (`server/index.js`, `server/db.js`), modularized by domain (`server/sales.js`, `server/products.js`, `server/stock.js`, `server/finance.js`, etc.).
- **Database:**
  - **Development Environment:** Embedded PostgreSQL via PGlite (`.local-data/pglite`). No external PostgreSQL daemon required for local development.
  - **Production / Native Acceptance:** Standard PostgreSQL with strict role segregation (application role vs. migration role).
- **Frontend:** Single-page Progressive Web App (PWA) built with pure Vanilla JavaScript (`app.js`, `index.html`, `styles.css`, `sw.js`), optimized for mobile touchscreens, responsive layouts, and offline resilience with queue-based synchronization.

---

## 4. Non-Negotiable Business Rules (Build Real Behavior)

1. **Currency & Data Integrity:**
   - All monetary values must be stored and processed as **integer VND** (`integer VND`). Never use floating-point numbers for money.
   - All mutations across stock, sales orders, payment processing, debt, returns, and cashbook registers must execute within **atomic database transactions** and maintain a full audit trail.
2. **Operational Safeguards:**
   - Strictly prohibit negative inventory (overselling), unless explicitly configured for backorders/pre-sales.
   - Prevent over-refunding beyond the original settled order amount.
   - Enforce idempotency keys on payment operations, order cancellations, and stock movements to eliminate duplicate submissions.
   - Enforce strict multi-tenant store isolation (`store_id` boundaries); cross-store data leakage is a critical blocker.
3. **Data Boundary Separation:**
   - Never inject demo data or sample transactions into a customer's real production store account.
   - `localStorage` or memory caches serve solely as display buffers and offline sync queues; they must never replace the server database as the source of truth.
4. **User Experience & Localization (UX/UI):**
   - Maintain a clean, calm, border-minimal layout adhering to [`docs/UX_CALM_REDESIGN_20261103.md`](docs/UX_CALM_REDESIGN_20261103.md).
   - All user-facing labels, prompts, and documentation must be in natural, idiomatic **Vietnamese**.
   - Design touch-first for small screens (smartphones), keyboard navigation shortcuts, and web accessibility standards (a11y).

---

## 5. Common Operational Commands

```bash
# Start local development server (embedded PGlite + Fastify API + static client)
pnpm dev

# Start development server with file watch & auto-reload
pnpm dev:watch

# Run the complete automated server test suite
pnpm test

# Run native PostgreSQL acceptance tests (when local Postgres is active)
pnpm db:postgres:acceptance

# Apply database schema migrations
pnpm db:migrate

# Create and verify database backups
pnpm db:backup
pnpm db:backup:verify
```

---

## 6. Gemini Operational Guidelines & Conduct

- **Evidence-Based Delivery:** Never assume or assert functionality without proof. Every new feature or bug fix must be verified through automated tests, database queries, or concrete runtime evidence.
- **Maintain Continuity:** Update [`docs/DELIVERY_ROADMAP.md`](docs/DELIVERY_ROADMAP.md) and [`docs/EXECUTION_PLAN.md`](docs/EXECUTION_PLAN.md) whenever a milestone's status changes or new technical risks are identified.
- **Do Not Deploy Without Explicit Request:** Do not push to remote repositories (`git push origin main`), or modify production cloud infrastructure (Render, Supabase) unless directly instructed by the user.
- **Autonomous Local Resolution:** Work completely within the workspace to resolve issues independently. Only request user intervention for true external dependencies (e.g., bank API credentials, external marketplace developer keys, production secrets).
