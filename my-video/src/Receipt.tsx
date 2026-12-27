import type React from "react";

// Comercio inventado: ni el nombre ni el NIF son de una empresa real.
export const RECEIPT_WIDTH = 620;
export const RECEIPT_HEIGHT = 840;

const ZIGZAG = (() => {
  const teeth = 20;
  const points = ["0 0", "100% 0"];
  for (let i = teeth * 2; i >= 0; i--) {
    points.push(
      `${(i / (teeth * 2)) * 100}% ${i % 2 === 0 ? "100%" : "calc(100% - 16px)"}`,
    );
  }
  return `polygon(${points.join(", ")})`;
})();

const Row: React.FC<{ readonly left: string; readonly right: string }> = ({
  left,
  right,
}) => (
  <div style={{ display: "flex", justifyContent: "space-between" }}>
    <span>{left}</span>
    <span>{right}</span>
  </div>
);

const Rule = () => (
  <div style={{ borderTop: "3px dashed #0a0a0a", margin: "24px 0" }} />
);

/** Resalta en verde el dato que se está leyendo; `mark` va de 0 a 1. */
const Mark: React.FC<{
  readonly mark: number;
  readonly children: React.ReactNode;
}> = ({ mark, children }) => (
  <span style={{ position: "relative", display: "inline-block" }}>
    <span
      style={{
        position: "absolute",
        inset: "-3px -10px",
        borderRadius: 8,
        backgroundColor: "#86efac",
        transformOrigin: "left",
        scale: `${mark} 1`,
      }}
    />
    <span style={{ position: "relative" }}>{children}</span>
  </span>
);

export const Receipt: React.FC<{
  readonly marks?: readonly [number, number, number, number];
}> = ({ marks = [0, 0, 0, 0] }) => (
  <div
    style={{
      width: RECEIPT_WIDTH,
      height: RECEIPT_HEIGHT,
      boxSizing: "border-box",
      padding: "56px 48px",
      backgroundColor: "#ffffff",
      color: "#0a0a0a",
      clipPath: ZIGZAG,
      fontFamily: "JetBrains Mono",
      fontSize: 27,
      fontWeight: 500,
      lineHeight: 1.55,
    }}
  >
    <div style={{ textAlign: "center" }}>
      <div style={{ fontSize: 46, fontWeight: 800, lineHeight: 1.3 }}>
        <Mark mark={marks[0]}>CAFÉ LA PLAZA</Mark>
      </div>
      <div>
        <Mark mark={marks[1]}>NIF B00000000</Mark>
      </div>
      <div>Factura simplificada 000123</div>
      <div>
        <Mark mark={marks[2]}>26-12-2026 12:07</Mark>
      </div>
    </div>
    <Rule />
    <Row left="2 Café con leche" right="3,20" />
    <Row left="2 Tostada tomate" right="4,80" />
    <Row left="1 Zumo naranja" right="3,50" />
    <Rule />
    <Row left="Base imponible" right="10,45" />
    <Row left="IVA 10 %" right="1,05" />
    <div style={{ fontSize: 50, fontWeight: 800, marginTop: 14 }}>
      <Mark mark={marks[3]}>TOTAL 11,50 €</Mark>
    </div>
    <div style={{ textAlign: "center", marginTop: 28 }}>
      ¡Gracias por su visita!
    </div>
  </div>
);
