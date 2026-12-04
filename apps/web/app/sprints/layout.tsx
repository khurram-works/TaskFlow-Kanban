import { Suspense, type ReactNode } from "react";
import { Dashboard } from "./dashboard";
import { SprintRouteGuard, SprintSessionLoading } from "./sprint-route-guard";

export default function SprintLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<SprintSessionLoading />}>
      <SprintRouteGuard>
        <Dashboard>
          <Suspense fallback={<p role="status" className="mx-auto w-full max-w-5xl p-8">Loading sprint page…</p>}>
            {children}
          </Suspense>
        </Dashboard>
      </SprintRouteGuard>
    </Suspense>
  );
}
