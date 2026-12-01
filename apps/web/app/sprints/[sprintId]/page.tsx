export default function SprintBoardPage() {
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-4 p-8">
      <h1 className="text-2xl font-semibold">Sprint board</h1>
      <p className="text-foreground/80">
        Board shell for this sprint. Columns Todo / In Progress / Done will land
        with drag-and-drop later.
      </p>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <section className="rounded-lg border border-foreground/15 p-4">
          <h2 className="font-medium">Todo</h2>
        </section>
        <section className="rounded-lg border border-foreground/15 p-4">
          <h2 className="font-medium">In Progress</h2>
        </section>
        <section className="rounded-lg border border-foreground/15 p-4">
          <h2 className="font-medium">Done</h2>
        </section>
      </div>
    </main>
  );
}
