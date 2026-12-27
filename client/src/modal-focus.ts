// Focus management for every modal window in the app (WCAG 2.2 AA:
// 2.1.1 Keyboard, 2.1.2 No Keyboard Trap, 2.4.3 Focus Order,
// 2.4.7 Focus Visible, 4.1.2 Name Role Value).
//
// Each open dialog registers itself on a stack; only the topmost one
// traps Tab / Shift+Tab inside itself and answers Escape, so nested
// windows («Configuración» with «Sincronizar…» or «Borrar todo» on
// top) never fight over the keyboard. On open, focus moves into the
// dialog (its autofocus control when it has one, otherwise its first
// control, otherwise the dialog itself); on close, focus returns to
// the control that opened it, or to the page heading when that
// control is gone (for example after the ticket moved lists).

import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "summary",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

const modalStack: symbol[] = [];

// Recent focus history, so a dialog can return focus to its opener
// even though an autofocus control inside it takes focus before the
// trap's effect runs (the opener is the last focused element that
// is not inside the dialog).
const focusHistory: HTMLElement[] = [];
let historyListening = false;
function trackFocusHistory() {
  if (historyListening) return;
  historyListening = true;
  document.addEventListener(
    "focusin",
    (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (focusHistory[focusHistory.length - 1] !== target) {
        focusHistory.push(target);
        if (focusHistory.length > 12) focusHistory.shift();
      }
    },
    true,
  );
}

// Start tracking from page load so the very first dialog already
// knows its opener.
if (typeof document !== "undefined") trackFocusHistory();

function focusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
  ).filter(
    (element) =>
      !element.hasAttribute("disabled") &&
      element.getAttribute("aria-hidden") !== "true" &&
      element.getClientRects().length > 0,
  );
}

function focusFirst(container: HTMLElement) {
  const target =
    container.querySelector<HTMLElement>("[data-autofocus]") ??
    focusableElements(container)[0] ??
    container;
  target.focus();
}

export function useFocusTrap(
  containerRef: RefObject<HTMLElement | null>,
  {
    active = true,
    onEscape,
  }: {
    active?: boolean;
    onEscape?: () => void;
  } = {},
) {
  const escapeRef = useRef(onEscape);
  escapeRef.current = onEscape;

  useEffect(() => {
    if (!active) return;
    const element = containerRef.current;
    if (!element) return;
    const container: HTMLElement = element;

    const token = Symbol("modal");
    modalStack.push(token);
    const isTop = () => modalStack[modalStack.length - 1] === token;

    trackFocusHistory();
    const currentActive = document.activeElement;
    const previouslyFocused =
      currentActive instanceof HTMLElement &&
      !container.contains(currentActive)
        ? currentActive
        : ([...focusHistory]
            .reverse()
            .find(
              (element) =>
                element.isConnected && !container.contains(element),
            ) ?? null);

    // Move focus inside unless an autofocus control already took it.
    if (!container.contains(document.activeElement)) {
      focusFirst(container);
    }

    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (!isTop()) return;
      if (event.key === "Escape" && escapeRef.current) {
        event.preventDefault();
        event.stopPropagation();
        escapeRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const elements = focusableElements(container);
      if (elements.length === 0) {
        // Nothing operable right now (e.g. while deleting): keep
        // focus on the dialog itself instead of letting it escape
        // to the page behind.
        event.preventDefault();
        container.focus();
        return;
      }
      const first = elements[0] as HTMLElement;
      const last = elements[elements.length - 1] as HTMLElement;
      const current = document.activeElement;
      if (event.shiftKey) {
        if (current === first || !container.contains(current)) {
          event.preventDefault();
          last.focus();
        }
      } else if (current === last || !container.contains(current)) {
        event.preventDefault();
        first.focus();
      }
    }

    // If focus lands outside the topmost dialog anyway (a control
    // becoming disabled mid-action drops focus to <body>), pull it
    // back in so keyboard and screen-reader users are never stranded
    // behind the modal.
    function onFocusIn(event: FocusEvent) {
      if (!isTop()) return;
      const target = event.target as Node | null;
      if (target && !container.contains(target)) {
        focusFirst(container);
      }
    }

    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("focusin", onFocusIn, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("focusin", onFocusIn, true);
      const at = modalStack.indexOf(token);
      if (at >= 0) modalStack.splice(at, 1);
      // Return focus to the opener when it is still there and
      // usable; otherwise to the current view's heading, so focus
      // never silently resets to the top of the document.
      const openerUsable =
        previouslyFocused !== null &&
        previouslyFocused.isConnected &&
        !previouslyFocused.hasAttribute("disabled");
      if (openerUsable) {
        previouslyFocused.focus();
      } else if (modalStack.length === 0) {
        document
          .querySelector<HTMLElement>("[data-view-heading]")
          ?.focus({ preventScroll: true });
      }
    };
    // containerRef is stable; re-running only when the dialog opens
    // or closes keeps the stack order and the opener intact.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);
}
