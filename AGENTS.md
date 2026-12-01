# TaskFlow repository guidance

## Authority and task approval

[SPEC.md](SPEC.md) is the single source of truth for project requirements and intended architecture. Use it to resolve discrepancies.

[TASKS.md](TASKS.md) is the ordered roadmap and progress record. Its historical plans and implementation findings provide context for approved work.

Follow the [incremental development workflow](TASKS.md#incremental-development-workflow) for each task.

1. **Plan the task.** Read the relevant parts of SPEC.md and inspect the task's dependencies and the current codebase. Define the scope and the checks that will verify it. If a prerequisite needs implementation or a product decision remains open, report the issue and wait for direction.
2. **Get explicit approval.** Wait for the user to approve one specific task.
3. **Implement and verify.** Work within the approved scope. Run the relevant checks and record the results, including any checks you could not run.
4. **Update the roadmap.** Use implementation and verification evidence to update the status in TASKS.md. Mark a task Complete only when the implementation meets its applicable acceptance criteria and the relevant checks support that conclusion.
5. **Report and stop.** Report changed files, completed work, verification results, the updated status, and unresolved issues. Wait for explicit direction before starting another task.

## Intended architecture

- **Sprints and tasks.** The Kanban board is the UI for a sprint. Each task belongs to one sprint and may have an assignee distinct from its creator. Use the statuses `TODO`, `IN_PROGRESS`, and `DONE`. Display them as Todo, In Progress, and Done. The priorities are Low, Medium, and High.
- **Frontend.** Use Next.js App Router, React Server Components, TypeScript, Tailwind CSS, and Radix UI. Follow the route layout in SPEC.md §6. Use SWR or React Query for caching and optimistic updates.
- **Rendering and interactions.** Server components use `fetch` with `cache: 'no-store'` for auth endpoints. Client components handle interactions such as drag-and-drop.
- **Backend.** The frontend calls a separate Node.js TypeScript REST API over HTTP(S). SPEC.md allows Express or Hapi for routing and Zod or Joi for validation. The API uses Prisma and PostgreSQL for persistence.

## Data and API contract

### Data model

- Follow SPEC.md §3 for UUID primary keys, table and column names, relations, and the `ADMIN`, `MANAGER`, and `MEMBER` roles. Store password hashes in `hashed_password`.
- Use `created_by` for sprint and task creators, `assignee_id` for the task assignee, and `content` and `is_complete` for checklist items.
- Require `end_date > start_date` and enforce unique task titles per sprint with `UNIQUE(sprint_id, title)`. Deleting a task cascades to its checklist items. Preserve the indexes on `tasks(status, priority, assignee_id)` and `checklist_items(task_id)`.

### API behavior

- Follow SPEC.md §4 for `/api/v1` routes, methods, fields, and response wrappers. Use JSON with `application/json`.
- List and create tasks under `/api/v1/sprints/:sprintId/tasks`. The list supports `status`, `priority`, and `assignee` filters. Use `PATCH /api/v1/tasks/:id` to update task fields, including status.
- Nest checklist mutations under `/api/v1/tasks/:taskId/checklist`. Return `{ message }` for delete operations that specify it.
- Use `express-rate-limit` to enforce 500 requests per hour per IP. Apply the CORS, Helmet, and security header requirements in SPEC.md §§2 and 4.

| Status | Meaning |
| --- | --- |
| `400` | Validation failure, including invalid status or priority |
| `401` | Missing or expired access token |
| `403` | Insufficient permissions |
| `404` | Resource missing |
| `409` | Duplicate resource or business-rule violation |
| `500` | Unexpected failure |

## Authentication and authorization

The API contract defines these routes.

- `POST /api/v1/auth/signup`
- `POST /api/v1/auth/login`
- `POST /api/v1/auth/refresh`
- `DELETE /api/v1/auth/logout`

- **Signup and login.** SPEC.md §5 specifies a 15-minute access token and a seven-day refresh token. Store both in HTTP-only cookies with `SameSite=Lax`. Section 4 lists `{ token, user }` as the JSON response for both routes.
- **Protected routes.** Accept the access token in the `Authorization: Bearer <access_token>` header or the access-token cookie. SPEC.md leaves precedence open when both are supplied. Enforce task update permissions separately. Only the task assignee or an `ADMIN` may update a task.
- **Refresh.** Exchange a refresh token for a new access token. SPEC.md §4 lists `{ refresh_token }` in the JSON request and `{ token }` in the response. Section 5 calls for storing the refresh token in an HTTP-only cookie. Confirm whether refresh reads the cookie, the JSON request body, or both.
- **Logout.** Clear the cookies and revoke the refresh token in the database. SPEC.md leaves open how the logout request identifies the refresh token to revoke.

Confirm how the JSON `token` fields relate to the cookies for signup, login, and refresh, including whether refresh also sets a new access-token cookie.

## Checked-in Phase 0 scaffold

The tracked baseline at `8735eca` uses npm workspaces. It contains [the Express API](apps/api/src/app.ts), [the Next.js app](apps/web/app), and [the shared Prisma schema](prisma/schema.prisma).

The API has a health handler, middleware, and versioned route registrations. Its feature handlers are placeholders, and its authentication guard is a stub. The frontend has navigation, page shells, and a fetch helper that includes credentials. See the source findings and verification limits in [the implementation evidence](TASKS.md#phase-0-implementation-evidence).

## Decisions to confirm when they affect an approved task

- **Authentication and permissions.** Confirm which endpoints are public and which resource permissions apply beyond task updates. Confirm cookie, CORS, CSRF, and XSS header details where they affect the implementation or deployment.
- **Real-time updates and comments.** SPEC.md requires real-time updates for task state changes. The transport, subscription permissions, and event details remain open. SPEC.md also lists comment endpoints and describes comments as optional. Confirm the delivery scope.
- **UI and feature scope.** Confirm where the task create and edit pages belong, since the frontend example in SPEC.md is incomplete. Treat free-text search, pagination, persisted ordering, additional status transition rules, soft deletion, and reporting as scope decisions.
- **Development and release.** Confirm test tooling, CI, hosting, and release gates when relevant.
