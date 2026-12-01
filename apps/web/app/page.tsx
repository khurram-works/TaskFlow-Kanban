import Link from "next/link";

export default function HomePage() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 p-8">
      <h1 className="text-3xl font-semibold tracking-tight">TaskFlow</h1>
      <p className="text-foreground/80">
        Home — sprint Kanban board and REST API starter.
      </p>
      <nav className="flex flex-wrap gap-4 text-sm">
        <Link className="underline" href="/auth/login">
          Login
        </Link>
        <Link className="underline" href="/auth/signup">
          Signup
        </Link>
        <Link className="underline" href="/sprints">
          Sprints
        </Link>
      </nav>
    </main>
  );
}
