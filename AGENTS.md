# TaskFlow API & Kanban Board – AGENTS.md

---

## 1. Overview
TaskFlow is a full‑stack solution that provides:
- **RESTful API** for CRUD on users, boards, tasks, checklists, and priorities.
- **Kanban board UI** built with Next.js App Router, TypeScript, Tailwind CSS.
- **Real‑time updates** via WebSockets (Socket.IO) for collaborative editing.
- **PostgreSQL + Prisma** for persistence and type‑safe data access.

The system is decomposed into *Agents* – small, focused services that encapsulate a specific domain responsibility. Each Agent owns its own data access, business rules, and API surface.

---

## 2. High‑Level Architecture
```
┌─────────────────────────────────────┐
│          Next.js Frontend           │
│  (App Router, Tailwind, SWR, SWR‑mutate) │
└─────────────────────▲───────────────┘
                      │
                      ▼
┌─────────────────────────────────────┐
│        Next.js API Routes (v1)       │
│   (Express‑like, Next.js API Handler)│
└───────▲───────────────────────▲──────┘
        │                       │
        ▼                       ▼
┌─────────────────────┐ ┌──────────────────────┐
│      Task Agent      │ │   Checklist Agent    │
│   CRUD, Business     │ │   CRUD, Ordering     │
└───────▲──────────────┘ └─────────▲────────────┘
        │                       │
        ▼                       ▼
┌─────────────────────┐ ┌──────────────────────┐
│  Board Agent (Kanban)│ │  Priority Agent      │
└───────▲──────────────┘ └─────────▲────────────┘
        │                       │
        ▼                       ▼
┌─────────────────────┐ ┌──────────────────────┐
│   Auth Agent (JWT)  │ │  Notification Agent  │
└───────▲──────────────┘ └─────────▲────────────┘
        │                       │
        ▼                       ▼
┌─────────────────────┐ ┌──────────────────────┐
│   Prisma Client     │ │  PostgreSQL DB        │
└──────────────────────┘ └──────────────────────┘
```

*Agents* are **pure**: they do not know about the frontend framework, only about HTTP, WebSocket, or Prisma.  
*API Routes* act as **facades** that translate HTTP verbs into Agent method calls.

---

## 3. Data Model (Prisma Schema)

```prisma
model User {
  id        String    @id @default(uuid())
  email     String    @unique
  name      String?
  password  String
  boards    Board[]
  createdAt DateTime  @default(now())
  updatedAt DateTime  @updatedAt
}

model Board {
  id        String   @id @default(uuid())
  title     String
  ownerId   String
  owner     User     @relation(fields: [ownerId], references: [id])
  tasks     Task[]
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt
}

model Task {
  id          String       @id @default(uuid())
  title       String
  description String?
  boardId     String
  board       Board        @relation(fields: [boardId], references: [id])
  status      TaskStatus   @default(TODO)
  priority    Priority     @default(MEDIUM)
  checklist   Checklist[]
  order       Int?         // position in board column
  createdAt   DateTime     @default(now())
  updatedAt   DateTime     @updatedAt
}

model ChecklistItem {
  id        String   @id @default(uuid())
  taskId    String
  task      Task     @relation(fields: [taskId], references: [id])
  content   String
  isDone    Boolean  @default(false)
  order     Int?
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt
}

enum TaskStatus {
  TODO
  IN_PROGRESS
  DONE
}

enum Priority {
  LOW
  MEDIUM
  HIGH
  CRITICAL
}
```

**Edge cases**  
- **Duplicate titles** within a board – allowed but flagged via API validation.  
- **Orphan checklists** – cascade delete `ChecklistItem` when parent `Task` is removed.  
- **Board deletion** – soft‑delete strategy: mark board `isDeleted` flag to preserve audit logs.

---

## 4. Agent Responsibilities

| Agent | Domain | Key Methods | Validation | Error Handling |
|-------|--------|-------------|------------|----------------|
| **Auth Agent** | User authentication & session | `register`, `login`, `verifyToken`, `refreshToken` | Email regex, password strength, JWT expiry | Throw `AuthError` with HTTP 401/403 |
| **Board Agent** | Board CRUD, task ordering | `createBoard`, `updateBoard`, `deleteBoard`, `moveTask` | Board title non‑empty, unique per owner | Return `NotFoundError` if board missing |
| **Task Agent** | Task CRUD, status change | `createTask`, `updateTask`, `deleteTask`, `changeStatus` | Status transition rules (e.g., cannot move from DONE to TODO without reset) | `ConflictError` if invalid transition |
| **Checklist Agent** | Checklist item CRUD, ordering | `addItem`, `updateItem`, `removeItem`, `reorderItems` | Item content non‑empty | `BadRequestError` if order conflict |
| **Priority Agent** | Priority updates | `setPriority` | Priority enum validation | `UnprocessableEntityError` if invalid enum |
| **Notification Agent** | Real‑time events | `emitTaskMoved`, `emitTaskUpdated`, `emitCommentAdded` | Only emit to active collaborators | Use Socket.IO rooms per board ID |
| **Reporting Agent** (optional) | Aggregated board stats | `getBoardStats`, `getUserActivity` | None | N/A |

All agents return `Result<T, E>`‑like objects (`Ok`, `Err`) to keep error handling consistent. Use a custom `ApiError` hierarchy (`BadRequestError`, `NotFoundError`, `ConflictError`, etc.) for HTTP mapping.

---

## 5. API Routes

| HTTP Method | Path | Agent | Request Body | Response | Status Codes |
|-------------|------|-------|--------------|----------|--------------|
| POST | `/api/auth/register` | Auth Agent | `{ email, password, name? }` | `{ userId, token }` | 201, 400, 409 |
| POST | `/api/auth/login` | Auth Agent | `{ email, password }` | `{ token }` | 200, 401, 400 |
| GET | `/api/boards` | Board Agent | – | `[Board]` | 200 |
| POST | `/api/boards` | Board Agent | `{ title }` | `Board` | 201, 400 |
| POST | `/api/boards/:boardId/tasks` | Task Agent | `{ title, description?, priority?, status? }` | `Task` | 201, 400, 404 |
| PATCH | `/api/tasks/:taskId/status` | Task Agent | `{ status }` | `Task` | 200, 400, 403 |
| PATCH | `/api/tasks/:taskId/order` | Board Agent | `{ newOrder, column }` | `Task` | 200, 400 |
| POST | `/api/tasks/:taskId/checklist` | Checklist Agent | `{ content }` | `ChecklistItem` | 201, 400 |
| PATCH | `/api/checklist/:itemId` | Checklist Agent | `{ content?, isDone? }` | `ChecklistItem` | 200, 400 |
| PATCH | `/api/checklist/:itemId/order` | Checklist Agent | `{ newOrder }` | `ChecklistItem` | 200, 400 |
| GET | `/api/boards/:boardId/stats` | Reporting Agent | – | `{ totalTasks, completed, byPriority }` | 200, 404 |

*Auth Middleware:* `withAuth(handler)` – validates JWT, injects `req.user`.

---

## 6. WebSocket Integration (Socket.IO)

- **Namespace**: `/ws`
- **Rooms**: `board:{boardId}`
- **Events**:
  - `task:created`, `task:updated`,