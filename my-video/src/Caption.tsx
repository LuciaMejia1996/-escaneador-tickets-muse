import type React from "react";
import {
  Easing,
  Interactive,
  interpolate,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";

type Props = {
  readonly children: React.ReactNode;
  readonly detail: string;
  readonly style?: React.CSSProperties;
};

const CaptionInner: React.FC<Props> = ({ children, detail, style }) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();

  return (
    <div
      style={{
        position: "absolute",
        left: 80,
        right: 80,
        top: 150,
        textAlign: "center",
        fontFamily: "Nunito",
        ...style,
      }}
    >
      <div
        style={{
          opacity: interpolate(
            frame,
            [0, 8, durationInFrames - 6, durationInFrames - 1],
            [0, 1, 1, 0],
            { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
          ),
          translate: interpolate(
            frame,
            [0, 0.6 * fps],
            ["0px 50px", "0px 0px"],
            {
              easing: Easing.bezier(0.16, 1, 0.3, 1),
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
            },
          ),
        }}
      >
        <div style={{ lineHeight: 1.05, letterSpacing: "-0.02em" }}>
          {children}
        </div>
        <div
          style={{
            marginTop: 20,
            fontSize: 48,
            fontWeight: 600,
            color: "#c9c9c9",
          }}
        >
          {detail}
        </div>
      </div>
    </div>
  );
};

export const Caption = Interactive.create({
  Component: CaptionInner,
  layout: "none",
  schema: {
    ...Interactive.textSchema,
    ...Interactive.childrenSchema,
    detail: { type: "string", default: "", description: "Detalle" },
  },
});
