import { TaskForm } from "../task-form";

export default async function CreateTaskPage({ params }: PageProps<"/sprints/[sprintId]/tasks/create">) {
  const { sprintId } = await params;
  return <TaskForm sprintId={sprintId.toLowerCase()} />;
}
