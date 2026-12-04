# TaskFlow API & Kanban Board

## Project Overview
TaskFlow is a full‑stack solution that combines a **REST API** and a **Kanban board** UI. The platform lets teams create sprints, add tasks, assign priorities, manage checklists, and move tasks between `Todo`, `In Progress`, and `Done` columns. All data is persisted in PostgreSQL and accessed via Prisma. The frontend is built with Next.js App Router, TypeScript, and Tailwind CSS.

---

## Current direction

[SPEC.md](SPEC.md) is the authority for intended requirements. This roadmap preserves earlier plans, including the historical schema and endpoint proposals. Use SPEC.md and the alignment notes when planning work.

The Phase 0 evidence below describes the tracked implementation at the baseline commit.

## Incremental development workflow

Keep the roadmap ordered by logical phase. Define tasks that can be approved and carried out independently once their dependencies are met. For each new or refined task, state its objective, relevant dependencies, implementation scope, and acceptance or verification criteria where appropriate.

1. **Plan the task.** Read SPEC.md and inspect the task's dependencies and the current codebase. Identify the scope and verification checks. If a prerequisite needs implementation or a requirement needs a decision, report the issue and wait for direction.
2. **Get explicit approval.** Wait for the user to approve one specific task.
3. **Implement one task.** Stay within the approved scope.
4. **Verify the work.** Run the tests and checks relevant to the acceptance criteria. Record the results and any checks you could not run.
5. **Update TASKS.md.** Choose a status based on implementation and verification evidence. Source files alone cannot establish completion.
6. **Report and stop.** Report changed files, completed work, test and verification results, the recorded status, and unresolved issues. Wait for explicit user direction before starting another task.

| Status | Required evidence |
| --- | --- |
| **Pending** | Implementation has yet to begin. |
| **In Progress** | Work has started and is underway. |
| **Partially Complete** | Part of the implementation is present, and required work or verification remains. |
| **Complete** | The implementation meets the applicable acceptance criteria, as shown by the relevant verification. |

## Phase 0 implementation evidence

These findings come from a static review of tracked source at `8735eca`. Runtime behavior, applied migrations, database connectivity, and deployment were unverified. The findings leave the original roadmap statuses intact.

### Backend

**Item 1 (authentication), partial.** The source includes JWT configuration, access-token extraction from bearer headers and cookies, and a refresh-token model. The guard rejects protected requests, and the four authentication handlers are placeholders.

Credential verification, cookie issuance, refresh, logout, and task authorization remain pending. [Config](apps/api/src/config.ts), [auth guard](apps/api/src/middleware/auth.ts), [auth routes](apps/api/src/routes/auth.ts), [schema](prisma/schema.prisma)

**Item 2 (database).** The PostgreSQL schema and Prisma client module are present. The schema declares sprint and task relations, distinct creator and assignee relations, checklist cascade, indexes, and unique task titles per sprint. The checkout contains no migration or seed files. Applied constraints and connectivity were unverified. [Schema](prisma/schema.prisma), [Prisma client](apps/api/src/lib/prisma.ts)

**Item 3 (API foundation).** The source includes the separate Express app, listener, `/api/v1/health` handler, and route mounting. The app configures JSON and cookie parsing, credentialed CORS, Helmet, the hourly rate limit, and shared error handling. [Express app](apps/api/src/app.ts), [listener](apps/api/src/index.ts), [error handler](apps/api/src/middleware/errorHandler.ts)

**Items 4–7 (API features and edge cases).** Sprint, task, checklist, and comment routes point to the `501` placeholder. The authentication guard rejects protected requests before those handlers run.

CRUD, filtering, checklist actions, date and input validation, and resource-specific API errors remain pending. The schema already declares unique task titles per sprint, checklist timestamps, and checklist cascade. [Sprint routes](apps/api/src/routes/sprints.ts), [task routes](apps/api/src/routes/tasks.ts), [checklist routes](apps/api/src/routes/checklist.ts), [comment routes](apps/api/src/routes/comments.ts), [schema](prisma/schema.prisma)

