"use client";

import { usePathname, useRouter } from "next/navigation";
import useSWR from "swr";
import { fetchSprintList, sprintListKey, SprintHttpError } from "@/lib/sprint-state";
import { useSprintScope } from "./sprint-data-provider";

export function useVisibleSprints() {
  const { signal, denyAccess } = useSprintScope();
  return useSWR(sprintListKey, () => fetchSprintList(signal), {
    revalidateOnMount: false,
    onError(error) {
      if (error instanceof SprintHttpError && (error.status === 401 || error.status === 403)) {
        denyAccess(error.status);
      }
    },
  }).data;
}

export function SprintSelector() {
  const router = useRouter();
  const current = usePathname().split("/")[2] ?? "";
  const rows = useVisibleSprints() ?? [];
  const sprints = rows.flatMap((row) => row.kind === "saved" ? [row.sprint] : []);
  const selected = sprints.some((sprint) => sprint.id === current) ? current : "";

  return (
    <label className="flex flex-wrap items-center gap-2">
      Switch sprint
      <select className="max-w-52 rounded border border-foreground/25 bg-background px-2"
        value={selected} onChange={(event) => {
          const sprint = sprints.find(({ id }) => id === event.target.value);
          if (sprint) router.push(`/sprints/${sprint.id}`);
        }}>
        <option value="" disabled>{sprints.length ? "Select a sprint" : "No sprints"}</option>
        {sprints.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      </select>
    </label>
  );
}
