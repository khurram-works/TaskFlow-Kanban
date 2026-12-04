"use client";

import { useId, useLayoutEffect, useRef, type ReactNode } from "react";

export function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const heading = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    const opener = document.activeElement;
    element?.showModal();
    return () => {
      element?.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  return (
    <dialog ref={dialog} aria-labelledby={heading}
      className="m-auto max-h-[85vh] w-[min(90vw,36rem)] overflow-auto rounded-lg border border-foreground/20 bg-background p-6 text-foreground backdrop:bg-black/50"
      onCancel={(event) => { event.preventDefault(); close(); }}>
      <div className="flex items-start justify-between gap-4">
        <h2 id={heading} className="break-words text-xl font-semibold">{title}</h2>
        <button type="button" className="underline" onClick={close} autoFocus>Close</button>
      </div>
      {children}
    </dialog>
  );
}
