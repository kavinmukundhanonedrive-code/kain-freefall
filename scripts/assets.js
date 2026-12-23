const fs = require("node:fs");
const { Resvg } = require("@resvg/resvg-js");
for (const [source, target, width] of [
  ["assets/icon.svg", "assets/tray.png", 36],
]) {
  const svg = new Resvg(fs.readFileSync(source), {
    fitTo: { mode: "width", value: width },
    font: { defaultFontFamily: "Arial" },
  });
  fs.writeFileSync(target, svg.render().asPng());
}
