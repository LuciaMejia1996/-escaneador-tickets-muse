import { loadFont } from "@remotion/fonts";
import { staticFile } from "remotion";

loadFont({
  family: "Nunito",
  url: staticFile("fonts/nunito-latin-wght-normal.woff2"),
  weight: "200 1000",
});

loadFont({
  family: "JetBrains Mono",
  url: staticFile("fonts/jetbrains-mono-latin-wght-normal.woff2"),
  weight: "100 800",
});
