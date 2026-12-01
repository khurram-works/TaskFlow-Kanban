# TaskFlow API & Kanban Board

## Project Overview
TaskFlow is a full‑stack solution that combines a **REST API** and a **Kanban board** UI. The platform lets teams create sprints, add tasks, assign priorities, manage checklists, and move tasks between `Todo`, `In Progress`, and `Done` columns. All data is persisted in PostgreSQL and accessed via Prisma. The frontend is built with Next.js App Router, TypeScript, and Tailwind CSS.

---

## System Architecture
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
- **Circular references**: Prevent a task from referencing itself as a checklist.
- **Concurrent updates**: Use optimistic locking (`updatedAt`) to avoid race conditions on status changes.
- **Soft deletes**: Add `deletedAt` for audit trail (optional).

---

## API Endpoints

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
All routes (except `/api/auth/*`) use NextAuth’s session guard. Return `401` if unauthenticated.

---

## Backend Action Items

1. **Set up NextAuth**  
   - Configure Google OAuth and JWT.  
   - Store session data in a secure cookie.  
   - Implement `getServerSession` helper for API routes.

2. **Prisma & Database**  
   - Run `npx prisma init`.  
   - Add models (see schema).  
   - Migrate: `npx prisma migrate dev`.  
   - Seed initial data (optional).

3. **API Route Boilerplate**  
   - Create `/app/api` folder.  
   - Use a shared `apiHandler` wrapper that checks auth and returns JSON.  
   - Add error handling middleware (500, 400, 404).

4. **Implement CRUD**  
   - Use Prisma client for each endpoint.  
   - Validate inputs with Zod schemas.  
   - Return HTTP status codes: `201` for create, `200` for success, `204` for delete.

5. **Filtering & Pagination**  
   - Accept query parameters `page`, `pageSize`, `status`, `priority`, `search`.  
   - Implement server‑side pagination; default `pageSize=20`.

6. **Checklist Operations**  
   - Ensure checklist items belong to the task’s owner.  
   - Add `createdAt` and `updatedAt` timestamps.

7. **Edge‑Case Handling**  
   - Return `404` if sprint or task not found.  
   - Return `400` if trying to move task to invalid status.  
   - Prevent duplicate task titles within the same sprint.

---

## Frontend Architecture

1. **App Router Setup**  
   - `app/(auth)/login.tsx` – login page.  
   - `app/(app)/sprints/[sprintId]/page.tsx` – Kanban board.  
   - `app/api/auth/[...nextauth].ts` – NextAuth handler.

2. **State Management**  
   - **React Query** (TanStack) for data fetching and caching.  
   - Use `useQuery` for reading, `useMutation` for writes.  
   - Global UI state: toast notifications, loading overlay.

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

4. **Drag & Drop**  
   - Use `@dnd-kit` or `react-beautiful-dnd`.  
   - Persist status change via PATCH `/api/tasks/:id`.  
   - Optimistic UI updates: update task status locally, rollback on error.

5. **Styling**  
   - Tailwind CSS with component‑based classes.  
   - Dark mode support using `class="dark"` on `<html>`.

6. **Checklist UI**  
   - Inline editing: clicking `+` opens input.  
   - Toggle checkboxes with visual feedback.  
   - Drag‑and‑drop within task to reorder (optional).

7. **Accessibility**  
   - ARIA attributes for drag‑and‑drop.  
  