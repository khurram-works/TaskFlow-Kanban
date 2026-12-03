import Link from "next/link";
import type { ReactNode } from "react";

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col gap-6 p-8">
      <nav aria-label="Account" className="flex flex-wrap gap-4 text-sm">
        <Link className="underline" href="/">Home</Link>
        <Link className="underline" href="/auth/login">Log in</Link>
        <Link className="underline" href="/auth/signup">Sign up</Link>
      </nav>
      {children}
    </main>
  );
}
