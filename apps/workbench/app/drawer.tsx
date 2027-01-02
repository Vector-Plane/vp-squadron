"use client";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";
import { Icon } from "./controls";

type Props = {
  title: string;
  close: () => void;
  pt: boolean;
  children: ReactNode;
  trigger?: HTMLElement | null;
};
export function Drawer({ title, close, pt, children, trigger }: Props) {
  const id = useId(),
    panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    // Weak, so that a page that closed does not stay in memory behind it.
    const opener = trigger ?? document.activeElement,
      weak = opener && new WeakRef(opener);
    const el = panel.current!;
    (
      el.querySelector<HTMLElement>(
        "input:not([disabled]),select:not([disabled]),textarea:not([disabled])",
      ) ?? el
    ).focus({ preventScroll: true });
    return () => {
      const returnTo = weak?.deref();
      if (
        returnTo instanceof HTMLElement &&
        returnTo.isConnected &&
        el.contains(document.activeElement)
      )
        queueMicrotask(() => {
          if (
            returnTo.isConnected &&
            (document.activeElement === document.body ||
              el.contains(document.activeElement))
          )
            returnTo.focus({ preventScroll: true });
        });
    };
  }, [trigger]);
  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing)
        return;
      if (document.querySelector("[data-drawer]") === panel.current) {
        event.preventDefault();
        close();
      }
    }
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [close]);
  return (
    <aside
      data-drawer=""
      className="sidepanel"
      ref={panel}
      tabIndex={-1}
      aria-labelledby={id}
    >
      <header>
        <h2 id={id}>{title}</h2>
        <button
          type="button"
          className="plain"
          onClick={close}
          title={pt ? "Fechar (Esc)" : "Close (Esc)"}
          aria-label={pt ? "Fechar" : "Close"}
        >
          <Icon id="close" />
        </button>
      </header>
      <div className="panel-body">{children}</div>
    </aside>
  );
}
