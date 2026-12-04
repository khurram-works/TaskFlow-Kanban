import { TaskForm } from "../../task-form";

export default async function EditTaskPage({ params }: PageProps<"/sprints/[sprintId]/tasks/[taskId]/edit">) {
  const { sprintId, taskId } = await params;
  return <TaskForm sprintId={sprintId.toLowerCase()} taskId={taskId.toLowerCase()} />;
}
