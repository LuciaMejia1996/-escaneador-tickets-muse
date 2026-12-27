import { useRef, type ReactNode } from "react";

// A «pick a photo» button: a real, visible <button> whose tap handler
// opens the file input synchronously, inside the same user gesture.
//
// It used to be a <label htmlFor> forwarding the tap to an sr-only
// (1px, clipped) input, and on the user's Android that stopped opening
// anything: in «Enviar foto al PC» the code paired fine, but neither
// «Fotografiar ticket» nor «Elegir de la galería» opened the camera
// or the gallery. Label-forwarded activation of a clipped input is
// exactly the path Android WebViews are flaky about; a button handler
// calling input.click() in the tap itself is the standard pattern
// they honour. The input stays sr-only and out of the tab order —
// the button is the control, with the accessible name and focus ring.
export function PhotoPickButton({
  ariaLabel,
  captureCamera = false,
  onFile,
  className = "",
  children,
}: {
  ariaLabel: string;
  // True opens the rear camera straight away; false opens the
  // gallery/file picker.
  captureCamera?: boolean;
  onFile: (file: File | undefined) => void;
  // Visual classes for the button face (colours, border…); layout
  // (flex, min-height, padding, text size) is set here so every
  // picker in the app matches.
  className?: string;
  children: ReactNode;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  return (
    <>
      <button
        type="button"
        aria-label={ariaLabel}
        className={`flex min-h-14 w-full cursor-pointer items-center justify-center gap-2 rounded-full px-6 text-lg font-bold ${className}`}
        onClick={() => inputRef.current?.click()}
      >
        {children}
      </button>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        capture={captureCamera ? "environment" : undefined}
        aria-hidden="true"
        tabIndex={-1}
        className="sr-only"
        onChange={(event) => {
          onFile(event.target.files?.[0]);
          // Reset so picking the same photo again still fires.
          event.target.value = "";
        }}
      />
    </>
  );
}