### Frontend

**Items 1 and 5 (routes and styling).** The web app uses Next.js App Router and Tailwind. It includes home navigation and page shells for authentication, sprints, and task creation and editing. Its dark colors follow the system preference. User-facing flows were unverified. [Web app](apps/web/app), [home](apps/web/app/page.tsx), [styles](apps/web/app/globals.css)

**Items 2–4 and 6–7 (data and interactions).** The board shell has three columns, and the fetch helper includes credentials. The manifest declares SWR and Radix Slot.

Cache integration, forms, filters, checklist interactions, drag-and-drop with rollback, and accessibility for those interactions remain pending. The inspected API and web source contain no real-time implementation. [Board shell](apps/web/app/sprints/%5BsprintId%5D/page.tsx), [fetch helper](apps/web/lib/api.ts), [web manifest](apps/web/package.json)

### Testing and release

The manifests define build scripts and a web lint script. The checkout contains no project test scripts, test suite, or CI workflow. Test execution and deployment were unverified. [API manifest](apps/api/package.json), [web manifest](apps/web/package.json)

### Implementation discrepancies to track separately

- **Database.** Prisma uses `String @default(uuid())` without native UUID annotations and leaves `hashedPassword` unmapped to `hashed_password`. It declares enums where SPEC.md lists `VARCHAR` for role, status, and priority. The checked-in schema and API handlers do not enforce sprint date ordering.
- **API.** The feature handlers and authentication guard have the limitations described above. The workspace runs the API in development with `tsx watch`, while SPEC.md names `ts-node`. The scaffold includes a health endpoint outside the feature contract.
- **Frontend.** Task creation and editing have dedicated route shells. SPEC.md leaves their placement unclear. The server-side `no-store` auth fetch and real-time task updates are pending.

### Roadmap improvements for later review

- Make schema and authentication prerequisites explicit for protected API work. Identify which endpoints each frontend task depends on. Keep acceptance checks with the task that owns the behavior.
- Document how to verify JWT cookies and logout revocation, permitted and forbidden task updates, sprint-scoped filters, unique task titles per sprint, sprint date ordering, checklist cascade, and delete response bodies.
- Resolve real-time delivery, broader resource permissions, and comment scope before writing tasks that depend on them. Confirm testing, CI, and deployment conventions when they affect an approved task.

---

## System Architecture

> **Historical planning.** This table records the original technology choices. SPEC.md §2 calls for a separate Node.js API. Sections 4 and 5 define cookie-based JWT authentication. The choices of Jest, React Testing Library, GitHub Actions, Vercel, and Render await confirmation.

| Layer | Technology | Responsibility |
|-------|------------|----------------|
| **API** | Next.js API Routes (app/api) | CRUD for users, sprints, tasks, checklists; business logic; authentication |
| **ORM** | Prisma | Database abstraction and type safety |
| **Database** | PostgreSQL | Persistent storage |
| **Auth** | NextAuth (JWT + Google OAuth) | Session management |
| **Frontend** | Next.js App Router + React | Routing, rendering, state |
| **Styling** | Tailwind CSS | Utility‑first styling |
| **Testing** | Jest + React Testing Library | Unit & integration tests |
| **CI/CD** | GitHub Actions | Build, test, lint, deploy |
| **Deployment** | Vercel (frontend) + Render/PostgreSQL | Production hosting |

---

## Database Schema (Prisma)

> **Historical schema.** Follow SPEC.md §3 for database work. It defines UUID keys, `hashed_password`, and user roles. It also defines sprint and task creator fields, a separate task assignee field, checklist `content` and `is_complete`, indexes, and constraints.

