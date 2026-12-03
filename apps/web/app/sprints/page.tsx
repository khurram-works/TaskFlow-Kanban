import { SprintList } from "./sprint-list";

export default function SprintsPage() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 p-8">
      <h1 className="text-2xl font-semibold">Sprints</h1>
      <SprintList />
    </main>
  );
}
