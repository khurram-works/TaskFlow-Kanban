# TaskFlow API & Kanban Board Specification

## 1. Project Overview
TaskFlow is a full‑stack, team‑oriented task management platform that combines a responsive Kanban board with a RESTful API. Users can:

- Create, read, update, and delete tasks within a sprint.
- Move tasks through the `Todo`, `In Progress`, and `Done` columns.
- Tag tasks by priority (`Low`, `Medium`, `High`) and assign them to team members.
- Attach a checklist to each task and mark individual items as complete.
- Filter and search tasks by priority, assignee, or status.
- Receive real‑time updates when tasks change state.

The front‑end uses Next.js App Router, TypeScript, and Tailwind CSS. The back‑end uses Node.js, TypeScript, and Prisma ORM with PostgreSQL as the database. Authentication is handled with JSON Web Tokens (JWT) stored in HTTP‑Only cookies.

## 2. Architecture Diagram
```
┌─────────────────────────────────────────────┐
│                Front‑end (Next.js)           │
│  - App Router, React Server Components      │
│  - Tailwind CSS, Radix UI                  │
│  - SWR / React‑Query for data fetching      │
└────────────────────┬────────────────────────┘
                       │ HTTP(S) REST
                       ▼
┌─────────────────────────────────────────────┐
│                API Layer (Node.js)          │
│  - Express (or @hapi/hapi)                  │
│  - TypeScript, ts-node                       │
│  - Prisma Client                             
│  - Validation with Zod / Joi                 │
│  - Rate‑limit, CORS, Helmet                  │
│  - JWT authentication & refresh tokens      │
└────────────────────┬────────────────────────┘
                       │ Prisma
                       ▼
┌─────────────────────────────────────────────┐
│              PostgreSQL Database             │
│  - Tables: users, tasks, checklists, sprints  │
│  - Indexes on status, priority, assignee_id   │
└─────────────────────────────────────────────┘
```

## 3. Database Schema

| Table | Columns | Notes |
|-------|---------|-------|
| `users` | `id(UUID PK)`, `email(VARCHAR UNIQUE)`, `name(VARCHAR)`, `hashed_password(VARCHAR)`, `role(VARCHAR)`, `created_at`, `updated_at` | `role` can be `ADMIN`, `MANAGER`, `MEMBER`. |
| `sprints` | `id(UUID PK)`, `name(VARCHAR)`, `start_date`, `end_date`, `created_by(UUID FK -> users)`, `created_at`, `updated_at` | One sprint can have many tasks. |
| `tasks` | `id(UUID PK)`, `sprint_id(UUID FK -> sprints)`, `title(VARCHAR)`, `description(TEXT)`, `status(VARCHAR)`, `priority(VARCHAR)`, `assignee_id(UUID FK -> users)`, `created_by(UUID FK -> users)`, `created_at`, `updated_at` | `status` values: `TODO`, `IN_PROGRESS`, `DONE`. |
| `checklist_items` | `id(UUID PK)`, `task_id(UUID FK -> tasks)`, `content(VARCHAR)`, `is_complete(BOOLEAN)`, `created_at`, `updated_at` | `task_id` is foreign key to tasks. |
| `task_comments` | `id(UUID PK)`, `task_id(UUID FK -> tasks)`, `user_id(UUID FK -> users)`, `content(TEXT)`, `created_at` | Optional comment thread per task. |

### Indexes
- `tasks(status, priority, assignee_id)` for filtering queries.
- `checklist_items(task_id)` for fast lookup.

### Edge Cases & Constraints
- Cascading delete: Deleting a task removes its checklist items.
- Prevent duplicate task titles within a sprint (`UNIQUE(sprint_id, title)`).
- Ensure `end_date` > `start_date` in sprints.
- Enforce that only task assignee or `ADMIN` can update a task.

## 4. API Design

All endpoints are prefixed with `/api/v1`. Use JSON payloads, `application/json` content type. Authentication required for all non‑public routes.

