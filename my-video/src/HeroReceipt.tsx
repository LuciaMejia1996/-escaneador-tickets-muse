import type React from "react";
import {
  Easing,
  Interactive,
  interpolate,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { Receipt, RECEIPT_HEIGHT, RECEIPT_WIDTH } from "./Receipt";

const clamp = {
  extrapolateLeft: "clamp",
  extrapolateRight: "clamp",
} as const;
const smooth = { ...clamp, easing: Easing.bezier(0.65, 0, 0.35, 1) };
const settle = { ...clamp, easing: Easing.bezier(0.16, 1, 0.3, 1) };

// Tiradores del recorte: empiezan sueltos y se ajustan a las esquinas.
const LOOSE = [
  [-60, -60],
  [RECEIPT_WIDTH + 30, -80],
  [RECEIPT_WIDTH + 45, RECEIPT_HEIGHT + 40],
  [-60, RECEIPT_HEIGHT + 90],
];
const TIGHT = [
  [0, 0],
  [RECEIPT_WIDTH, 0],
  [RECEIPT_WIDTH, RECEIPT_HEIGHT],
  [0, RECEIPT_HEIGHT],
];

/**
 * El mismo ticket durante todo el vídeo: cae arrugado, se recorta, se
 * endereza, se limpia, se leen sus datos y se convierte en el PDF.
 */
const HeroReceiptInner: React.FC<{ readonly style?: React.CSSProperties }> = ({
  style,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const drop = interpolate(frame, [0, 0.8 * fps], [0, 1], settle);
  const snap = interpolate(frame, [3.2 * fps, 3.9 * fps], [0, 1], smooth);
  const flat = interpolate(frame, [4.2 * fps, 5 * fps], [0, 1], smooth);
  const clean = interpolate(frame, [5.1 * fps, 6.4 * fps], [0, 1], smooth);
  const read = interpolate(frame, [7 * fps, 7.7 * fps], [0, 1], smooth);
  const file = interpolate(frame, [11 * fps, 11.6 * fps], [0, 1], smooth);
  const leave = interpolate(frame, [13.6 * fps, 14 * fps], [0, 1], {
    ...clamp,
    easing: Easing.in(Easing.cubic),
  });

  const outline = interpolate(
    frame,
    [3 * fps, 3.2 * fps, 5 * fps, 5.2 * fps],
    [0, 1, 1, 0],
    clamp,
  );
  const corners = LOOSE.map(([x, y], i) => [
    x + (TIGHT[i][0] - x) * snap,
    y + (TIGHT[i][1] - y) * snap,
  ]);
  const markAt = (seconds: number) =>
    interpolate(
      frame,
      [seconds * fps, (seconds + 0.35) * fps, 10.8 * fps, 11 * fps],
      [0, 1, 1, 0],
      clamp,
    );

  const y = 1090 - 370 * read + 20 * file;
  const scale = (1.35 - 0.35 * drop) * (0.94 + 0.06 * flat) * (1 - 0.3 * read);

  return (
    <div style={style}>
      <div
        style={{
          position: "absolute",
          left: 540 - RECEIPT_WIDTH / 2,
          top: y - RECEIPT_HEIGHT / 2,
          width: RECEIPT_WIDTH,
          height: RECEIPT_HEIGHT,
          opacity: 1 - leave,
          transform: `perspective(1800px) scale(${scale * (1 - 0.35 * leave)}) rotateX(${24 * (1 - flat)}deg) rotateY(${-14 * (1 - flat)}deg) rotateZ(${(-11 - 14 * (1 - drop)) * (1 - flat)}deg)`,
        }}
      >
        <svg width="0" height="0" style={{ position: "absolute" }}>
          <filter id="crumple" x="-8%" y="-8%" width="116%" height="116%">
            <feTurbulence
              type="turbulence"
              baseFrequency="0.0045 0.0055"
              numOctaves={3}
              seed={12}
              result="folds"
            />
            <feDisplacementMap
              in="SourceGraphic"
              in2="folds"
              scale={40}
              xChannelSelector="R"
              yChannelSelector="G"
              result="bent"
            />
            <feDiffuseLighting
              in="folds"
              surfaceScale={30}
              diffuseConstant={1.12}
              lightingColor="#e6e1d6"
              result="light"
            >
              <feDistantLight azimuth={235} elevation={60} />
            </feDiffuseLighting>
            <feComposite in="bent" in2="light" operator="arithmetic" k1={1} />
          </filter>
        </svg>

        {clean < 1 ? (
          <div
            style={{
              position: "absolute",
              inset: 0,
              filter: "drop-shadow(0 40px 45px rgba(0,0,0,0.65))",
            }}
          >
            <div
              style={{
                // Solo queda arrugado lo que la línea aún no ha recorrido.
                clipPath: `inset(${clean > 0 ? clean * RECEIPT_HEIGHT : -80}px -80px -80px -80px)`,
              }}
            >
              <div style={{ filter: "url(#crumple)" }}>
                <Receipt />
              </div>
            </div>
          </div>
        ) : null}

        {clean > 0 ? (
          <div
            style={{
              position: "absolute",
              inset: 0,
              clipPath: `inset(0 0 ${(1 - clean) * 100}% 0)`,
            }}
          >
            <Receipt
              marks={[markAt(8), markAt(8.45), markAt(8.9), markAt(9.35)]}
            />
          </div>
        ) : null}

        {clean > 0 && clean < 1 ? (
          <div
            style={{
              position: "absolute",
              left: -70,
              right: -70,
              top: clean * RECEIPT_HEIGHT - 6,
              height: 12,
              borderRadius: 6,
              backgroundColor: "#22c55e",
              boxShadow: "0 0 50px 10px rgba(34,197,94,0.55)",
            }}
          />
        ) : null}

        <svg
          width={RECEIPT_WIDTH}
          height={RECEIPT_HEIGHT}
          style={{
            position: "absolute",
            inset: 0,
            overflow: "visible",
            opacity: outline,
          }}
        >
          <polygon
            points={corners.map((c) => c.join(",")).join(" ")}
            fill="rgba(34,197,94,0.12)"
            stroke="#22c55e"
            strokeWidth={8}
          />
          {corners.map(([cx, cy], i) => (
            <circle
              key={i}
              cx={cx}
              cy={cy}
              r={24}
              fill="#ffffff"
              stroke="#22c55e"
              strokeWidth={8}
            />
          ))}
        </svg>

        <div
          style={{
            position: "absolute",
            right: -60,
            bottom: 50,
            padding: "10px 40px",
            borderRadius: 28,
            backgroundColor: "#0a0a0a",
            border: "6px solid #ffffff",
            color: "#ffffff",
            fontFamily: "Nunito",
            fontSize: 84,
            fontWeight: 900,
            opacity: file,
            scale: String(0.6 + 0.4 * file),
          }}
        >
          PDF
        </div>
      </div>
    </div>
  );
};

export const HeroReceipt = Interactive.create({
  Component: HeroReceiptInner,
  layout: "none",
  schema: {},
});
