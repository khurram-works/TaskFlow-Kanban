"use client";

import {
  DndContext, DragOverlay, KeyboardSensor, PointerSensor, pointerWithin, useDraggable, useDroppable, useSensor, useSensors,
  type CollisionDetection, type DragEndEvent, type DragStartEvent, type KeyboardSensorOptions,
} from "@dnd-kit/core";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { statusLabels, taskStatuses, type Task } from "@/lib/task-state";
import type { Status } from "@/lib/task-move";
import { TaskCard } from "./task-card";

const dragKeys = ["Space", "Enter"];
const columnStep: Record<string, number | undefined> = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 };

function Column({ status, children }: { status: Status; children: ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: status });
  return (
    <section ref={setNodeRef} aria-labelledby={`column-${status}`}
      className={`min-h-24 min-w-0 rounded-lg border p-4 ${isOver ? "border-foreground bg-foreground/5" : "border-foreground/15"}`}>
      <h2 id={`column-${status}`} className="font-medium">{statusLabels[status]}</h2>
      <ul className="mt-3 grid gap-3">{children}</ul>
    </section>
  );
}

function DraggableCard({ task, locked, blocked }: { task: Task; locked: boolean; blocked: boolean }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, isDragging } = useDraggable({
    id: task.id, data: { task }, disabled: locked || blocked,
  });
  return (
    <li ref={setNodeRef} className={isDragging ? "opacity-50" : undefined}>
      <TaskCard task={task} />
      <button type="button" ref={setActivatorNodeRef} {...attributes} {...listeners}
        aria-label={`Move ${task.title}`} data-drag-task={task.id}
        className="min-h-11 touch-none rounded border border-foreground/25 px-3 focus-visible:outline-2 aria-disabled:opacity-50">
        Move
      </button>
      {blocked && <p className="text-sm">Dragging is disabled because the last move could not be confirmed.</p>}
    </li>
  );
}

type BoardDragProps = {
  columns: Record<Status, Task[]>;
  locked: boolean;
  blocked: ReadonlySet<string>;
  signal: AbortSignal;
  heading: RefObject<HTMLHeadingElement | null>;
  statusFilter: string;
  onDragging: (dragging: boolean) => void;
  onMove: (id: string, from: Status, destination: unknown) => void;
};

export function BoardDrag({ columns, locked, blocked, signal, heading, statusFilter, onDragging, onMove }: BoardDragProps) {
  const contextId = useId();
  const board = useRef<HTMLDivElement>(null);
  const keyboardHandle = useRef<HTMLElement>(null);
  const keyboardTarget = useRef<Status>(null);
  const [active, setActive] = useState<Task>();
  const [focusRequest, setFocusRequest] = useState<{ id: string; handle: HTMLElement }>();

  function surfaceIsActive() {
    return board.current !== null && !signal.aborted;
  }

  const keyboard: KeyboardSensorOptions = {
    get keyboardCodes() {
      const mounted = surfaceIsActive();
      const focused = mounted && keyboardHandle.current === document.activeElement;
      return { start: dragKeys, end: focused ? dragKeys : [], cancel: mounted ? ["Escape"] : [] };
    },
    onActivation({ event }) {
      if (event.target instanceof HTMLElement) keyboardHandle.current = event.target;
    },
    scrollBehavior: "auto",
    coordinateGetter(event, { context }) {
      if (!surfaceIsActive() || document.activeElement !== keyboardHandle.current || !keyboardTarget.current || !context.collisionRect) return;
      const direction = columnStep[event.code];
      if (!direction) return;
      const index = taskStatuses.indexOf(keyboardTarget.current);
      const target = taskStatuses[Math.max(0, Math.min(taskStatuses.length - 1, index + direction))];
      const rect = context.droppableRects.get(target);
      if (!rect) return;
      keyboardTarget.current = target;
      return {
        x: rect.left + (rect.width - context.collisionRect.width) / 2,
        y: rect.top + (rect.height - context.collisionRect.height) / 2,
      };
    },
  };
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, keyboard),
  );
  const collision: CollisionDetection = (args) => {
    const target = keyboardTarget.current;
    return target ? (args.droppableRects.has(target) ? [{ id: target }] : []) : pointerWithin(args);
  };

  useLayoutEffect(() => () => {
    keyboardTarget.current = null;
    keyboardHandle.current = null;
    if (!signal.aborted) onDragging(false);
  }, [onDragging, signal]);

  useEffect(() => {
    if (!focusRequest) return;
    const frame = requestAnimationFrame(() => {
      if (signal.aborted || !board.current) return;
      const focused = document.activeElement;
      if (focused !== document.body && focused !== focusRequest.handle) return;
      const next = board.current?.querySelector<HTMLButtonElement>(`[data-drag-task="${focusRequest.id}"]`);
      (next ?? heading.current)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [focusRequest, heading, signal]);

  function start(event: DragStartEvent) {
    if (!surfaceIsActive()) return;
    const task = event.active.data.current?.task as Task | undefined;
    if (!task) return;
    keyboardTarget.current = event.activatorEvent.type === "keydown" ? task.status : null;
    setActive(task);
    onDragging(true);
  }

  function clear() {
    if (!surfaceIsActive()) return;
    keyboardTarget.current = null;
    keyboardHandle.current = null;
    setActive(undefined);
    onDragging(false);
  }

  function end(event: DragEndEvent) {
    if (!surfaceIsActive()) return;
    const destination = keyboardTarget.current ?? event.over?.id;
    const handle = keyboardHandle.current;
    const task = active;
    clear();
    if (locked || !task || !destination || destination === task.status) return;
    if (handle) setFocusRequest({ id: task.id, handle });
    onMove(task.id, task.status, destination);
  }

  return (
    <DndContext id={contextId} sensors={sensors} collisionDetection={collision} onDragStart={start}
      onDragEnd={end} onDragCancel={clear}
      accessibility={{
        restoreFocus: false,
        screenReaderInstructions: {
          draggable: "Press Space or Enter to pick up or drop. Use arrow keys to change columns. Press Escape to cancel. Tab moves focus normally. Return to this handle to resume.",
        },
        announcements: {
          onDragStart: ({ active }) => surfaceIsActive() ? `Picked up ${active.data.current?.task.title}.` : undefined,
          onDragOver: ({ active, over }) => {
            if (!surfaceIsActive() || !over || over.id === active.data.current?.task.status) return;
            return `Destination: ${statusLabels[over.id as Status]}.`;
          },
          onDragCancel: () => surfaceIsActive() ? "Move canceled." : undefined,
          onDragEnd: ({ active, over }) => {
            if (!surfaceIsActive()) return;
            const task = active.data.current?.task as Task | undefined;
            if (!task || !over || task.status === over.id) return "No status change.";
            if (statusFilter && statusFilter !== over.id) return;
            return `Dropped in ${statusLabels[over.id as Status]}.`;
          },
        },
      }}>
      <div ref={board} className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {taskStatuses.map((status) => (
          <Column key={status} status={status}>
            {columns[status].map((task) => (
              <DraggableCard key={task.id} task={task} locked={locked} blocked={blocked.has(task.id)} />
            ))}
          </Column>
        ))}
      </div>
      <DragOverlay dropAnimation={null}>
        {active && <div aria-hidden="true" className="rounded border border-foreground/25 bg-background p-3 shadow">{active.title}</div>}
      </DragOverlay>
    </DndContext>
  );
}