```prisma
model User {
  id          String   @id @default(cuid())
  name        String?
  email       String   @unique
  avatarUrl   String?
  createdAt   DateTime @default(now())
  sprints     Sprint[]
  tasks       Task[]
}

model Sprint {
  id          String   @id @default(cuid())
  name        String
  startDate   DateTime
  endDate     DateTime
  userId      String
  user        User     @relation(fields: [userId], references: [id])
  tasks       Task[]
}

model Task {
  id          String      @id @default(cuid())
  title       String
  description String?
  status      TaskStatus
  priority    TaskPriority
  sprintId    String
  sprint      Sprint      @relation(fields: [sprintId], references: [id])
  userId      String
  user        User        @relation(fields: [userId], references: [id])
  checklist   Checklist[]
  createdAt   DateTime    @default(now())
  updatedAt   DateTime    @updatedAt
}

model Checklist {
  id        String   @id @default(cuid())
  text      String
  completed Boolean  @default(false)
  taskId    String
  task      Task     @relation(fields: [taskId], references: [id])
  createdAt DateTime @default(now())
}

enum TaskStatus {
  TODO
  IN_PROGRESS
  DONE
}

enum TaskPriority {
  LOW
  MEDIUM
  HIGH
}
```

### Edge Cases

> **Alignment note.** The schema above associates checklist items with tasks. Follow SPEC.md §3 for the task foreign key, cascade deletion, title uniqueness, and the sprint date constraint. Optimistic locking and soft deletion remain scope decisions.

- **Circular references**: Prevent a task from referencing itself as a checklist.
- **Concurrent updates**: Use optimistic locking (`updatedAt`) to avoid race conditions on status changes.
- **Soft deletes**: Add `deletedAt` for audit trail (optional).

---

## API Endpoints

> **Historical API table.** Follow SPEC.md §4 for `/api/v1` routes, JSON fields, and responses. It defines sprint-scoped routes to list and create tasks, routes to view and update task details, and checklist routes nested under a task. The profile route and free-text query shown here need separate scope confirmation.

| Method | Route | Description | Request Body | Response |
|--------|-------|-------------|--------------|----------|
| `GET` | `/api/user` | Authenticated user profile | N/A | `{ id, name, email, avatarUrl }` |
| `POST` | `/api/sprints` | Create sprint | `{ name, startDate, endDate }` | Created sprint |
| `GET` | `/api/sprints` | List user’s sprints | N/A | Array of sprints |
| `GET` | `/api/sprints/:id` | Get sprint with tasks | N/A | Sprint + tasks |
| `PATCH` | `/api/sprints/:id` | Update sprint | `{ name?, startDate?, endDate? }` | Updated sprint |
| `DELETE` | `/api/sprints/:id` | Delete sprint | N/A | Success message |
| `POST` | `/api/tasks` | Create task | `{ title, description?, priority, sprintId }` | Created task |
| `GET` | `/api/tasks` | List tasks (with filters) | `?status=&priority=&search=` | Array of tasks |
| `PATCH` | `/api/tasks/:id` | Update task | `{ title?, description?, priority?, status? }` | Updated task |
| `DELETE` | `/api/tasks/:id` | Delete task | N/A | Success message |
| `POST` | `/api/tasks/:id/checklist` | Add checklist item | `{ text }` | New checklist item |
| `PATCH` | `/api/checklist/:id` | Toggle checklist completion | `{ completed }` | Updated item |
| `DELETE` | `/api/checklist/:id` | Delete checklist item | N/A | Success message |

### Authentication Middleware

> **Historical session guard.** For protected routes, SPEC.md §5 specifies an access token in the `Authorization: Bearer <access_token>` header or the access-token cookie. Section 3 allows only the task assignee or an `ADMIN` to update a task. Checklist and broader resource permissions remain open.

All routes (except `/api/auth/*`) use NextAuth’s session guard. Return `401` if unauthenticated.

---

## Backend Action Items

