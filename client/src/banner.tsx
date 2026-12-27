import type { ReactNode } from "react";

// One sign style for the whole app, in the user's colours: green when a
// task has gone well (photo received, ticket saved, upload done…),
// red when there is a problem, and yellow only for warnings that are
// neither (for example, a ticket that is already saved). Every sign
// can be closed with the little cross in its corner; closing only
// hides the sign, it never undoes or blocks the action behind it.
//
// Accessibility (WCAG 2.2 AA): the message itself is a live region —
// errors interrupt (role="alert"), successes and warnings are polite
// status messages (role="status", 4.1.3) — while the close button
// sits outside that region so screen readers announce the message,
// not «Cerrar aviso». Meaning is never carried by colour alone
// (1.4.1): every sign has its icon and its text says what happened.
export type BannerTone = "success" | "error" | "warning";

const TONE_CLASS: Record<BannerTone, string> = {
  success: "bg-[var(--success-bg)] text-[var(--success)]",
  error: "bg-[var(--error-bg)] text-[var(--error)]",
  warning: "bg-[var(--warning-bg)] text-[var(--warning)]",
};

function BannerIcon({ tone }: { tone: BannerTone }) {
  const paths =
    tone === "success"
      ? ["M4 12.5l5 5L20 6.5"]
      : ["M12 3 2 21h20L12 3z", "M12 10v5", "M12 18h.01"];
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {paths.map((path) => (
        <path key={path} d={path} />
      ))}
    </svg>
  );
}

export function StatusBanner({
  tone,
  onClose,
  className = "",
  id,
  children,
}: {
  tone: BannerTone;
  onClose: () => void;
  className?: string;
  // Lets a field point at its error sign with aria-describedby.
  id?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={`flex min-w-0 items-start gap-2 rounded-2xl px-3 py-2.5 ${TONE_CLASS[tone]} ${className}`}
    >
      <span className="mt-0.5 shrink-0" aria-hidden="true">
        <BannerIcon tone={tone} />
      </span>
      <div
        id={id}
        role={tone === "error" ? "alert" : "status"}
        className="min-w-0 flex-1"
      >
        {children}
      </div>
      <button
        type="button"
        aria-label="Cerrar aviso"
        className={`-my-1 -mr-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-full focus-visible:[outline-color:currentColor] ${
          tone === "warning" ? "hover:bg-black/10" : "hover:bg-white/15"
        }`}
        onClick={onClose}
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          focusable="false"
        >
          <path d="M5 5l14 14" />
          <path d="M19 5L5 19" />
        </svg>
      </button>
    </div>
  );
}
