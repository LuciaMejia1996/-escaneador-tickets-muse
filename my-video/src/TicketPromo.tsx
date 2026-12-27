import {
  AbsoluteFill,
  Easing,
  Interactive,
  interpolate,
  Track,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { Caption } from "./Caption";
import "./fonts";
import { HeroReceipt } from "./HeroReceipt";
import { AppIcon, DataRow, Filename, SavedSign, Viewfinder } from "./Overlays";

const EndTitle = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <>
      <Interactive.Div
        name="Nombre de la app"
        style={{
          position: "absolute",
          left: 80,
          right: 80,
          top: 1040,
          textAlign: "center",
          fontFamily: "Nunito",
          fontSize: 124,
          fontWeight: 900,
          lineHeight: 1.05,
          letterSpacing: "-0.02em",
          color: "#ffffff",
          opacity: interpolate(frame, [14.2 * fps, 14.5 * fps], [0, 1], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
          }),
          translate: interpolate(
            frame,
            [14.2 * fps, 14.8 * fps],
            ["0px 50px", "0px 0px"],
            {
              easing: Easing.bezier(0.16, 1, 0.3, 1),
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
            },
          ),
        }}
      >
        Escaneador de tickets
      </Interactive.Div>
      <Interactive.Div
        name="Cierre"
        style={{
          position: "absolute",
          left: 80,
          right: 80,
          top: 1345,
          textAlign: "center",
          fontFamily: "Nunito",
          fontSize: 60,
          fontWeight: 600,
          color: "#c9c9c9",
          opacity: interpolate(frame, [14.6 * fps, 15 * fps], [0, 1], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
          }),
        }}
      >
        De la foto al PDF
      </Interactive.Div>
    </>
  );
};

export const TicketPromo = () => {
  const { fps } = useVideoConfig();
  return (
    <AbsoluteFill
      style={{
        background:
          "radial-gradient(circle at 50% 56%, #2b2b2b 0%, #0a0a0a 68%)",
      }}
    >
      <HeroReceipt name="Ticket" durationInFrames={14 * fps} />
      <Viewfinder name="Visor de la cámara" durationInFrames={3 * fps} />

      <Track name="Titulares">
        <Caption
          name="Titular 1"
          durationInFrames={2.9 * fps}
          detail="Hazle una foto"
          style={{ fontSize: 112, fontWeight: 900, color: "#ffffff" }}
        >
          ¿Otro ticket arrugado?
        </Caption>
        <Caption
          name="Titular 2"
          from={3 * fps}
          durationInFrames={3.9 * fps}
          detail="Lo endereza y lo limpia"
          style={{ fontSize: 112, fontWeight: 900, color: "#ffffff" }}
        >
          Se recorta solo
        </Caption>
        <Caption
          name="Titular 3"
          from={7 * fps}
          durationInFrames={3.9 * fps}
          detail="Tú solo los revisas"
          style={{ fontSize: 112, fontWeight: 900, color: "#ffffff" }}
        >
          Lee los datos
        </Caption>
        <Caption
          name="Titular 4"
          from={11 * fps}
          durationInFrames={2.7 * fps}
          detail="Empresa, NIF, número, fecha y hora"
          style={{ fontSize: 112, fontWeight: 900, color: "#ffffff" }}
        >
          Y le pone nombre
        </Caption>
      </Track>

      <DataRow
        name="Dato: empresa"
        from={8.1 * fps}
        durationInFrames={2.9 * fps}
        label="Empresa"
        value="Café La Plaza"
        style={{ top: 1130 }}
      />
      <DataRow
        name="Dato: NIF"
        from={8.55 * fps}
        durationInFrames={2.45 * fps}
        label="NIF"
        value="B00000000"
        style={{ top: 1280 }}
      />
      <DataRow
        name="Dato: fecha"
        from={9 * fps}
        durationInFrames={2 * fps}
        label="Fecha y hora"
        value="26-12-2026 12:07"
        style={{ top: 1430 }}
      />
      <DataRow
        name="Dato: total"
        from={9.45 * fps}
        durationInFrames={1.55 * fps}
        label="Total"
        value="11,50 €"
        style={{ top: 1580 }}
      />

      <Filename
        name="Nombre del PDF"
        from={11.2 * fps}
        durationInFrames={2.6 * fps}
      />
      <SavedSign
        name="Cartel de guardado"
        from={12.6 * fps}
        durationInFrames={1.2 * fps}
        style={{ top: 1500 }}
      >
        Ticket guardado correctamente.
      </SavedSign>

      <AppIcon name="Icono" from={14 * fps} />
      <EndTitle />
    </AbsoluteFill>
  );
};
