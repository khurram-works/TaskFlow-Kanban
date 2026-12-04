"use client";

import { useRef, useState } from "react";
import { isObsoleteTaskRequest, taskWriteRejection, toggleChecklist, type ChecklistEntry } from "@/lib/task-state";

export function ChecklistItem({ item, signal, onConfirmed }: {
  item: ChecklistEntry;
  signal: AbortSignal;
  onConfirmed: (item: ChecklistEntry) => void;
}) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function toggle(checked: boolean) {
    if (pending.current || signal.aborted) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const updated = await toggleChecklist(item.task_id, item.id, checked, signal);
      if (!signal.aborted) onConfirmed(updated);
    } catch (error) {
      if (!isObsoleteTaskRequest(signal, error)) {
        setError(taskWriteRejection(error) ?? "Could not confirm the checklist change. Reopen task details to check it.");
      }
    } finally {
      pending.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  return (
    <li>
      <label className="flex items-start gap-2">
        <input type="checkbox" checked={item.is_complete} disabled={busy}
          onChange={(event) => void toggle(event.target.checked)} />
        <span className="break-words">{item.content}</span>
      </label>
      {busy && <p role="status">Saving checklist change…</p>}
      {error && <p role="alert">{error}</p>}
    </li>
  );
}