1. **Set up NextAuth**  
   - Configure Google OAuth and JWT.  
   - Store session data in a secure cookie.  
   - Implement `getServerSession` helper for API routes.
   - **Historical approach.** SPEC.md §§4 and 5 specify signup and login with email and password, along with JWT refresh and logout, through the separate API.
   - **Complete.** Implemented Express signup, login, refresh, logout, and the bearer/cookie guard with database-backed identity. Verified scrypt and Unicode password handling, exact Origin checks, Secure cookie rules, fixed-deadline refresh rotation, immediate session revocation, and refresh/logout races. The API TypeScript check and all 17 [auth and foundation tests](apps/api/test/auth.test.ts) passed on a verified dedicated PostgreSQL database. Both fixture tables returned to their pre-test counts.

2. **Prisma & Database**  
   - Run `npx prisma init`.  
   - Add models (see schema).  
   - Migrate: `npx prisma migrate dev`.  
   - Seed initial data (optional).
   - **Alignment note.** Follow the schema requirements in SPEC.md §3. Review the root Prisma schema and client setup before proposing migration work.
   - **Complete.** Aligned the Prisma schema with SPEC.md §3 and added the [initial PostgreSQL migration](prisma/migrations/20261201174638_init/migration.sql). Prisma validation, client generation, and API TypeScript compilation passed. The migration applied to a dedicated PostgreSQL database. Rollback-only SQL checks verified column types, indexes, defaults, foreign keys, allowed values, sprint date ordering, per-sprint title uniqueness, and checklist cascade. A second deploy found no pending migrations.

3. **API Route Boilerplate**  
   - Create `/app/api` folder.  
   - Use a shared `apiHandler` wrapper that checks auth and returns JSON.  
   - Add error handling middleware (500, 400, 404).
   - **Historical route placement.** The API foundation is in `apps/api`. Follow SPEC.md §4 for error responses and middleware requirements.
   - **Complete.** Applied the existing auth guard to the 15 registered protected routes. Added a versioned JSON 404 and a sanitized JSON 400 for malformed request bodies. The API TypeScript check and all seven [API foundation HTTP tests](apps/api/test/api-foundation.test.ts) passed, including the existing health, auth placeholder, and generic JSON 500 responses.

4. **Implement CRUD**  
   - Use Prisma client for each endpoint.  
   - Validate inputs with Zod schemas.  
   - Return HTTP status codes: `201` for create, `200` for success, `204` for delete.
   - **Alignment note.** SPEC.md §4 requires `{ message }` response bodies for the specified delete operations. The blanket `204` instruction is historical.
   - **Complete.** Implemented the ten sprint and task CRUD endpoints. The API TypeScript check and `git diff --check` passed. API foundation (8), authentication (10), and CRUD (13) tests passed for a total of 31 with zero failures or skips. On the dedicated database `taskflow_migration_verify_20261201174638205`, migration `20261201174638_init` was already applied and the schema was up to date. Verification ran no migrations, and all six fixture tables had zero rows before and after testing. Malformed encoded task and sprint parameters returned sanitized HTTP 400 responses. Deleting a nonempty sprint returned HTTP 409 and preserved its tasks, and deleting an empty sprint succeeded. [API foundation tests](apps/api/test/api-foundation.test.ts), [authentication tests](apps/api/test/auth.test.ts), [CRUD tests](apps/api/test/crud.test.ts)

5. **Filtering & Pagination**  
   - Accept query parameters `page`, `pageSize`, `status`, `priority`, `search`.  
   - Implement server‑side pagination; default `pageSize=20`.
   - **Alignment note.** SPEC.md §4 specifies sprint-scoped task filtering by `status`, `priority`, and `assignee`. Pagination is opt-in through `page` or `pageSize` and preserves the array response. Free-text search remains deferred.
   - **Complete.** Added strict query validation, visibility-scoped filters, deterministic ordering, and server-side pagination. The API TypeScript check and all 34 API tests passed with zero failures or skips. The tests verified that filters cannot expose another assignee's tasks and that unpaged requests return all 23 visible matching tasks. The dedicated database `taskflow_migration_verify_20261201174638205` was up to date with `20261201174638_init` applied. No migrations ran. All six fixture tables had zero rows before and after testing. `git diff --check` passed. [CRUD tests](apps/api/test/crud.test.ts)

