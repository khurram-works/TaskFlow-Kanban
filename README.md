# TaskFlow API & Kanban Board

A full‑stack task management system built with Next.js App Router, TypeScript, Tailwind CSS, PostgreSQL, and Prisma. It exposes a robust REST API for creating, updating, and deleting sprints, tasks, and checklists, and offers a responsive Kanban board that supports drag‑drop, priority filtering, and real‑time updates via WebSockets.

---

## Table of Contents
- [Features](#features)
- [Technology Stack](#technology-stack)
- [Architecture Overview](#architecture-overview)
- [Database Schema](#database-schema)
- [API Documentation](#api-documentation)
- [Frontend Highlights](#frontend-highlights)
- [Installation & Local Setup](#installation--local-setup)
- [Running Tests](#running-tests)
- [Deployment](#deployment)
- [Edge Cases & Error Handling](#edge-cases--error-handling)
- [Contributing](#contributing)
- [License](#license)

---

## Features

| Category | Feature | Description |
| -------- | ------- | ----------- |
| **Task Management** | Kanban board | Drag‑drop tasks between Todo, In‑Progress, and Done columns. |
| | Checklists | Add, edit, and toggle checklist items per task. |
| | Priorities | Filter tasks by Low / Medium / High priority. |
| | Sprint lifecycle | Create, edit, and close sprints; tasks belong to a single sprint. |
| **API** | CRUD endpoints | Full REST API for sprints, tasks, and checklists. |
| | Pagination & filtering | Paginate tasks, filter by priority, status, or assignee. |
| | Validation | Strongly typed request/response bodies with Zod. |
| **Real‑time** | WebSocket | Broadcast task updates to all connected clients. |
| **Auth** | JWT | Secure routes; token stored in HTTP‑Only cookie. |
| **Testing** | Unit & integration | Jest + Supertest for API, Vitest for UI components. |
| **Deployment** | Docker + GitHub Actions | CI/CD pipelines and containerized runtime. |

---

## Technology Stack

| Layer | Technology | Reasoning |
| ----- | ---------- | --------- |
| **Backend** | Next.js App Router (API Routes) | Serverless‑friendly, built‑in API routing. |
| | TypeScript | Static typing for safer code. |
| | Zod | Schema validation for request bodies & query strings. |
| | Prisma | ORM + type‑safe DB access; migrations handled via `prisma migrate`. |
| | PostgreSQL | ACID compliance, robust JSONB support. |
| | WebSocket (Socket.IO) | Real‑time updates. |
| | Jest + Supertest | API testing. |
| **Frontend** | Next.js App Router | Client‑side rendering, SSR support. |
| | TypeScript + React | Component‑based UI. |
| | Tailwind CSS | Utility‑first styling, rapid prototyping. |
| | React DnD | Drag‑and‑drop interactions. |
| | Zustand | Lightweight state management. |
| | Axios | API communication. |
| | Vitest + Testing Library | Component testing. |
| **DevOps** | Docker | Reproducible environment. |
| | GitHub Actions | CI/CD. |
| | Fly.io / Vercel | Production deployment options. |

---

## Architecture Overview

```
┌───────────────────────┐
│   Client (Next.js)    │
│  • React Components   │
│  • Zustand Store      │
│  • WebSocket Client   │
└────────────┬──────────┘
             │ REST / WS
             ▼
┌───────────────────────┐
│   API (Next.js Routes)│
│  • Auth Middleware    │
│  • Controllers        │
│  • Services (Prisma)  │
│  • Socket.IO Hub      │
└────────────┬──────────┘
             │ Prisma
             ▼
┌───────────────────────┐
│   PostgreSQL DB       │
│  • Sprints            │
│  • Tasks              │
│  • Checklists         │
└───────────────────────┘
```

* **Stateless API**: Each request is independent; JWT in cookie for auth.  
* **Real‑time**: Socket.IO hub pushes `task_updated`, `task_created`, `task_deleted` events.  
* **Optimistic UI**: UI updates immediately, falls back on error response.

---

## Database Schema

```prisma
model User {
  id        Int      @id @default(autoincrement())
  email     String   @unique
  password  String   // bcrypt hash
  createdAt DateTime @default(now())
  tasks     Task[]
}

model Sprint {
  id          Int      @id @default(autoincrement())
  title       String
  description String?
  status      SprintStatus @default(OPEN)
  createdAt   DateTime     @default(now())
  updatedAt   DateTime     @updatedAt
  tasks       Task[]
}

enum SprintStatus {
  OPEN
  CLOSED
}

model Task {
  id          Int        @id @default(autoincrement())
  title       String
  description String?
  priority    Priority   @default(MEDIUM)
  status      TaskStatus @default(TODO)
  sprintId    Int
  sprint      Sprint     @relation(fields: [sprintId], references: [id])
  assigneeId  Int?
  assignee    User?      @relation(fields: [assigneeId], references: [id])
  checklist   Checklist[]
  createdAt   DateTime   @default(now())
  updatedAt   DateTime   @updatedAt
}

enum Priority {
  LOW
  MEDIUM
  HIGH
}

enum TaskStatus {
  TODO
  IN_PROGRESS
  DONE
}

model Checklist {
  id        Int      @id @default(autoincrement())
  taskId    Int
  task      Task     @relation(fields: [taskId], references: [id])
  content   String
  completed Boolean  @default(false)
  createdAt DateTime @default(now())
}
```

**Migration example**

```bash
npx prisma migrate dev --name init
npx prisma generate
```

---

## API Documentation

> Base URL: `https://api.taskflow.example.com`

| Method | Endpoint | Auth | Body | Success | Errors |
|--------|----------|------|------|---------|--------|
| **POST** | `/api/auth/register` | ❌ | `{ "email": "", "password": "" }` | 201 | 400 (validation), 409 (email taken) |
| **POST** | `/api/auth/login` | ❌ | `{ "email": "", "password": "" }` | 200 (sets HttpOnly cookie) | 401 |
| **GET** | `/api/sprints` | ✔️ | `?page=1&limit=10` | 200 | 401 |
| **POST** | `/api/sprints` | ✔️ | `{ "title": "", "description"?: "" }` | 201 | 400 |
| **PATCH** | `/api/sprints/:id` | ✔️ | `{ "status"?: "OPEN"|"CLOSED" }` | 200 | 400, 404 |
| **DELETE** | `/api/sprints/:id` | ✔️ | ‑ | 204 | 404 |
| **GET** | `/api/tasks` | ✔️ | `?sprint=1&status=TODO&priority=HIGH` | 200 | 401 |
| **POST** | `/api/tasks` | ✔️ | `{ "title": "", "sprintId": 1, "priority"?: "LOW"|"MEDIUM"|"HIGH" }` | 201 | 400 |
| **PATCH** | `/api/tasks/:id` | ✔️ | `{ "title"?, "status"?, "priority"?, "assigneeId"? }` | 200 | 400, 404 |
| **DELETE** | `/api/tasks/:id` | ✔️ | ‑ | 204 | 404 |
| **POST** | `/api/tasks/:id/checklists` | ✔️ | `{ "content": "" }` | 201 | 400 |
| **PATCH** | `/api/checklists/:id` | ✔️ | `{ "completed": true/false }` | 200 | 400, 404 |

### WebSocket Events

| Event | Payload | Description |
|-------|---------|-------------|
| `task_created` | `{ taskId, ...task }` | New task added. |
| `task_updated` | `{ taskId, ...task }` | Task changed. |
| `task_deleted` | `{ taskId }` | Task removed. |
| `sprint_closed` | `{ sprintId }` | Sprint status changed to CLOSED. |

---

## Frontend Highlights

* **Board Layout** – Responsive columns for `Todo`, `In Progress`, `Done`.  
* **Drag & Drop** – Uses `react