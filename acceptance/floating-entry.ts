import { createFloatingCardPositioner } from "../client/scene/floating";

const shell = document.getElementById("shell")!;
const area = document.getElementById("area")!;
const graph = document.getElementById("graph")!;
const card = document.getElementById("card")!;
// Match the split View: a graph-sized flex track with a shrinkable preferred
// offset and a non-shrinking measured card.
const layer = document.createElement("div");
layer.dataset.testid = "overview-details-layer";
layer.style.cssText = "position:absolute;inset:0;pointer-events:none";
const column = document.createElement("div");
column.style.cssText = "position:absolute;inset:0;padding:12px;display:flex;flex-direction:column;min-height:0";
const topSpacer = document.createElement("div");
topSpacer.dataset.testid = "overview-details-top-spacer";
topSpacer.style.cssText = "flex:0 1 auto;min-height:0";
const row = document.createElement("div");
row.style.cssText = "flex:0 0 auto;max-height:100%;min-height:0;display:flex;flex-direction:row;align-items:flex-start;align-self:stretch";
const leftSpacer = document.createElement("div");
leftSpacer.dataset.testid = "overview-details-left-spacer";
leftSpacer.style.cssText = "flex:0 1 auto;min-width:0";
graph.appendChild(layer); layer.append(column); column.append(topSpacer, row); row.append(leftSpacer, card);
card.style.cssText += ";position:relative;top:auto;left:auto;width:304px;max-width:100%;max-height:100%;flex:0 0 auto;overflow:hidden;display:flex;flex-direction:column";
const state = { dismissals: 0, backgroundEscapes: 0 };
let zoom = 1;
let positioner = createFloatingCardPositioner(graph, card, { onDismiss() {
  state.dismissals++;
  positioner.update(null);
} });

window.addEventListener("keydown", event => {
  if (event.key === "Escape") state.backgroundEscapes++;
});

function sizeShell() {
  shell.style.width = `${window.innerWidth / zoom}px`;
  shell.style.height = `${window.innerHeight / zoom}px`;
  shell.style.zoom = String(zoom);
  area.style.left = `${300 / zoom}px`;
  area.style.top = `${100 / zoom}px`;
  graph.style.left = `${20 / zoom}px`;
  graph.style.top = `${17 / zoom}px`;
}
sizeShell();
window.addEventListener("resize", sizeShell);

function anchor(x: number, y: number) {
  const width = 32, height = 32;
  return { x: Math.max(0, (graph.clientWidth - width) * x),
    y: Math.max(0, (graph.clientHeight - height) * y), width, height };
}
function visible(): Promise<void> {
  const deadline = performance.now() + 2500;
  return new Promise((resolve, reject) => {
    const check = () => {
      if (card.style.visibility === "visible") resolve();
      else if (performance.now() > deadline) reject(new Error("Floating card did not become visible"));
      else requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  });
}

(window as any).floatingTest = {
  state,
  async place(x: number, y: number) {
    positioner.update(null);
    positioner.update(anchor(x, y));
    await visible();
  },
  async rapid() {
    positioner.update(null);
    for (let index = 0; index < 30; index++) positioner.update(anchor(index % 2, (index % 3) / 2));
    positioner.update(anchor(0.5, 0.5));
    await visible();
  },
  stalePosition(x: number, y: number) {
    // Reproduce the installed stale box: overstate the preferred spacer, then
    // trigger a position update and measure synchronously before Floating UI's
    // async candidate resolution. The non-shrinking card must stay bounded.
    topSpacer.style.height = `${(parseFloat(topSpacer.style.height) || 0) + 100}px`;
    positioner.update(anchor(x, y));
    const g = graph.getBoundingClientRect(), c = card.getBoundingClientRect();
    return {
      graph: { x: g.x, y: g.y, width: g.width, height: g.height },
      card: { x: c.x, y: c.y, width: c.width, height: c.height },
      contained: c.x >= g.x && c.y >= g.y && c.x + c.width <= g.x + g.width + 1 && c.y + c.height <= g.y + g.height + 1,
      inset12: c.x >= g.x + 11.5 && c.y >= g.y + 11.5 && c.x + c.width <= g.x + g.width - 11.5 && c.y + c.height <= g.y + g.height - 11.5,
      visibility: card.style.visibility,
    };
  },
  setZoom(value: number) { zoom = value; sizeShell(); },
  offsetParentVariant() {
    area.style.border = "3px solid #cbd5e1";
    area.style.overflow = "auto";
    const spacer = document.createElement("div");
    spacer.style.width = "2200px";
    spacer.style.height = "1300px";
    spacer.style.pointerEvents = "none";
    area.appendChild(spacer);
    area.scrollLeft = 7;
    area.scrollTop = 13;
  },
  dispose() { positioner.dispose(); },
};