6. **Checklist Operations**  
   - Ensure checklist items belong to the task’s owner.  
   - Add `createdAt` and `updatedAt` timestamps.
   - **Alignment note.** The documented checklist fields are `content` and `is_complete`. The tracked Prisma model includes checklist timestamps. Only the current task assignee or an `ADMIN` can change its checklist.
   - **Complete.** Added checklist creation, completion, reopening, and deletion under the parent task. Verified strict validation, timestamps, task-detail visibility, cascade deletion, and cross-task isolation. The concurrent reassignment test confirmed that a checklist request waiting on the parent-task lock returned HTTP 403 after reassignment and wrote no item. The API TypeScript check, all 38 API tests, and `git diff --check` passed with zero test failures or skips. The dedicated database `taskflow_migration_verify_20261201174638205` was up to date with migration `20261201174638_init` applied. No migrations ran, and all six fixture tables had zero rows before and after testing. [CRUD tests](apps/api/test/crud.test.ts)

7. **Edge‑Case Handling**  
   - Return `404` if sprint or task not found.  
   - Return `400` if trying to move task to invalid status.  
   - Prevent duplicate task titles within the same sprint.
   - **Complete.** Verified HTTP 404 for missing sprint and task resources, HTTP 400 for an invalid task status, and HTTP 409 for duplicate titles on create and rename within a sprint. Concurrent duplicate creates returned one HTTP 201 and one HTTP 409. The API TypeScript check, all 39 API tests, and `git diff --check` passed with zero test failures or skips. The dedicated database `taskflow_migration_verify_20261201174638205` was up to date with `20261201174638_init` applied. No migrations ran, and all six fixture tables had zero rows before and after testing. [CRUD tests](apps/api/test/crud.test.ts)

---

## Frontend Architecture

1. **App Router Setup**  
   - `app/(auth)/login.tsx` – login page.  
   - `app/(app)/sprints/[sprintId]/page.tsx` – Kanban board.  
   - `app/api/auth/[...nextauth].ts` – NextAuth handler.
   - **Historical paths.** Follow SPEC.md §6 for the frontend layout and use the separate API for authentication. The checkout contains `app/auth/login/page.tsx`, `app/auth/signup/page.tsx`, and sprint page shells under `apps/web`.
   - **Complete.** Connected the App Router auth forms and sprint route guard to the separate Express API. All 26 web API unit tests and 8 browser scenarios passed. The database-backed authentication suite passed all 10 tests with zero failures, skips, or cancellations. Read-only preflight verified the exact database `taskflow_migration_verify_20261201174638205` at `127.0.0.1:5432` with migration `20261201174638_init` applied. All six application tables returned to zero rows after testing. TypeScript checks, lint, the production build, `git diff --check`, and `git diff --cached --check` passed. The final read-only review found no confirmed defects or blocking concerns. [Web API tests](apps/web/lib/api.test.ts), [browser tests](apps/web/test/app-router.browser.test.mjs), [authentication tests](apps/api/test/auth.test.ts)

2. **State Management**  
   - **React Query** (TanStack) for data fetching and caching.  
   - Use `useQuery` for reading, `useMutation` for writes.  
   - Global UI state: toast notifications, loading overlay.
   - **Alignment note.** SPEC.md allows SWR or React Query, and the web manifest declares SWR. For auth endpoints, SPEC.md calls for server components to fetch with `cache: 'no-store'`.
   - **Complete.** Added a session-scoped SWR sprint list and create flow with shared toast and loading feedback. Verified one initial guard GET, focus and reconnect revalidation, Retry, cache isolation, optimistic creation and rollback, and the recheck and confirmation gate for uncertain writes. The 33 web API and sprint-state unit tests and all 17 Chrome scenarios passed, including the eight App Router authentication regressions. Browser scenarios used a stub API. Web TypeScript, lint, the production build, `git diff --check`, and `git diff --cached --check` passed. [Web API tests](apps/web/lib/api.test.ts), [sprint-state unit tests](apps/web/lib/sprint-state.test.ts), [browser tests](apps/web/test/app-router.browser.test.mjs)

