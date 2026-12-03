import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { SprintRouteGuard, SprintSessionLoading } from "./sprint-route-guard";

export default function SprintLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<SprintSessionLoading />}>
      <SprintRouteGuard>
        <nav aria-label="Main" className="mx-auto flex w-full max-w-5xl gap-4 px-8 pt-8 text-sm">
          <Link className="underline" href="/">Home</Link>
          <Link className="underline" href="/sprints">Sprints</Link>
        </nav>
        {children}
      </SprintRouteGuard>
    </Suspense>
  );
}
