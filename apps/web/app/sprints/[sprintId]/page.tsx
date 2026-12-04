import { KanbanBoard } from "./kanban-board";

export default async function SprintBoardPage({ params }: PageProps<"/sprints/[sprintId]">) {
  const { sprintId } = await params;
  return <KanbanBoard sprintId={sprintId.toLowerCase()} />;
}