3. **Component Structure**  
   | Component | Responsibility |
   |-----------|----------------|
   | `Dashboard` | Layout with nav and user menu |
   | `KanbanBoard` | Drag‑and‑drop columns |
   | `TaskCard` | Render task details + checklist |
   | `ChecklistItem` | Toggle completion |
   | `TaskForm` | Create/edit task |
   | `SprintSelector` | Dropdown to switch sprints |
   | `FilterBar` | Priority and search filters |
   | `Modal` | Reusable modal wrapper |

   - **Alignment note.** The specified filters are status, priority, and assignee. Free-text search semantics remain open.
   - **Complete.** Added the protected dashboard, sprint selector, static Kanban columns, status, priority, and assignee filters, task detail dialog, checklist completion toggle, and task create and edit forms. Verified request validation, rejected and uncertain writes, focus restoration, route cancellation, and sign-out ordering with pending authentication requests. A superseded task create now requires reconciliation on the active form, and a status-only edit preserves a stored empty description. All 45 web unit tests and 30 production Chrome scenarios passed, including the 25 previous browser scenarios. Browser tests used a stub API. Lint, the production build, web TypeScript, and both Git diff checks passed. [Task unit tests](apps/web/lib/task-state.test.ts), [API client tests](apps/web/lib/api.test.ts), [browser tests](apps/web/test/app-router.browser.test.mjs)

4. **Drag & Drop**  
   - Use `@dnd-kit` or `react-beautiful-dnd`.  
   - Persist status change via PATCH `/api/tasks/:id`.  
   - Optimistic UI updates: update task status locally, rollback on error.
   - **Alignment note.** Persist status changes through `PATCH /api/v1/tasks/:id`. Enforce the task update permissions in SPEC.md §3. Choose the drag-and-drop library when planning the approved task.
   - **Complete.** Added cross-column status moves with pinned `@dnd-kit/core@6.3.1`, optimistic SWR updates, and a per-sprint operation lock that survives client-side navigation. Verified pointer, emulated touch, keyboard and focus behavior, status-only PATCH without replay, rollback, and fresh board reads after settlement. An uncertain move blocks that task for the current app runtime while a successful reconciliation read unlocks other tasks. Three Chrome regressions reproduced the review findings and passed after correction. Denied task rows stayed hidden through pending and failed retries until a valid fresh response arrived, filters worked after the drag surface disappeared and recovered, and Escape canceled the drag after Tab or Shift+Tab moved focus. All 55 web unit tests and 48 production Chrome scenarios passed with zero failures, skips, or cancellations. Chrome used a stub API. Lint, production build, web TypeScript, and both Git diff checks passed. [Task move tests](apps/web/lib/task-move.test.ts), [browser tests](apps/web/test/app-router.browser.test.mjs)

5. **Styling**  
   - Tailwind CSS with component‑based classes.  
   - Dark mode support using `class="dark"` on `<html>`.
   - **Alignment note.** SPEC.md calls for Tailwind CSS and Radix UI. Class-based control of dark mode is a historical proposal. The colors in the checkout follow the system preference.

6. **Checklist UI**  
   - Inline editing: clicking `+` opens input.  
   - Toggle checkboxes with visual feedback.  
   - Drag‑and‑drop within task to reorder (optional).
   - **Alignment note.** To toggle checklist completion, send `{ is_complete }` to `PATCH /api/v1/tasks/:taskId/checklist/:itemId`. Optional checklist ordering remains a scope decision.

7. **Accessibility**  
   - ARIA attributes for drag‑and‑drop.  
  