| Method | Path | Description | Request Body | Response |
|--------|------|-------------|--------------|----------|
| **Auth** | | | | |
| POST | `/api/v1/auth/signup` | Register new user | `{ email, name, password }` | `{ token, user }` |
| POST | `/api/v1/auth/login` | Login | `{ email, password }` | `{ token, user }` |
| POST | `/api/v1/auth/refresh` | Refresh JWT | `{ refresh_token }` | `{ token }` |
| DELETE | `/api/v1/auth/logout` | Invalidate refresh token | | `{ message }` |
| **Sprints** | | | | |
| GET | `/api/v1/sprints` | List all sprints for user | | `[{ sprint }]` |
| POST | `/api/v1/sprints` | Create sprint | `{ name, start_date, end_date }` | `{ sprint }` |
| GET | `/api/v1/sprints/:id` | Get sprint details | | `{ sprint, tasks: [] }` |
| PATCH | `/api/v1/sprints/:id` | Update sprint | `{ name, start_date, end_date }` | `{ sprint }` |
| DELETE | `/api/v1/sprints/:id` | Delete sprint | | `{ message }` |
| **Tasks** | | | | |
| GET | `/api/v1/sprints/:sprintId/tasks` | List tasks in sprint with optional query `?status=&priority=&assignee=` | | `[{ task }]` |
| POST | `/api/v1/sprints/:sprintId/tasks` | Create task | `{ title, description, priority, assignee_id }` | `{ task }` |
| GET | `/api/v1/tasks/:id` | Get task detail | | `{ task, checklist: [] }` |
| PATCH | `/api/v1/tasks/:id` | Update task fields | `{ title?, description?, status?, priority?, assignee_id? }` | `{ task }` |
| DELETE | `/api/v1/tasks/:id` | Delete task | | `{ message }` |
| **Checklist** | | | | |
| POST | `/api/v1/tasks/:taskId/checklist` | Add item | `{ content }` | `{ item }` |
| PATCH | `/api/v1/tasks/:taskId/checklist/:itemId` | Toggle complete | `{ is_complete }` | `{ item }` |
| DELETE | `/api/v1/tasks/:taskId/checklist/:itemId` | Delete item | | `{ message }` |
| **Comments** | | | | |
| POST | `/api/v1/tasks/:taskId/comments` | Add comment | `{ content }` | `{ comment }` |
| GET | `/api/v1/tasks/:taskId/comments` | List comments | | `[{ comment }]` |

### Error Responses
- `400 Bad Request` – Validation errors, missing fields.
- `401 Unauthorized` – Missing or expired token.
- `403 Forbidden` – Insufficient permissions.
- `404 Not Found` – Resource does not exist.
- `409 Conflict` – Duplicate resource or business rule violation.
- `500 Internal Server Error` – Unexpected failures.

### Rate Limiting
- 500 requests per hour per IP. Use `express-rate-limit`.

### Security Headers
- `helmet` middleware with defaults.
- Enable HSTS, X-Frame-Options, XSS-Protection.

## 5. Authentication Flow

1. **Signup**: `POST /auth/signup` – returns JWT (access token 15 min) and refresh token (7 days). Store both in HTTP‑Only, SameSite=Lax cookies.
2. **Login**: Same as signup.
3. **Refresh**: `POST /auth/refresh` – exchanges refresh token for new access token.
4. **Logout**: `DELETE /auth/logout` – clears cookies and revokes refresh token from DB.

All protected routes check `Authorization: Bearer <access_token>` header or cookie.

## 6. Front‑end Architecture

### App Router Layout
```
app/
  layout.tsx            // global layout, Tailwind config
  page.tsx              // home page
  auth/
    login/page.tsx
    signup/page.tsx
  sprints/
    page.tsx            // list of sprints
    [sprintId]/
      page.tsx          // sprint board
      tasks/
        create.tsx
        edit.tsx
```

### Data Fetching
- Use `SWR` or `React Query` for caching and optimistic UI updates.
- Server components fetch data via `fetch` with `cache: 'no-store'` for auth endpoints.
- Client components handle UI interactions (drag‑and‑drop