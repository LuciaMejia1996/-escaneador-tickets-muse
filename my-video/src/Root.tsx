import { Composition } from "remotion";
import { TicketPromo } from "./TicketPromo";

export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="TicketPromo"
        component={TicketPromo}
        durationInFrames={510}
        fps={30}
        width={1080}
        height={1920}
      />
    </>
  );
};
