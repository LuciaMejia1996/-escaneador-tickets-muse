import type React from "react";
import {
  AbsoluteFill,
  Easing,
  Interactive,
  interpolate,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";

const clamp = {
  extrapolateLeft: "clamp",
  extrapolateRight: "clamp",
} as const;
const settle = { ...clamp, easing: Easing.bezier(0.16, 1, 0.3, 1) };

/** Visor de la cámara, con el destello del disparo. */
const ViewfinderInner: React.FC<{ readonly style?: React.CSSProperties }> = ({
  style,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <div style={style}>
      <svg
        width={1080}
        height={1920}
        style={{
          position: "absolute",
          opacity: interpolate(frame, [0.6 * fps, 1 * fps], [0, 1], clamp),
          scale: interpolate(frame, [0.6 * fps, 2 * fps], [1.08, 1], settle),
        }}
      >
        <path
          d="M80 580V480h100M900 480h100v100M1000 1640v100H900M180 1740H80v-100"
          fill="none"
          stroke="#ffffff"
          strokeWidth={10}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <AbsoluteFill
        style={{
          backgroundColor: "#ffffff",
          opacity: interpolate(
            frame,
            [2.4 * fps, 2.5 * fps, 2.95 * fps],
            [0, 0.9, 0],
            clamp,
          ),
        }}
      />
    </div>
  );
};

export const Viewfinder = Interactive.create({
  Component: ViewfinderInner,
  layout: "none",
  schema: {},
});

const DataRowInner: React.FC<{
  readonly label: string;
  readonly value: string;
  readonly style?: React.CSSProperties;
}> = ({ label, value, style }) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  return (
    <div style={{ position: "absolute", left: 80, right: 80, ...style }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          height: 128,
          padding: "0 44px",
          borderRadius: 32,
          backgroundColor: "#171717",
          border: "3px solid #7d7d7d",
          fontFamily: "Nunito",
          opacity: interpolate(
            frame,
            [0, 6, durationInFrames - 6, durationInFrames - 1],
            [0, 1, 1, 0],
            clamp,
          ),
          translate: interpolate(
            frame,
            [0, 0.5 * fps],
            ["0px 60px", "0px 0px"],
            settle,
          ),
        }}
      >
        <span style={{ fontSize: 46, fontWeight: 600, color: "#c9c9c9" }}>
          {label}
        </span>
        <span style={{ fontSize: 54, fontWeight: 800, color: "#ffffff" }}>
          {value}
        </span>
      </div>
    </div>
  );
};

export const DataRow = Interactive.create({
  Component: DataRowInner,
  layout: "none",
  schema: {
    label: { type: "string", default: "", description: "Etiqueta" },
    value: { type: "string", default: "", description: "Valor" },
  },
});

// Mismo patrón que client/src/naming.ts: empresa-nif-tipo-número-fecha-hora.
const FILENAME = [
  "cafe-la-plaza-b00000000-",
  "factura-simplificada-",
  "000123-26-12-2026-12-07.pdf",
];

const FilenameInner: React.FC<{ readonly style?: React.CSSProperties }> = ({
  style,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const total = FILENAME.join("").length;
  const typed = Math.floor(
    interpolate(frame, [0.4 * fps, 1.3 * fps], [0, total], clamp),
  );
  const lineStart = (line: number) => FILENAME.slice(0, line).join("").length;
  return (
    <div style={style}>
      <div
        style={{
          position: "absolute",
          left: 80,
          top: 1160,
          width: 920,
          boxSizing: "border-box",
          padding: "44px 48px",
          borderRadius: 36,
          backgroundColor: "#ffffff",
          color: "#0a0a0a",
          fontFamily: "JetBrains Mono",
          fontSize: 49,
          fontWeight: 700,
          lineHeight: 1.4,
          whiteSpace: "pre",
          opacity: interpolate(
            frame,
            [0, 8, 2.35 * fps, 2.6 * fps],
            [0, 1, 1, 0],
            clamp,
          ),
          translate: interpolate(
            frame,
            [0, 0.5 * fps],
            ["0px 60px", "0px 0px"],
            settle,
          ),
        }}
      >
        {FILENAME.map((line, i) => (
          <div key={line} style={{ minHeight: "1.4em" }}>
            {line.slice(0, Math.max(0, typed - lineStart(i)))}
          </div>
        ))}
      </div>
    </div>
  );
};

export const Filename = Interactive.create({
  Component: FilenameInner,
  layout: "none",
  schema: {},
});

const SavedSignInner: React.FC<{
  readonly children: React.ReactNode;
  readonly style?: React.CSSProperties;
}> = ({ children, style }) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  return (
    <div style={{ position: "absolute", left: 80, right: 80, ...style }}>
      <div
        style={{
          padding: "36px 40px",
          borderRadius: 36,
          textAlign: "center",
          backgroundColor: "#15803d",
          color: "#ffffff",
          fontFamily: "Nunito",
          fontSize: 52,
          fontWeight: 800,
          opacity: interpolate(
            frame,
            [0, 5, durationInFrames - 8, durationInFrames - 1],
            [0, 1, 1, 0],
            clamp,
          ),
          scale: interpolate(frame, [0, 0.4 * fps], [0.85, 1], settle),
        }}
      >
        {children}
      </div>
    </div>
  );
};

export const SavedSign = Interactive.create({
  Component: SavedSignInner,
  layout: "none",
  schema: { ...Interactive.childrenSchema },
});

/** Icono de la app (client/public/icon.svg) con la línea de escaneo animada. */
const AppIconInner: React.FC<{ readonly style?: React.CSSProperties }> = ({
  style,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <div style={style}>
      <svg
        viewBox="0 0 512 512"
        width={440}
        height={440}
        style={{
          position: "absolute",
          left: 320,
          top: 520,
          borderRadius: 100,
          border: "4px solid #7d7d7d",
          opacity: interpolate(frame, [0, 8], [0, 1], clamp),
          scale: interpolate(frame, [0, 0.7 * fps], [0.6, 1], settle),
        }}
      >
        <rect width="512" height="512" fill="#0a0a0a" />
        <path
          d="M172 116h168v280l-28-20-28 20-28-20-28 20-28-20-28 20z"
          fill="#fff"
        />
        <path
          d="M204 168h104M204 212h104M204 256h64"
          stroke="#0a0a0a"
          strokeWidth="16"
          strokeLinecap="round"
        />
        <path
          d="M104 306h304"
          stroke="#22c55e"
          strokeWidth="16"
          strokeLinecap="round"
          style={{
            translate: interpolate(
              frame,
              [0.2 * fps, 1.1 * fps],
              ["0px -180px", "0px 0px"],
              settle,
            ),
          }}
        />
      </svg>
    </div>
  );
};

export const AppIcon = Interactive.create({
  Component: AppIconInner,
  layout: "none",
  schema: {},
});
