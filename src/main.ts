type DesktopBridge = { invoke: <T = any>(command: string, args?: any) => Promise<T>; minimize: () => void; toggleMaximize: () => void; close: () => void; on: (event: string, callback: (payload: any) => void) => () => void };
declare global { interface Window { studioDesk: DesktopBridge } }
const invoke = window.studioDesk.invoke;
import { THINKING_LABELS, thinkingDefault, type ChatMessage, type EditView, type Conversation, type ConversationMeta, type MessagePart, type ModelInfo } from "./models";
import "./style.css";

type ModelCategory = "All" | "Featured" | "Gemini" | "Custom" | "Live" | "Images" | "Video" | "Audio" | "Music" | "Agents" | "Gemma";
type ProviderModelDraft = { id: string; name: string; reasoning: boolean; image: boolean };
type ProviderDraft = { id: string; name: string; api: string; baseUrl: string; apiKey: string; showKey: boolean; models: ProviderModelDraft[]; headers: { name: string; value: string }[] };
type ProviderMeta = { id: string; name: string; api: string; baseUrl: string; models: ProviderModelDraft[]; hasKey: boolean; headerNames: string[] };
const blankDraft = (): ProviderDraft => ({ id: "", name: "", api: "openai-compatible", baseUrl: "", apiKey: "", showKey: false, models: [{ id: "", name: "", reasoning: false, image: false }], headers: [] });

type AppState = {
  hasKey: boolean;
  keyBusy: boolean;
  models: ModelInfo[];
  selectedModelId: string;
  thinking: string;
  query: string;
  category: ModelCategory;
  pickerOpen: boolean;
  favorites: Set<string>;
  messages: ChatMessage[];
  busy: boolean;
  activeRequestId: string;
  keyError: string;
  appError: string;
  settingsOpen: boolean;
  modelLoadBusy: boolean;
  projectPath: string;
  projectMode: boolean;
  fullAccess: boolean;
  webSearch: boolean;
  conversationId: string;
  historyOpen: boolean;
  conversations: ConversationMeta[];
  statusText: string;
  viewer: { mi: number; pi: number } | null;
  providerOpen: boolean;
  providers: ProviderMeta[];
  providerDraft: ProviderDraft;
  providerBusy: boolean;
  providerError: string;
  liveThinking: { startedAt: number; text: string } | null;
  providerEditingId: string;
};

const state: AppState = {
  hasKey: false, keyBusy: false, models: [], selectedModelId: "gemini-3.5-flash-lite", thinking: "minimal",
  query: "", category: "Featured", pickerOpen: false, favorites: new Set(), messages: [], busy: false,
  activeRequestId: "", keyError: "", appError: "", settingsOpen: false, modelLoadBusy: false, projectPath: "", projectMode: true, fullAccess: true, webSearch: true,
  conversationId: "", historyOpen: false, conversations: [], statusText: "", viewer: null,
  providerOpen: false, providers: [], providerDraft: blankDraft(), providerBusy: false, providerError: "",
  liveThinking: null, providerEditingId: "",
};

const app = document.querySelector<HTMLDivElement>("#app")!;

// Pending image attachments for the next prompt (sent as OpenAI image_url parts; custom providers only).
let attachments: { name: string; url: string }[] = [];
// The unsent prompt lives here, not in the DOM: renderShell() rebuilds the whole page, so anything only in the textarea is lost.
// It is cleared only when the prompt is sent, on a new chat, or when the program closes (never saved to disk).
let draft = "";
const SLASH_COMMANDS = [{ name: "compact" }];
let slashIndex = 0;
let slashDismissed = false;
function clearDraft(): void { draft = ""; const el = document.querySelector<HTMLTextAreaElement>("#prompt-input"); if (el) { el.value = ""; growPrompt(el); } }
// App name: "Claude" in orange, "AI Studio" in an RGB-style animation that fades in and out through ONLY Google blue, red, yellow and green.
function brandHtml(): string {
  let i = 0;
  const letters = Array.from("AI Studio").map((c) => c === " " ? " " : `<span class="bc" style="--i:${i++}">${c}</span>`).join("");
  return `<span class="brand-name"><span class="bc-claude">Claude</span> ${letters}</span>`;
}
// ---- Clawd pet (pixel mascot) ----
// Lives in its own layer (so UI re-renders never reset him) and sits in the empty space of the Run settings panel until he is moved.
//  - eyes follow the cursor; slowly stroking his forehead back and forth makes him happy
//  - click-hold-drag the body to carry him anywhere (double-click sends him home)
//  - grab any of his 4 legs and he hangs from it: a real rigid-body pendulum (swing him around in circles and he swings in circles);
//    let go and he is thrown with the speed of the swing, then flips back upright
//  - circle the mouse around him 3+ times and he gets dizzy, topples over, lies still, then slowly gets back up
//  - without gravity he strolls around too (inside his home panel while docked, anywhere once you have moved him)
const CL_W = 120, CL_K = CL_W / 32, CL_H = 20 * CL_K;          // size in px, px per SVG unit
const CL_COM = { x: 16, y: 9 };                                  // his centre of mass (SVG units)
// swirl drawn in his eyes when he is dizzy
const CL_SPIRAL = (() => { let d = ""; for (let a = 0; a <= 4 * Math.PI + 0.01; a += 0.35) { const r = 0.16 * a + 0.05; d += `${d ? "L" : "M"}${(Math.cos(a) * r).toFixed(2)} ${(Math.sin(a) * r).toFixed(2)}`; } return d; })();
const CL_SVG = `<div class="cl-fx"></div>
  <svg viewBox="0 0 32 20" width="${CL_W}" height="${CL_H}" shape-rendering="crispEdges" aria-hidden="true">
    <g class="cl-bounce">
      <g class="cl-legs">
        <rect class="cl-leg" data-leg="0" x="6" y="16" width="2" height="4"/><rect class="cl-leg" data-leg="1" x="10" y="16" width="2" height="4"/>
        <rect class="cl-leg" data-leg="2" x="20" y="16" width="2" height="4"/><rect class="cl-leg" data-leg="3" x="24" y="16" width="2" height="4"/>
      </g>
      <g class="cl-torso">
        <rect class="cl-armL" x="0" y="8" width="4" height="4"/><rect class="cl-armR" x="28" y="8" width="4" height="4"/>
        <rect x="4" y="0" width="24" height="16"/>
        <g class="cl-eyes">
          <g class="cl-eyes-open"><g class="cl-blink"><rect class="cl-eye" x="8" y="4" width="2" height="4"/><rect class="cl-eye" x="22" y="4" width="2" height="4"/></g></g>
          <g class="cl-eyes-happy">
            <g transform="translate(9 6)"><rect class="cl-eye" x="-1" y="-1.2" width="2" height="1"/><rect class="cl-eye" x="-2" y="-.2" width="1" height="1.6"/><rect class="cl-eye" x="1" y="-.2" width="1" height="1.6"/></g>
            <g transform="translate(23 6)"><rect class="cl-eye" x="-1" y="-1.2" width="2" height="1"/><rect class="cl-eye" x="-2" y="-.2" width="1" height="1.6"/><rect class="cl-eye" x="1" y="-.2" width="1" height="1.6"/></g>
          </g>
          <g class="cl-eyes-dizzy"><g transform="translate(9 6)"><g class="cl-spin"><circle r="2.3" fill="none"/><path d="${CL_SPIRAL}" fill="none" stroke="#121212" stroke-width=".62" stroke-linecap="square" shape-rendering="geometricPrecision"/></g></g><g transform="translate(23 6)"><g class="cl-spin"><circle r="2.3" fill="none"/><path d="${CL_SPIRAL}" fill="none" stroke="#121212" stroke-width=".62" stroke-linecap="square" shape-rendering="geometricPrecision"/></g></g></g>
          <g class="cl-eyes-sleep"><rect class="cl-eye" x="7.6" y="6.4" width="2.8" height=".8"/><rect class="cl-eye" x="21.6" y="6.4" width="2.8" height=".8"/></g>
        </g>
      </g>
    </g>
    <g class="cl-hits"><rect data-leg="0" x="5.4" y="15.5" width="3.2" height="4.5"/><rect data-leg="1" x="9.4" y="15.5" width="3.2" height="4.5"/><rect data-leg="2" x="19.4" y="15.5" width="3.2" height="4.5"/><rect data-leg="3" x="23.4" y="15.5" width="3.2" height="4.5"/></g>
  </svg>`;
const LEG_X = [6, 10, 20, 24];
type ClDrag = { kind: "body" | "leg"; ox: number; oy: number; sx: number; sy: number; moved: boolean; leg?: number };
type ClDizzy = { t0: number; dir: number; ang: number; box: HTMLElement };
const clawd = {
  el: null as HTMLElement | null,
  x: 0, y: 0, placed: false, free: false, returning: false,
  mx: -1, my: -1, lastMove: Date.now(), lastTouch: Date.now(), wakeUntil: 0, asleep: false, lastX: 0, lastT: 0, lastDir: 0, run: 0, revs: [] as number[], happyUntil: 0, lastFx: 0,
  drag: null as ClDrag | null, px: 0, py: 0, vx: 0, vyd: 0, lastDragX: 0, lastDragY: 0, lastDragT: 0, lean: 0, tk: 1,
  // hanging by a leg: th/om = absolute angle + angular velocity of his body about the held point; h* = smoothed hand position/velocity
  hang: { gx: 0, gy: 0, th: 0, om: 0, hx: 0, hy: 0, hvx: 0, hvy: 0 },
  spring: null as { a: number; av: number } | null,
  menuOpen: false, gravity: false, vy: 0, air: 0, inAir: false, hover: false,
  walk: { dir: 1, moving: false, until: 0, tx: 0, ty: 0 },
  dock: { x: 0, y: 0 },                    // offset from his home spot while he strolls around inside the panel
  tvx: 0, tvy: 0,                          // glide velocity after being flung (off a leg, or let go of while carried)
  dizzy: null as ClDizzy | null, dizzyCool: 0, circ: { has: false, ang: 0, t: 0, sum: 0 },
  lastTs: 0,
  cur: { ox: 0, oy: 0, lx: 0, ly: 0, rot: 0 },
};
const HEART_SVG = `<svg viewBox="0 0 7 6" width="14" height="12" shape-rendering="crispEdges"><path fill="#ff8a7a" d="M1 0h2v1h-2zM4 0h2v1h-2zM0 1h7v2h-7zM1 3h5v1h-5zM2 4h3v1h-3zM3 5h1v1h-1z"/></svg>`;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
function clawdFx(kind: "heart" | "z"): void {
  const fx = clawd.el?.querySelector<HTMLElement>(".cl-fx");
  if (!fx) return;
  const n = document.createElement("span");
  n.className = `cl-float ${kind}`;
  n.style.left = `${kind === "z" ? 62 + Math.random() * 10 : 18 + Math.random() * 64}%`;
  if (kind === "heart") n.innerHTML = HEART_SVG; else n.textContent = "z";
  fx.appendChild(n);
  setTimeout(() => n.remove(), 1700);
}
// screen position of a point given in SVG units, using the transform applied this frame
function clawdScreen(qx: number, qy: number): { x: number; y: number } {
  const c = clawd.cur, dx = (qx - c.lx) * CL_K, dy = (qy - c.ly) * CL_K, cs = Math.cos(c.rot), sn = Math.sin(c.rot);
  return { x: c.ox + dx * cs - dy * sn, y: c.oy + dx * sn + dy * cs };
}
const normAngle = (a: number) => { while (a > Math.PI) a -= 2 * Math.PI; while (a <= -Math.PI) a += 2 * Math.PI; return a; };
function clawdLook(): void {
  const el = clawd.el; if (!el) return;
  const c = clawd.cur;
  const eye = clawdScreen(16, 6);
  const tx = clawd.mx < 0 ? 0 : clamp((clawd.mx - eye.x) / 180, -1, 1);
  const ty = clawd.my < 0 ? 0 : clamp((clawd.my - eye.y) / 140, -1, 1);
  const lx = tx * Math.cos(c.rot) + ty * Math.sin(c.rot), ly = -tx * Math.sin(c.rot) + ty * Math.cos(c.rot); // into his own (rotated) frame
  const ex = Math.round(lx * 4) / 2, ey = Math.round(ly * 3) / 2; // pixel-snapped: +-2 across, +-1.5 up/down
  const key = `${ex},${ey}`;
  if (el.dataset.look !== key) { el.dataset.look = key; el.style.setProperty("--ex", String(ex)); el.style.setProperty("--ey", String(ey)); }
}
const CL_G = 2400;                                   // gravity in px/s^2 (same as when he falls)
const CL_K2 = (CL_W * CL_W + CL_H * CL_H) / 12;      // (radius of gyration)^2 of his body, a plain box
function clawdStartHang(e: PointerEvent, leg: number): void {
  const el = clawd.el!, c = clawd.cur;
  // pointer -> his own coordinates (undo whatever rotation he has right now)
  const dxp = e.clientX - c.ox, dyp = e.clientY - c.oy, cs = Math.cos(c.rot), sn = Math.sin(c.rot);
  const gx = clamp(c.lx + (dxp * cs + dyp * sn) / CL_K, LEG_X[leg], LEG_X[leg] + 2);
  const gy = clamp(c.ly + (-dxp * sn + dyp * cs) / CL_K, 16, 20);
  const h = clawd.hang;
  h.gx = gx; h.gy = gy; h.th = normAngle(c.rot); h.om = 0;
  h.hx = e.clientX; h.hy = e.clientY; h.hvx = 0; h.hvy = 0;
  clawd.px = e.clientX; clawd.py = e.clientY; clawd.free = true; clawd.returning = false; clawd.spring = null; clawd.tvx = 0; clawd.tvy = 0;
  el.querySelectorAll(".cl-leg").forEach((l, i) => l.classList.toggle("held", i === leg));
}
// Real rigid-body physics: his body is a box that can rotate freely about the held leg while that point is carried by the mouse.
// The hand is followed by a stiff critically-damped spring so its acceleration is smooth; that acceleration acts on him as a
// pseudo-force, exactly like it would on a real object. Swing the hand in circles and he is dragged round in circles.
function clawdHangStep(dt: number): void {
  const h = clawd.hang;
  const dx = (CL_COM.x - h.gx) * CL_K, dy = (CL_COM.y - h.gy) * CL_K;   // held point -> centre of mass, in his own frame
  const ip = CL_K2 + dx * dx + dy * dy;                                  // moment of inertia about the held point (per unit mass)
  const n = Math.max(1, Math.ceil(dt / 0.004)), s = dt / n, W = 70;
  for (let i = 0; i < n; i++) {
    const ax = clamp(W * W * (clawd.px - h.hx) - 2 * W * h.hvx, -40000, 40000);
    const ay = clamp(W * W * (clawd.py - h.hy) - 2 * W * h.hvy, -40000, 40000);
    h.hvx += ax * s; h.hvy += ay * s; h.hx += h.hvx * s; h.hy += h.hvy * s;
    const c = Math.cos(h.th), sn = Math.sin(h.th), rx = dx * c - dy * sn, ry = dx * sn + dy * c;   // held point -> centre of mass, on screen
    const torque = rx * (CL_G - ay) + ry * ax;                          // gravity + the pull of the moving hand
    h.om = clamp(h.om + (torque / ip - 1.0 * h.om) * s, -45, 45);       // 1.0 = air drag
    h.th += h.om * s;
  }
  h.th = normAngle(h.th);
}
function clawdRelease(): void {
  const d = clawd.drag; if (!d) return;
  clawd.drag = null; clawd.vy = 0;
  const el = clawd.el!; el.classList.remove("is-dragging", "is-hang");
  el.querySelectorAll(".cl-leg").forEach((l) => l.classList.remove("held"));
  if (d.kind === "leg") {
    const h = clawd.hang, com = clawdScreen(CL_COM.x, CL_COM.y);
    clawd.x = com.x - CL_COM.x * CL_K; clawd.y = com.y - CL_COM.y * CL_K;
    // he flies off with the speed of the swing (hand speed + spin), tumbling, then rights himself
    const c = Math.cos(h.th), sn = Math.sin(h.th), dx = (CL_COM.x - h.gx) * CL_K, dy = (CL_COM.y - h.gy) * CL_K;
    const rx = dx * c - dy * sn, ry = dx * sn + dy * c;
    const fx = clamp(h.hvx - h.om * ry, -1800, 1800), fy = clamp(h.hvy + h.om * rx, -1800, 1800);
    clawd.tk = 1; clawd.tvx = fx; if (clawd.gravity) { clawd.vy = fy; clawd.tvy = 0; } else clawd.tvy = fy;
    clawd.spring = { a: normAngle(h.th), av: clamp(h.om, -14, 14) };
    clawd.happyUntil = Date.now() + 1500;
  } else if (d.moved) {
    // let go while carrying him: he is thrown, 1.5x stronger (speed and bounciness) than the leg swing
    clawd.tk = 1.5;
    clawd.tvx = clamp(clawd.vx * 1.5, -2700, 2700);
    const fy = clamp(clawd.vyd * 1.5, -2700, 2700);
    if (clawd.gravity) { clawd.vy = fy; clawd.tvy = 0; } else clawd.tvy = fy;
    if (Math.abs(clawd.tvx) < 60 && Math.abs(fy) < 60) { clawd.tvx = 0; clawd.tvy = 0; if (clawd.gravity) clawd.vy = 0; }
  } else if (!d.moved) {
    clawd.happyUntil = Date.now() + 1200;
    el.classList.remove("hop"); void el.offsetWidth; el.classList.add("hop");
    setTimeout(() => el.classList.remove("hop"), 600);
  }
}
// ---- dizzy: circle the mouse around him 3+ times -> he sways, topples over, lies still, then slowly gets back up
const DZ = { spin: 2.2, fall: 0.55, lie: 3.2, rise: 2.8 };
const STAR_SVG = `<svg viewBox="0 0 5 5" width="12" height="12" shape-rendering="crispEdges"><path fill="#ffd24a" d="M2 0h1v2h2v1h-2v2h-1v-2h-2v-1h2z"/></svg>`;
function clawdStartDizzy(dir: number): void {
  const el = clawd.el; if (!el || clawd.dizzy) return;
  clawdTouch();
  const box = document.createElement("div"); box.className = "cl-stars";
  box.innerHTML = [0, 1, 2].map(() => `<span>${STAR_SVG}</span>`).join("");
  el.appendChild(box);
  clawd.dizzy = { t0: Date.now(), dir: dir >= 0 ? 1 : -1, ang: 0, box };
  clawd.walk.moving = false; clawd.tvx = 0; clawd.tvy = 0; clawd.happyUntil = 0; clawd.revs = [];
}
function clawdEndDizzy(): void {
  const dz = clawd.dizzy; if (!dz) return;
  dz.box.remove(); clawd.dizzy = null; clawd.dizzyCool = Date.now() + 2500; clawd.circ.has = false; clawd.circ.sum = 0;
  clawd.el?.classList.remove("is-dizzy", "is-lying");
  clawdTouch();
}
// pose of the dizzy sequence at time t (seconds); null when it is over
function clawdDizzyPose(dir: number, t: number): { rot: number; swirl: boolean; lying: boolean; stars: number; slow: number } | null {
  const T1 = DZ.spin, T2 = T1 + DZ.fall, T3 = T2 + DZ.lie, T4 = T3 + DZ.rise, H = Math.PI / 2;
  if (t >= T4) return null;
  let rot: number;
  if (t < T1) { const u = t / T1; rot = dir * (0.05 + 0.30 * u * u) * Math.sin(2 * Math.PI * 1.0227 * t); }          // sways more and more, ends at its peak
  else if (t < T2) { const u = (t - T1) / DZ.fall; rot = dir * (0.35 + (H - 0.35) * u * u * u); }                    // topples over
  else if (t < T3) { const s = t - T2; rot = dir * (H - 0.13 * Math.exp(-4.5 * s) * Math.abs(Math.sin(10 * s))); }   // thud, tiny rebound, lies still
  else {                                                                                                           // slowly rises, wobbling
    const u = (t - T3) / DZ.rise, e = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
    rot = dir * H * (1 - e) + 0.1 * Math.sin(2 * Math.PI * 1.7 * (t - T3)) * Math.pow(Math.sin(Math.PI * u), 2);
  }
  const ru = clamp((t - T3) / DZ.rise, 0, 1);
  return { rot, swirl: ru < 0.55, lying: t >= T2 && ru < 0.6, stars: ru < 0.45 ? 1 : clamp(1 - (ru - 0.45) / 0.2, 0, 1), slow: ru };
}
function clawdCircle(e: PointerEvent): void {
  const ci = clawd.circ, t = performance.now();
  if (clawd.dizzy || clawd.drag || clawd.menuOpen || clawd.spring || !clawd.el || clawd.el.style.display === "none" || e.buttons !== 0 || Date.now() < clawd.dizzyCool || (clawd.gravity && clawd.inAir)) { ci.has = false; ci.sum = 0; return; }
  const c = clawdScreen(CL_COM.x, CL_COM.y), dx = e.clientX - c.x, dy = e.clientY - c.y, dist = Math.hypot(dx, dy);
  if (dist < 26 || dist > 340) { ci.has = false; ci.sum = 0; return; }       // must go AROUND him, not far away
  const ang = Math.atan2(dy, dx);
  if (ci.has && t - ci.t < 450) { const da = normAngle(ang - ci.ang); if (Math.abs(da) > 1.3) ci.sum = 0; else ci.sum += da; } else ci.sum = 0;
  ci.ang = ang; ci.t = t; ci.has = true;
  if (Math.abs(ci.sum) >= 6 * Math.PI) { const dir = ci.sum > 0 ? 1 : -1; ci.sum = 0; ci.has = false; clawdStartDizzy(dir); }   // 3 full turns
}
// ---- strolling without gravity: walk to a random spot, rest a moment, repeat. p = the position being moved, b = where he may go.
function clawdStroll(dt: number, now: number, p: { x: number; y: number }, b: { x0: number; x1: number; y0: number; y1: number }, rest: boolean, rx: number, ry: number): boolean {
  const w = clawd.walk;
  if (rest) { w.moving = false; w.until = 0; return false; }
  if (!w.moving) {
    if (now < w.until) return false;
    const tx = clamp(p.x + (Math.random() * 2 - 1) * rx, b.x0, b.x1), ty = clamp(p.y + (Math.random() * 2 - 1) * ry, b.y0, b.y1);
    if (Math.hypot(tx - p.x, ty - p.y) < 14) { w.until = now + 500; return false; }
    w.tx = tx; w.ty = ty; w.moving = true; w.until = now + 9000;
  }
  const dx = w.tx - p.x, dy = w.ty - p.y, dist = Math.hypot(dx, dy);
  if (dist < 2 || now > w.until) { w.moving = false; w.until = now + 1200 + Math.random() * 2600; return false; }
  const step = Math.min(dist, 64 * dt);
  p.x += (dx / dist) * step; p.y += (dy / dist) * step;
  return true;
}
// Any touch (hover, click, drag, throw) resets the sleep timer; touching him while he sleeps starts a ~1 s wake-up.
function clawdTouch(): void {
  if (clawd.asleep) { clawd.asleep = false; clawd.wakeUntil = Date.now() + 1000; }
  clawd.lastTouch = Date.now();
}
function clawdPointer(e: PointerEvent): void {
  clawd.mx = e.clientX; clawd.my = e.clientY; clawd.lastMove = Date.now();
  const hb = clawd.el?.getBoundingClientRect();
  const inside = !!hb && clawd.el!.style.display !== "none" && e.clientX >= hb.left && e.clientX <= hb.right && e.clientY >= hb.top && e.clientY <= hb.bottom;
  clawd.hover = inside;
  if (inside) clawdTouch();
  else if (clawd.drag) clawdTouch();
  const d = clawd.drag;
  if (d) {
    clawd.px = e.clientX; clawd.py = e.clientY;
    if (d.kind === "body") {
      if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > 4) { d.moved = true; clawd.free = true; clawd.returning = false; clawd.el!.classList.add("is-dragging"); }
      if (d.moved) {
        clawd.x = clamp(e.clientX - d.ox, 0, innerWidth - CL_W); clawd.y = clamp(e.clientY - d.oy, 28, innerHeight - CL_H);
        const t = performance.now(), dt = Math.max((t - clawd.lastDragT) / 1000, 0.001);
        clawd.vx = clawd.vx * 0.5 + ((e.clientX - clawd.lastDragX) / dt) * 0.5; clawd.lastDragX = e.clientX;
        clawd.vyd = clawd.vyd * 0.5 + ((e.clientY - clawd.lastDragY) / dt) * 0.5; clawd.lastDragY = e.clientY; clawd.lastDragT = t;
      }
    }
    clawdLook();
    return;
  }
  const svg = clawd.el?.querySelector("svg");
  if (!svg) return;
  clawdLook(); // eyes react instantly, not only on the next frame
  clawdCircle(e);
  if (clawd.dizzy) return;
  const now = performance.now();
  const r = svg.getBoundingClientRect();
  const inZone = e.clientX >= r.left + r.width * 0.1 && e.clientX <= r.right - r.width * 0.1 && e.clientY >= r.top - r.height * 0.12 && e.clientY <= r.top + r.height * 0.36;
  if (!inZone) { clawd.lastDir = 0; clawd.run = 0; clawd.lastT = 0; return; }
  const dt = clawd.lastT ? now - clawd.lastT : 0; const dx = e.clientX - clawd.lastX;
  clawd.lastX = e.clientX; clawd.lastT = now;
  if (!dt || Math.abs(dx) < 1) return;
  if (Math.abs(dx) / Math.max(dt, 1) > 0.9) { clawd.revs = []; clawd.lastDir = 0; clawd.run = 0; return; } // too fast: not stroking
  const dir = Math.sign(dx);
  if (!clawd.lastDir) { clawd.lastDir = dir; clawd.run = Math.abs(dx); return; }
  if (dir === clawd.lastDir) clawd.run += Math.abs(dx);
  else if (clawd.run >= 16) { clawd.revs.push(now); clawd.lastDir = dir; clawd.run = Math.abs(dx); }
  clawd.revs = clawd.revs.filter((t) => now - t < 3000);
  if (clawd.revs.length >= 2) clawd.happyUntil = Date.now() + 2200;
}
function clawdTick(ts: number): void {
  const el = clawd.el;
  if (!el) return;
  const dt = clamp((ts - (clawd.lastTs || ts)) / 1000, 0.001, 0.05); clawd.lastTs = ts;
  const now = Date.now();
  // ---- where is he? docked in the settings panel until the user moves him
  const home = document.querySelector<HTMLElement>("#clawd-home")?.getBoundingClientRect();
  if (clawd.gravity && !clawd.drag && !clawd.free && clawd.placed) { clawd.free = true; clawd.returning = false; } // gravity pulls him out of his home spot
  const docked = !clawd.free && !clawd.drag;
  const asleepNow = !clawd.drag && !clawd.spring && !clawd.dizzy && !clawd.menuOpen && now - clawd.lastTouch > 60000; // 1 min untouched -> falls asleep
  // he stays put while asleep, waking up, being petted, hovered, carried, spinning or dizzy
  const restNow = asleepNow || now < clawd.wakeUntil || clawd.menuOpen || now < clawd.happyUntil || (clawd.hover && now - clawd.lastMove < 3000) || !!clawd.dizzy || !!clawd.spring || !!clawd.drag;
  let walking = false;
  if (docked) {
    if (home && home.width > 0) {
      const bx = home.left + (home.width - CL_W) / 2, by = home.bottom - CL_H - 6;
      const hr = Math.max(0, (home.width - CL_W) / 2), vr = Math.max(0, Math.min(34, home.height - CL_H - 6));   // how far he may stroll inside his home
      const dk = clawd.dock; dk.x = clamp(dk.x, -hr, hr); dk.y = clamp(dk.y, -vr, 0);
      if (!clawd.gravity && !clawd.returning && clawd.placed) walking = clawdStroll(dt, now, dk, { x0: -hr, x1: hr, y0: -vr, y1: 0 }, restNow, 200, 30);
      const tx = bx + dk.x, ty = by + dk.y;
      if (!clawd.placed) { clawd.x = tx; clawd.y = ty; clawd.placed = true; }
      else if (clawd.returning) { clawd.x += (tx - clawd.x) * 0.25; clawd.y += (ty - clawd.y) * 0.25; if (Math.hypot(tx - clawd.x, ty - clawd.y) < 1) clawd.returning = false; }
      else { clawd.x = tx; clawd.y = ty; }
      el.style.display = "";
    } else el.style.display = "none";
  } else {
    el.style.display = "";
    if (!clawd.drag || clawd.drag.kind !== "leg") { clawd.x = clamp(clawd.x, 0, Math.max(0, innerWidth - CL_W)); clawd.y = clamp(clawd.y, 28, Math.max(28, innerHeight - CL_H)); }
  }
  // ---- gravity: fall to the bottom line, land, then wander left/right along it
  const ground = Math.max(28, innerHeight - CL_H);
  let airborne = false;
  if (clawd.gravity && !clawd.drag && clawd.free) {
    if (clawd.y < ground - 0.5 || clawd.vy < 0) {
      airborne = true; clawd.vy += 2400 * dt; clawd.y += clawd.vy * dt; clawd.air += dt;
      if (clawd.y >= ground) {
        clawd.y = ground; airborne = false;
        if (clawd.vy > 350) { el.classList.remove("land"); void el.offsetWidth; el.classList.add("land"); setTimeout(() => el.classList.remove("land"), 400); }
        clawd.vy = 0; clawd.air = 0;
      }
    } else if (!clawd.spring && !clawd.dizzy && !clawd.tvx) {
      const w = clawd.walk;
      if (asleepNow || now < clawd.wakeUntil) { w.moving = false; w.until = 0; }
      else {
        if (now > w.until) { w.moving = !w.moving; w.dir = Math.random() < 0.5 ? -1 : 1; w.until = now + 1500 + Math.random() * 2000; } // alternate walk / rest: about 50% each
      }
      if (w.moving) {
        clawd.x += w.dir * 70 * dt; walking = true;
        if (clawd.x <= 0) { clawd.x = 0; w.dir = 1; } else if (clawd.x >= innerWidth - CL_W) { clawd.x = innerWidth - CL_W; w.dir = -1; }
      }
    }
    if (clawd.tvx) {   // sliding sideways after being flung
      clawd.x += clawd.tvx * dt;
      if (clawd.x < 0) { clawd.x = 0; clawd.tvx = Math.abs(clawd.tvx) * 0.4 * clawd.tk; } else if (clawd.x > innerWidth - CL_W) { clawd.x = innerWidth - CL_W; clawd.tvx = -Math.abs(clawd.tvx) * 0.4 * clawd.tk; }
      clawd.tvx *= Math.max(0, 1 - (airborne ? 0.5 : 7) * dt);
      if (Math.abs(clawd.tvx) < 8) clawd.tvx = 0;
    }
  } else {
    clawd.vy = 0; clawd.air = 0;
    if (!clawd.gravity && clawd.free && !clawd.drag) {
      if (clawd.tvx || clawd.tvy) {   // gliding through the air after being flung, slowing down, bouncing softly off the edges
        const k = Math.max(0, 1 - 2.2 * dt);
        clawd.x += clawd.tvx * dt; clawd.y += clawd.tvy * dt; clawd.tvx *= k; clawd.tvy *= k;
        if (clawd.x < 0) { clawd.x = 0; clawd.tvx = Math.abs(clawd.tvx) * 0.5 * clawd.tk; } else if (clawd.x > innerWidth - CL_W) { clawd.x = innerWidth - CL_W; clawd.tvx = -Math.abs(clawd.tvx) * 0.5 * clawd.tk; }
        if (clawd.y < 28) { clawd.y = 28; clawd.tvy = Math.abs(clawd.tvy) * 0.5 * clawd.tk; } else if (clawd.y > innerHeight - CL_H) { clawd.y = innerHeight - CL_H; clawd.tvy = -Math.abs(clawd.tvy) * 0.5 * clawd.tk; }
        if (Math.hypot(clawd.tvx, clawd.tvy) < 18) { clawd.tvx = 0; clawd.tvy = 0; }
      } else if (!clawd.spring) {
        walking = clawdStroll(dt, now, clawd, { x0: 0, x1: Math.max(0, innerWidth - CL_W), y0: 28, y1: Math.max(28, innerHeight - CL_H) }, restNow, 320, 160);
      }
    }
  }
  clawd.inAir = airborne;
  el.classList.toggle("is-fall", airborne); el.classList.toggle("is-walk", walking);
  // ---- dizzy sequence
  let dzPose: ReturnType<typeof clawdDizzyPose> = null;
  const dz = clawd.dizzy;
  if (dz) {
    dzPose = clawdDizzyPose(dz.dir, (now - dz.t0) / 1000);
    if (!dzPose) clawdEndDizzy();
    else {
      dz.ang += dt * 5.5 * (1 - 0.6 * dzPose.slow);
      const kids = dz.box.children;
      for (let i = 0; i < kids.length; i++) {
        const a = dz.ang + i * 2.0944, k = kids[i] as HTMLElement;
        k.style.transform = `translate(${(CL_W / 2 + Math.cos(a) * 38 - 6).toFixed(1)}px,${(8 + Math.sin(a) * 5).toFixed(1)}px) scale(${(0.85 + 0.25 * Math.sin(a)).toFixed(2)})`;
        k.style.opacity = String(dzPose.stars);
      }
    }
  }
  // ---- pose: (O) screen point that stays fixed, (l) the matching point on his body, rot = rotation around it
  let ox = clawd.x + 16 * CL_K, oy = clawd.y, lx = 16, ly = 0, rot = 0;
  const d = clawd.drag;
  if (d && d.kind === "leg") {
    const h = clawd.hang;
    clawdHangStep(dt);
    ox = clawd.px; oy = clawd.py; lx = h.gx; ly = h.gy; rot = h.th;
    el.classList.add("is-hang");
  } else if (clawd.spring) {
    const sp = clawd.spring;
    sp.av += (-70 * sp.a - 7 * sp.av) * dt; sp.a += sp.av * dt;
    ox = clawd.x + CL_COM.x * CL_K; oy = clawd.y + CL_COM.y * CL_K; lx = CL_COM.x; ly = CL_COM.y; rot = sp.a;
    if (Math.abs(sp.a) < 0.01 && Math.abs(sp.av) < 0.05) clawd.spring = null;
  } else if (dzPose) {
    // he tips over about whichever bottom corner he leans on, so his feet never sink into the floor
    const px = dzPose.rot >= 0 ? 32 : 0;
    ox = clawd.x + px * CL_K; oy = clawd.y + 20 * CL_K; lx = px; ly = 20; rot = dzPose.rot;
    clawd.lean = 0;
  } else {
    clawd.vx *= 0.88; clawd.vyd *= 0.88;
    const target = d && d.moved ? clamp(clawd.vx * 0.00025, -0.25, 0.25) : 0;
    clawd.lean += (target - clawd.lean) * 0.2; rot = clawd.lean + (airborne ? 0.28 * Math.sin(clawd.air * 13) : 0);
  }
  clawd.cur = { ox, oy, lx, ly, rot };
  el.style.transformOrigin = `${lx * CL_K}px ${ly * CL_K}px`;
  el.style.transform = `translate(${(ox - lx * CL_K).toFixed(1)}px,${(oy - ly * CL_K).toFixed(1)}px) rotate(${rot.toFixed(4)}rad)`;
  clawdLook();
  // ---- mood
  const busy = !!d || !!clawd.spring || !!clawd.dizzy;
  const happy = !busy && now < clawd.happyUntil;
  const sleepy = !busy && !happy && asleepNow;
  clawd.asleep = sleepy;
  el.classList.toggle("is-waking", now < clawd.wakeUntil);
  el.classList.toggle("is-happy", happy);
  el.classList.toggle("is-sleepy", sleepy);
  el.classList.toggle("is-dizzy", !!dzPose && dzPose.swirl);
  el.classList.toggle("is-lying", !!dzPose && dzPose.lying);
  if (happy && now - clawd.lastFx > 420) { clawd.lastFx = now; clawdFx("heart"); }
  if (sleepy && now - clawd.lastFx > 1500) { clawd.lastFx = now; clawdFx("z"); }
  requestAnimationFrame(clawdTick);
}
function startClawd(): void {
  if (clawd.el) return;
  const layer = document.createElement("div");
  layer.id = "clawd-layer";
  const el = document.createElement("div");
  el.className = "clawd"; el.id = "clawd"; el.title = "Clawd - drag me, hang me by a leg, pet my forehead (but don't make me dizzy!)";
  el.innerHTML = CL_SVG; el.style.display = "none";
  layer.appendChild(el); document.body.appendChild(layer);
  clawd.el = el;
  el.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    if (clawd.dizzy) { e.preventDefault(); return; }   // too dizzy to be touched
    clawdTouch();
    e.preventDefault();
    try { el.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    const legAttr = (e.target as Element).closest?.("[data-leg]")?.getAttribute("data-leg");
    clawd.lastDragX = e.clientX; clawd.lastDragY = e.clientY; clawd.lastDragT = performance.now(); clawd.vx = 0; clawd.vyd = 0; clawd.px = e.clientX; clawd.py = e.clientY;
    if (legAttr !== null && legAttr !== undefined) {
      clawd.drag = { kind: "leg", ox: 0, oy: 0, sx: e.clientX, sy: e.clientY, moved: true, leg: Number(legAttr) };
      clawdStartHang(e, Number(legAttr));
      el.classList.add("is-dragging");
    } else {
      clawd.drag = { kind: "body", ox: e.clientX - clawd.x, oy: e.clientY - clawd.y, sx: e.clientX, sy: e.clientY, moved: false };
    }
  });
  const up = () => clawdRelease();
  el.addEventListener("pointerup", up);
  el.addEventListener("pointercancel", up);
  el.addEventListener("lostpointercapture", up);
  el.addEventListener("dblclick", () => { if (clawd.dizzy) return; clawd.dock.x = 0; clawd.dock.y = 0; clawd.tvx = 0; clawd.tvy = 0; clawd.gravity = false; clawd.vy = 0; clawd.free = false; clawd.returning = true; clawd.spring = null; });
  // right-click menu with a Gravity tick box
  const menu = document.createElement("div");
  menu.id = "clawd-menu"; menu.style.display = "none";
  menu.innerHTML = `<label class="tick-row"><input type="checkbox" id="clawd-gravity"><span class="tick-box"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg></span><span class="tick-text"><b>Gravity</b></span></label>`;
  layer.appendChild(menu);
  const box = menu.querySelector<HTMLInputElement>("#clawd-gravity")!;
  const hide = () => { menu.style.display = "none"; clawd.menuOpen = false; };
  box.addEventListener("change", () => { clawd.gravity = box.checked; clawd.vy = 0; clawd.tvx = 0; clawd.tvy = 0; clawd.walk.moving = false; clawd.walk.until = 0; hide(); });
  el.addEventListener("contextmenu", (e) => {
    e.preventDefault(); if (clawd.dizzy) return;
    clawdTouch(); box.checked = clawd.gravity; menu.style.display = "block"; clawd.menuOpen = true;
    menu.style.left = `${Math.min(e.clientX, innerWidth - 150)}px`; menu.style.top = `${Math.min(e.clientY, innerHeight - 50)}px`;
  });
  document.addEventListener("pointerdown", (e) => { if (!menu.contains(e.target as Node)) hide(); }, true);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") hide(); });
  document.addEventListener("pointermove", clawdPointer, true);
  requestAnimationFrame(clawdTick);
}
startClawd();

const chipsHtml = () => attachments.map((a, i) => `<span class="attach-chip">${esc(a.name)} <button data-rm-attach="${i}" title="Remove">×</button></span>`).join("");
function refreshChips(): void {
  const el = document.querySelector<HTMLElement>("#attach-chips"); if (!el) return;
  el.innerHTML = chipsHtml();
  el.querySelectorAll<HTMLButtonElement>("[data-rm-attach]").forEach((b) => b.addEventListener("click", () => { attachments.splice(Number(b.dataset.rmAttach), 1); refreshChips(); }));
}
function pickImages(): void {
  const input = Object.assign(document.createElement("input"), { type: "file", accept: "image/*", multiple: true });
  input.onchange = () => {
    for (const f of Array.from(input.files ?? [])) {
      if (attachments.length >= 4) break;
      if (f.size > 8_000_000) { showError(`${f.name} is larger than 8 MB.`); continue; }
      const r = new FileReader();
      r.onload = () => { attachments.push({ name: f.name, url: String(r.result) }); refreshChips(); };
      r.readAsDataURL(f);
    }
  };
  input.click();
}
const categories: ModelCategory[] = ["All", "Featured", "Gemini", "Custom", "Live", "Images", "Video", "Audio", "Music", "Agents", "Gemma"];
const esc = (value: string) => value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" } as Record<string, string>)[c]);
const number = (value: number | null) => value ? new Intl.NumberFormat("en-US").format(value) : "—";
const currentModel = () => state.models.find((m) => m.id === state.selectedModelId) ?? state.models[0];

function svg(name: string, size = 18): string {
  const paths: Record<string, string> = {
    menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
    pencil: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    playground: '<path d="M4 5h16v14H4z"/><path d="m8 15 3-3 2 2 3-4"/><path d="M8 8h.01"/>',
    history: '<path d="M3 12a9 9 0 1 0 2.6-6.4L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
    dashboard: '<path d="M3 13a9 9 0 1 1 18 0"/><path d="M12 13 17 8M5 18h14"/>',
    book: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v17H6.5A2.5 2.5 0 0 1 4 17.5z"/><path d="M4 17.5A2.5 2.5 0 0 1 6.5 15H20"/>',
    search: '<circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 4.5 4.5"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="m19.4 15 .1.1 1.2.9-1.2 2.1-1.4-.6a8 8 0 0 1-1.5.9l-.2 1.5h-2.4l-.3-1.5a8 8 0 0 1-1.6-.6l-1.3.8-1.7-1.7.8-1.3a8 8 0 0 1-.6-1.6L5.8 14v-2.4l1.5-.3a8 8 0 0 1 .6-1.6l-.8-1.3 1.7-1.7 1.3.8a8 8 0 0 1 1.6-.6L12 5.4h2.4l.3 1.5a8 8 0 0 1 1.6.6l1.3-.8 1.7 1.7-.8 1.3a8 8 0 0 1 .6 1.6l1.5.3V14z"/>',
    key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 8-8 2 2-2 2 2 2-2 2-2-2-3 3"/>',
    bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/>',
    share: '<circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="m8.3 10.8 7.4-4.6M8.3 13.2l7.4 4.6"/>',
    tune: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
    dots: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
    close: '<path d="m6 6 12 12M18 6 6 18"/>',
    chevron: '<path d="m7 10 5 5 5-5"/>',
    up: '<path d="m7 14 5-5 5 5"/>',
    copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h3"/>',
    star: '<path d="m12 3 2.7 5.5 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
    mic: '<rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3M9 21h6"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
    sparkle: '<path d="m12 2 1.8 6.2L20 10l-6.2 1.8L12 18l-1.8-6.2L4 10l6.2-1.8zM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
    attachment: '<path d="m8 12.5 6.8-6.8a3.5 3.5 0 0 1 5 5L10 20.5a5 5 0 0 1-7-7L13.2 3.3"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M3 10h18"/>',
    plug: '<path d="M9 2v6M15 2v6"/><path d="M6 8h12v4a6 6 0 0 1-12 0z"/><path d="M12 18v4"/>',
    server: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>',
    cpu: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>',
    trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    checkcircle: '<circle cx="12" cy="12" r="9"/><path d="m8 12.5 3 3 5-6"/>',
    eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    eyeoff: '<path d="M3 3l18 18M10.6 6.2A9.8 9.8 0 0 1 12 6c6.5 0 10 6 10 6a17 17 0 0 1-3.2 3.9M6.5 7.6C3.9 9.4 2 12 2 12s3.5 6 10 6c1.6 0 3-.4 4.3-1M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  };
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] ?? paths.info}</svg>`;
}

function renderKeyScreen(): void {
  app.innerHTML = `
    <div class="key-screen">
      <div class="key-card">
        <div class="brand-mark"><span class="gemini-mark">✦</span>${brandHtml()}</div>
        <div class="key-illustration"><div class="orbit orbit-one"></div><div class="orbit orbit-two"></div><div class="gemini-large">✦</div></div>
        <h1>Connect your Gemini API key</h1>
        <p class="key-lede">Use your own Claude AI Studio key to generate responses with eligible Gemini models.</p>
        <form id="key-form" class="key-form">
          <label for="api-key">Gemini API key</label>
          <div class="key-input-wrap"><input id="api-key" type="password" autocomplete="off" spellcheck="false" placeholder="Paste your API key" required minlength="10"><button type="button" class="icon-button" id="toggle-key" aria-label="Show API key">◉</button></div>
          <div class="key-error" id="key-error">${esc(state.keyError)}</div>
          <button class="primary-button key-submit" type="submit" ${state.keyBusy ? "disabled" : ""}>${state.keyBusy ? '<span class="spinner"></span> Checking key…' : "Continue"}</button>
        </form>
        <div class="privacy-note">${svg("key", 15)} <span>Your key is stored in Windows Credential Manager. It is not saved in browser storage or sent to this app's developer.</span></div>
        <a class="external-link" href="https://aistudio.google.com/app/apikey" target="_blank" rel="noreferrer">Get a Gemini API key ↗</a>
      </div>
    </div>`;
  document.querySelector<HTMLFormElement>("#key-form")?.addEventListener("submit", onKeySubmit);
  document.querySelector<HTMLButtonElement>("#toggle-key")?.addEventListener("click", () => {
    const input = document.querySelector<HTMLInputElement>("#api-key");
    if (input) input.type = input.type === "password" ? "text" : "password";
  });
}

function renderShell(): void {
  const oldPrompt = document.querySelector<HTMLTextAreaElement>("#prompt-input");
  const keepPrompt = oldPrompt ? { focused: document.activeElement === oldPrompt, start: oldPrompt.selectionStart, end: oldPrompt.selectionEnd } : null;
  if (oldPrompt) draft = oldPrompt.value;
  const keepField = captureProviderFocus();
  const keepPw = document.querySelector<HTMLElement>(".pw-body")?.scrollTop ?? 0;
  const keepTop = document.querySelector<HTMLElement>("#conversation-view")?.scrollTop ?? 0;
  const keepViewerTop = document.querySelector<HTMLElement>("#fv-body")?.scrollTop ?? 0;
  const model = currentModel();
  const modelName = model?.name ?? "Gemini";
  const thinkingOptions = model?.thinkingLevels ?? [];
  app.innerHTML = `
  <div class="window-frame">
    <header class="titlebar" data-tauri-drag-region>
      <div class="titlebar-brand" data-tauri-drag-region><span class="mini-gem">✦</span><span data-tauri-drag-region>${brandHtml()}</span></div>
      <div class="window-actions">
        <button class="window-action" id="win-min" aria-label="Minimize">−</button>
        <button class="window-action" id="win-max" aria-label="Maximize">□</button>
        <button class="window-action close-window" id="win-close" aria-label="Close">×</button>
      </div>
    </header>
    <div class="app-layout">
      <aside class="sidebar">
        <div class="sidebar-head"><span class="sidebar-brand">${brandHtml()}</span><button class="plain-icon" aria-label="Collapse sidebar">${svg("menu", 18)}</button></div>
        <nav class="nav-groups">
          <div class="nav-label">EXPLORE</div>
          <button class="nav-item ${state.providerOpen ? "" : "active"}" id="nav-playground">${svg("playground", 17)}<span>Playground</span></button>
          <button class="nav-item" id="nav-history">${svg("history", 17)}<span>History</span></button>
          <div class="nav-label">CONNECT</div>
          <button class="nav-item ${state.providerOpen ? "active" : ""}" id="nav-providers" title="Custom OpenAI providers">${svg("plug", 17)}<span>Custom OpenAI providers</span></button>
        </nav>
        <div class="sidebar-bottom">
          <div class="promo-card"><div class="promo-title">Project-aware coding</div><div>${state.fullAccess ? "Full access is on: Gemini can edit any file and run any command on this PC." : "Open a folder to let Gemini inspect and edit its files."}</div></div>
          <div class="sidebar-tools">
            ${bellHtml()}
            <button class="small-tool" id="settings-key" title="API key settings">${svg("settings", 17)}</button>
            <button class="small-tool" title="Search">${svg("search", 17)}</button>
            <button class="small-tool" id="settings-key-2" title="Manage API key">${svg("key", 17)}</button>
          </div>
          <button class="profile-row" id="profile-key"><span class="avatar">A</span><span class="profile-email">Gemini API connected</span><span class="profile-more">···</span></button>
        </div>
      </aside>

      <main class="workspace">
        <div class="workspace-toolbar"><div class="workspace-title">Playground <span class="project-location" id="project-location">${state.projectPath ? `· ${esc(state.projectPath)}` : state.fullAccess ? "· Full access · home folder" : "· No project open"}</span></div><div class="toolbar-actions"><button class="plain-icon" title="Share">${svg("share", 18)}</button><button class="plain-icon" title="Run options">${svg("tune", 18)}</button><button class="plain-icon" id="new-session" title="New session">${svg("plus", 19)}</button><button class="plain-icon" title="More">${svg("dots", 19)}</button></div></div>
        <section class="workspace-content" id="workspace-content">
          <div class="welcome ${state.messages.length ? "welcome-hidden" : ""}" id="welcome-view">
            <div class="welcome-copy">
              <h1>Start building with<br><span id="welcome-model">${esc(modelName)}</span></h1>
              <p class="welcome-description">Fast, frontier-class multimodal intelligence built for responsive apps and high-throughput workflows.</p>
              <div class="example-prompts"><button class="example-prompt">Turn a hand-drawn sketch into a live UI</button><button class="example-prompt">Extract structured JSON from messy receipts</button><button class="example-prompt">Compare live flight &amp; weather disruptions</button></div>
            </div>
            <div class="welcome-art">
              <div class="preview-glow"><div class="finance-card"><div class="finance-number">$181<span>.69</span></div><div class="finance-caption">NASDAQ <span>+5.1%</span></div><svg viewBox="0 0 310 70" class="finance-chart"><path d="M4 50 C20 37 26 44 35 29 S55 44 67 38 81 51 94 42 110 54 123 35 136 45 149 29 164 38 177 20 195 42 210 34 225 47 240 29 255 36 275 8 295 17" fill="none" stroke="#62d78b" stroke-width="2.5"/><path d="M4 50 C20 37 26 44 35 29 S55 44 67 38 81 51 94 42 110 54 123 35 136 45 149 29 164 38 177 20 195 42 210 34 225 47 240 29 255 36 275 8 295 17 L295 68 4 68Z" fill="url(#chartFill)" opacity=".22"/></svg><div class="market-pill">$510.13 <span>↗</span></div><div class="finance-label">Financial Research Agent</div></div></div>
              <div class="preview-small-row"><div class="preview-small city-preview"><span>The Urban Life</span><b>Interactive<br>Annual Report</b></div><div class="preview-small map-preview"><span>World explorer</span><b>Dinosaur Fossil<br>Explorer</b></div></div>
            </div>
          </div>
          <div class="conversation ${state.messages.length ? "visible" : ""}" id="conversation-view">${renderMessages()}</div>
          ${viewerPart() ? `<div class="file-viewer" id="file-viewer">${renderViewer()}</div>` : ""}
        </section>
        <section class="composer-wrap">
          <div class="composer" id="composer">
            <div class="slash-menu" id="slash-menu" hidden></div>
            <div id="attach-chips" class="attach-chips">${chipsHtml()}</div>
            <textarea id="prompt-input" rows="1" placeholder="Start typing a prompt to see what our models can do" ${state.busy ? "disabled" : ""}></textarea>
            <div class="composer-toolbar">
              <div class="composer-left-tools"><button class="round-tool" id="attach-btn" title="Attach images">${svg("plus", 18)}</button><button class="tools-chip" id="choose-project" title="Choose project folder">${svg("folder", 16)} ${state.projectPath ? "Change folder" : "Open folder"}</button></div>
              <div class="composer-right-tools"><button class="run-button" id="run-button" ${state.busy ? "disabled" : ""}>${state.busy ? "Generating…" : "Run  Ctrl ↵"}</button>${state.busy ? `<button class="stop-button" id="stop-button" title="Stop generation">${svg("stop", 15)}</button>` : ""}</div>
            </div>
          </div>
          <div class="composer-footnote">Gemini can make mistakes, so double-check it. <button id="free-tier-info">Free-tier usage limits apply.</button></div>
        </section>
        ${state.providerOpen ? renderProviderWindow() : ""}
      </main>

      <aside class="settings-panel">
        <div class="settings-top"><span>Run settings</span><div><button class="plain-icon code-button" title="Get code">‹ › <span>Get code</span></button><button class="plain-icon" title="More">${svg("dots", 17)}</button><button class="plain-icon" title="Close panel">${svg("close", 17)}</button></div></div>
        <div class="settings-scroll">
          <button class="model-summary-card" id="open-model-picker"><div class="model-summary-name">${esc(modelName)}</div><div class="model-summary-id">${esc(model?.id ?? "Select a model")}</div><p>${esc(model?.description ?? "Choose a free-tier Gemini model to begin.")}</p><div class="summary-badge"><span class="green-dot"></span> ${model?.provider ? `Custom provider · ${esc(model.provider)}` : model?.freeTier === false ? "Paid model (billing required)" : "Free-tier eligible"}</div><div class="model-card-change">Change model ${svg("chevron", 14)}</div></button>
          <div class="thinking-setting"><div class="section-title">Thinking level</div>${thinkingOptions.length ? `<select id="thinking-select">${thinkingOptions.map((level) => `<option value="${level}" ${level === state.thinking ? "selected" : ""}>${THINKING_LABELS[level] ?? level}</option>`).join("")}</select>` : `<div class="unsupported-thinking">Not exposed for this model</div>`}</div>
          <div class="agent-setting">
            <label class="tick-row"><input type="checkbox" id="opt-coder" ${state.projectMode ? "checked" : ""}><span class="tick-box"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg></span><span class="tick-text"><b>Coder</b><small>Gemini can read, search and edit project files.</small></span></label>
            <label class="tick-row tick-danger"><input type="checkbox" id="opt-full" ${state.fullAccess ? "checked" : ""}><span class="tick-box"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg></span><span class="tick-text"><b>FULL ACCESS</b><small>Any file, any command, no prompts.</small></span></label>
            <label class="tick-row tick-web"><input type="checkbox" id="opt-web" ${state.webSearch ? "checked" : ""}><span class="tick-box"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg></span><span class="tick-text"><b>Web Search</b><small>Gemini can search the web and read pages.</small></span></label>
          </div>
          <div class="clawd-home" id="clawd-home"></div>
        </div>
      </aside>
    </div>
    ${state.pickerOpen ? renderPicker() : ""}
    ${state.settingsOpen ? renderKeySettings() : ""}
    ${state.historyOpen ? renderHistory() : ""}
    ${state.appError ? `<div class="toast-error" id="toast-error">${esc(state.appError)}<button id="dismiss-error">×</button></div>` : ""}
  </div>`;
  attachShellEvents();
  const newPrompt = document.querySelector<HTMLTextAreaElement>("#prompt-input");
  if (newPrompt) {
    newPrompt.value = draft; growPrompt(newPrompt);
    if (keepPrompt?.focused && !newPrompt.disabled) { newPrompt.focus({ preventScroll: true }); try { newPrompt.setSelectionRange(keepPrompt.start, keepPrompt.end); } catch { /* ignore */ } }
    updateSlashMenu();
  }
  const view = document.querySelector<HTMLElement>("#conversation-view");
  // Re-rendering the shell must not yank the chat back to the bottom if the person scrolled up.
  if (view && state.messages.length) { if (stickToBottom) scrollConversation(); else view.scrollTop = keepTop; }
  const fv = document.querySelector<HTMLElement>("#fv-body"); if (fv) fv.scrollTop = keepViewerTop;
  const pw = document.querySelector<HTMLElement>(".pw-body"); if (pw) pw.scrollTop = keepPw;
  restoreProviderFocus(keepField);
}

const TOOL_OUTPUT_PREVIEW = 6000;
type ToolPart = Extract<MessagePart, { type: "tool" }>;
type ThoughtPart = Extract<MessagePart, { type: "thought" }>;

// ---- small, safe markdown renderer (input is escaped first) ----
function inlineMd(s: string): string {
  const codes: string[] = [];
  s = s.replace(/`([^`\n]+)`/g, (_m, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
  s = s.replace(/\*\*([^*\n]+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\s][^*\n]*?)\*(?!\*)/g, "$1<em>$2</em>")
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');
  return s.replace(/\u0000(\d+)\u0000/g, (_m, i) => `<code>${codes[Number(i)]}</code>`);
}
function md(src: string): string {
  const lines = src.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let para: string[] = [];
  let list: "ul" | "ol" | null = null;
  const flushPara = () => { if (para.length) { out.push(`<p>${inlineMd(para.map(esc).join("<br>"))}</p>`); para = []; } };
  const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };
  const isSep = (l: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
  const cells = (r: string) => r.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```([^`]*)$/.test(line)) {
      flushPara(); closeList();
      const code: string[] = []; i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) code.push(lines[i++]);
      out.push(`<pre class="md-code"><code>${esc(code.join("\n"))}</code></pre>`);
      continue;
    }
    if (!line.trim()) { flushPara(); continue; }
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) { flushPara(); closeList(); out.push(`<div class="md-h md-h${h[1].length}">${inlineMd(esc(h[2]))}</div>`); continue; }
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) { flushPara(); closeList(); out.push("<hr>"); continue; }
    if (line.trim().startsWith("|") && i + 1 < lines.length && isSep(lines[i + 1])) {
      flushPara(); closeList();
      const head = cells(line); i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) rows.push(cells(lines[i++]));
      i--;
      out.push(`<div class="md-table"><table><thead><tr>${head.map((c) => `<th>${inlineMd(esc(c))}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inlineMd(esc(c))}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
      continue;
    }
    const bq = line.match(/^\s*>\s?(.*)$/);
    if (bq) { flushPara(); closeList(); out.push(`<blockquote>${inlineMd(esc(bq[1]))}</blockquote>`); continue; }
    const li = line.match(/^\s*([-*•]|\d+[.)])\s+(.*)$/);
    if (li) {
      flushPara();
      const kind = /\d/.test(li[1]) ? "ol" : "ul";
      if (list !== kind) { closeList(); out.push(`<${kind}>`); list = kind; }
      out.push(`<li>${inlineMd(esc(li[2]))}</li>`);
      continue;
    }
    closeList(); para.push(line);
  }
  flushPara(); closeList();
  return out.join("");
}

// ---- tool cards, Claude-Code style: bold verb + target, "└ summary", inline code preview for writes/edits ----
const shortPath = (p: string) => (p.length > 64 ? `…${p.slice(-62)}` : p);
const pathLabel = (p: string) => (/[\\/]/.test(p) ? `(${shortPath(p)})` : shortPath(p));
function hostOf(u: string): string { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } }
// Expanded body for web tools: the websites that were searched / opened, not the raw page text.
function webBody(part: ToolPart): string {
  const out = part.output ?? "";
  const a = toolArgs(part);
  const row = (host: string, title: string, url: string) => `<div class="web-row"><span class="web-host">${esc(host)}</span>${title ? `<span class="web-title">${esc(title)}</span>` : ""}<span class="web-url">${esc(url)}</span></div>`;
  if (part.name === "web_search") {
    const rows: string[] = [];
    const re = /^\s*\d+\.\s+(.*)\n\s+(https?:\/\/\S+)/gm;
    let m: RegExpExecArray | null;
    while ((m = re.exec(out))) rows.push(row(hostOf(m[2]) || m[2], m[1], m[2]));
    return rows.join("");
  }
  const url = (out.match(/^URL:\s*(\S+)/m)?.[1]) || String(a.url || "");
  const title = out.match(/^Title:\s*(.*)$/m)?.[1] ?? "";
  return url ? row(hostOf(url) || url, title === "(none)" ? "" : title, url) : "";
}
function toolArgs(part: ToolPart): Record<string, any> { try { return JSON.parse(part.input || "{}"); } catch { return {}; } }
function toolView(part: ToolPart): { verb: string; target: string } {
  const a = toolArgs(part);
  const base = (p: string) => String(p || "").split(/[\\/]/).pop() || String(p || "");
  switch (part.name) {
    case "read_file": return { verb: "Read", target: shortPath(base(a.path)) };
    case "read_session": return { verb: "Read", target: `session (${a.messages ?? ""} messages)` };
    case "list_files": return { verb: "List", target: shortPath(String(a.path || ".")) };
    case "search_files": return { verb: "Search", target: `"${String(a.query || "").slice(0, 60)}"` };
    case "write_file": return { verb: "Write", target: pathLabel(String(a.path || "")) };
    case "edit_file": return { verb: "Update", target: pathLabel(String(a.path || "")) };
    case "run_command": return { verb: a.background ? "Start" : "Run", target: String(a.command || "").replace(/\s+/g, " ").slice(0, 110) };
    case "web_search": return { verb: "Web Search", target: `"${String(a.query || "").slice(0, 80)}"` };
    case "web_fetch": return { verb: "Web Fetch", target: hostOf(String(a.url || "")) || String(a.url || "").slice(0, 80) };
    case "web_download": return { verb: "Web Download", target: hostOf(String(a.url || "")) || String(a.url || "").slice(0, 80) };
    case "run_npm_script": return { verb: "Run", target: `npm run ${a.script || ""}` };
    default: return { verb: part.name, target: "" };
  }
}
function toolSub(part: ToolPart): string {
  if (part.status === "pending" || part.status === "running") return part.name === "read_session" ? "Reading…" : part.name === "write_file" || part.name === "edit_file" ? "Writing…" : "Working…";
  if (part.status === "cancelled") return "Cancelled";
  if (part.status === "failed") return (part.output || "Failed").replace(/^Error:\s*/, "").split("\n")[0].slice(0, 180);
  return part.summary ?? "";
}
function previewRow(n: string, text: string, kind: "add" | "del" | "more"): string {
  return `<div class="cp-row ${kind}"><span class="cp-n">${esc(n)}</span><span class="cp-t">${esc(text) || " "}</span></div>`;
}
function renderPreview(part: ToolPart, index: number): string {
  if (!part.input) return "";
  const a = toolArgs(part);
  const MAX = 14;
  const clean = (v: unknown) => { const raw = String(v ?? ""); const m = raw.match(/… \(\d+ more characters\)$/); return { text: m ? raw.slice(0, -m[0].length) : raw, cut: !!m }; };
  const rows: string[] = [];
  let hidden = false;
  if (part.name === "write_file") {
    const c = clean(a.content);
    const lines = c.text.split("\n");
    lines.slice(0, MAX).forEach((l, n) => rows.push(previewRow(String(n + 1), l, "add")));
    hidden = c.cut || lines.length > MAX;
    if (hidden && !c.cut) rows.push(previewRow("", `… ${lines.length - MAX} more lines`, "more")); else if (hidden) rows.push(previewRow("", "…", "more"));
  } else if (part.name === "edit_file") {
    const o = clean(a.old_str), n = clean(a.new_str);
    const del = o.text.split("\n"), add = n.text.split("\n");
    const delShown = del.slice(0, Math.ceil(MAX / 2)), addShown = add.slice(0, MAX - delShown.length);
    delShown.forEach((l) => rows.push(previewRow("−", l, "del")));
    addShown.forEach((l) => rows.push(previewRow("+", l, "add")));
    if (o.cut || n.cut || del.length > delShown.length || add.length > addShown.length) rows.push(previewRow("", "…", "more"));
  } else return "";
  return `<div class="code-preview" data-open-file="${index}" role="button" tabindex="0" title="Click to open the full file">${rows.join("")}</div>`;
}
function renderToolItem(part: ToolPart, index: number): string {
  const view = toolView(part);
  const sub = toolSub(part);
  const head = `<div class="tool-head"><b>${esc(view.verb)}</b>${view.target ? `<span class="tool-target" title="${esc(part.title)}">${esc(view.target)}</span>` : ""}</div>${sub ? `<div class="tool-sub ${part.status === "failed" ? "bad" : ""}">└ ${esc(sub)}</div>` : ""}`;
  const isWrite = part.name === "write_file" || part.name === "edit_file";
  const preview = isWrite ? renderPreview(part, index) : "";
  const output = part.output ?? "";
  const shown = output.length > TOOL_OUTPUT_PREVIEW ? `${output.slice(0, TOOL_OUTPUT_PREVIEW)}\n… ${output.length - TOOL_OUTPUT_PREVIEW} more characters` : output;
  const isWeb = part.name === "web_search" || part.name === "web_fetch" || part.name === "web_download";
  const webHtml = isWeb && part.status === "completed" ? webBody(part) : "";
  const hasBody = isWeb ? !!webHtml : !!output && !isWrite && part.status !== "failed" || (!!output && part.status === "failed" && output.length > 180);
  const open = part.open ?? (part.status === "running" && !isWrite);
  const main = hasBody
    ? `<details class="activity-card" data-part="${index}" ${open ? "open" : ""}><summary>${head}</summary>${isWeb ? `<div class="web-list">${webHtml}</div>` : `<pre>${esc(shown)}</pre>`}</details>`
    : `<div class="tool-plain">${head}</div>`;
  return `<div class="tl-item tl-tool ${part.status}">${main}${preview}</div>`;
}
function renderThought(part: ThoughtPart, index: number): string {
  const secs = part.seconds;
  const label = secs < 1 ? `Thought for <1s` : `Thought for ${secs}s`;
  if (!part.summary) return `<div class="tl-item tl-thought"><span>${label}</span></div>`;
  return `<div class="tl-item tl-thought"><details class="thought-card" data-part="${index}"><summary>${label} ${svg("chevron", 12)}</summary><div class="thought-body md">${md(part.summary)}</div></details></div>`;
}

function renderLiveThinking(lt: { startedAt: number; text: string }, isLastMsg: boolean): string {
  if (!isLastMsg || !state.busy) return "";
  const elapsed = Math.round((Date.now() - lt.startedAt) / 1000);
  const timeLabel = elapsed < 1 ? "" : ` · ${elapsed}s`;
  const body = lt.text ? `<div class="thought-body md">${md(lt.text)}</div>` : "";
  return `<div class="tl-item tl-thought tl-thinking-live"><details class="thought-card" id="live-thinking-details"${lt.text ? "" : " inert"}><summary><span class="thinking-dots">Thinking<span class="dot-1">.</span><span class="dot-2">.</span><span class="dot-3">.</span></span><span class="thinking-elapsed">${timeLabel}</span>${lt.text ? ` ${svg("chevron", 12)}` : ""}</summary>${body}</details></div>`;
}

function renderParts(message: ChatMessage): string {
  if (message.role === "user") {
    return message.parts.map((part, i) => (part.type === "text" ? `<div class="message-text" data-part="${i}">${esc(part.text)}</div>` : "")).join("") + (message.error ? `<div class="message-text message-error">${esc(message.error)}</div>` : "");
  }
  const isLastMsg = message === state.messages[state.messages.length - 1];
  const items = message.parts.map((part, i) => {
    if (part.type === "text") return part.text ? `<div class="tl-item tl-text"><div class="message-text md" data-part="${i}">${md(part.text)}</div></div>` : "";
    if (part.type === "thought") return renderThought(part, i);
    return renderToolItem(part, i);
  }).join("");
  const liveBlock = state.liveThinking ? renderLiveThinking(state.liveThinking, isLastMsg) : "";
  const err = message.error ? `<div class="tl-item tl-error"><div class="message-text message-error">${esc(`Generation failed: ${message.error}`)}</div></div>` : "";
  const toolRunning = message.parts.some((x) => x.type === "tool" && x.status === "running");
  const waiting = state.busy && !message.error && isLastMsg && !toolRunning && !state.liveThinking;
  const pond = waiting ? `<div class="tl-item tl-pond"><span class="pond-star">✻</span><span ${state.statusText ? "" : 'class="pond-word"'}>${esc(state.statusText || pond_.text)}</span></div>` : "";
  // Closing ball: the run is over (finished or stopped) and it did real work.
  const running = state.busy && message === state.messages[state.messages.length - 1];
  const didWork = message.parts.some((p) => p.type === "tool");
  const end = !message.compaction && !running && !message.error && (message.parts.length > 0 || message.stopped) ? `<div class="tl-item tl-end ${message.stopped ? "stopped" : ""}"><span>${message.stopped ? "Stopped" : "Done"}</span></div>` : "";
  return items + liveBlock + err + pond + end;
}

function renderMessages(): string {
  return state.messages.map((message, index) => message.role === "user"
    ? `<div class="message-row user"><div class="user-bubble message-parts" data-message-index="${index}">${renderParts(message)}</div></div>`
    : `<div class="message-row assistant"><div class="timeline message-parts" data-message-index="${index}" title="${esc(message.model ?? currentModel()?.name ?? "Gemini")}">${renderParts(message)}</div></div>`).join("");
}

let refreshQueued = false;
// Coalesce bursts of tool/thought events into one render per frame.
function refreshLast(): void {
  if (refreshQueued) return; refreshQueued = true;
  requestAnimationFrame(() => { refreshQueued = false; refreshNow(); });
}
function refreshNow(): void {
  const index = state.messages.length - 1;
  const target = document.querySelector<HTMLElement>(`.message-parts[data-message-index="${index}"]`);
  if (target) target.innerHTML = renderParts(state.messages[index]);
  scrollConversation();
}
let renderQueued = false;
// Re-render the streaming text as markdown at most once per frame.
function scheduleTextRender(): void {
  if (renderQueued) return; renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    const mi = state.messages.length - 1; const last = state.messages[mi]; if (!last) return;
    const pi = last.parts.length - 1; const part = last.parts[pi]; if (part?.type !== "text") return;
    const target = document.querySelector<HTMLElement>(`.message-parts[data-message-index="${mi}"] [data-part="${pi}"]`);
    if (target) { target.innerHTML = md(part.text); scrollConversation(); }
  });
}
let scrollQueued = false;
// One layout read per frame instead of one per streamed chunk.
function scheduleScroll(): void { if (scrollQueued) return; scrollQueued = true; requestAnimationFrame(() => { scrollQueued = false; scrollConversation(); }); }
// Follow the stream only while the reader is at the bottom; scrolling up releases the chat until they return to the bottom.
let stickToBottom = true;
let lastScrollTop = 0;
function scrollConversation(force = false): void {
  if (force) stickToBottom = true;
  const view = document.querySelector<HTMLElement>("#conversation-view");
  if (view && stickToBottom) { view.scrollTop = view.scrollHeight; lastScrollTop = view.scrollTop; }
}
function onConversationScroll(view: HTMLElement): void {
  const top = view.scrollTop;
  const distance = view.scrollHeight - view.clientHeight - top;
  if (top < lastScrollTop && distance > 2) stickToBottom = false; // moved up (a clamp after content shrank leaves us at the bottom, distance ≈ 0)
  else if (distance < 40) stickToBottom = true;
  lastScrollTop = top;
}

// ---- file viewer: full file / edit shown in place of the chat while the agent keeps running underneath ----
function editData(part: ToolPart): EditView | null {
  if (part.edit) return part.edit;
  const a = toolArgs(part);
  if (part.name === "write_file") return { kind: "write", path: String(a.path || ""), content: String(a.content ?? "") };
  if (part.name === "edit_file") return { kind: "edit", path: String(a.path || ""), oldText: String(a.old_str ?? ""), newText: String(a.new_str ?? "") };
  return null;
}
function viewerPart(): ToolPart | null {
  if (!state.viewer) return null;
  const p = state.messages[state.viewer.mi]?.parts[state.viewer.pi];
  return p && p.type === "tool" && editData(p) ? p : null;
}
function renderViewer(): string {
  const part = viewerPart(); const e = part && editData(part);
  if (!part || !e) return "";
  const MAX_ROWS = 6000;
  const rows: string[] = [];
  const push = (lines: string[], start: number, kind: "add" | "del", sign: boolean) => {
    for (let i = 0; i < lines.length; i++) {
      if (rows.length >= MAX_ROWS) { rows.push(previewRow("", "… file continues (view truncated)", "more")); return; }
      rows.push(previewRow(sign ? (kind === "add" ? "+" : "−") : String(start + i), lines[i], kind));
    }
  };
  if (e.kind === "write") push((e.content ?? "").split("\n"), 1, "add", false);
  else {
    const start = e.startLine ?? 1;
    push((e.oldText ?? "").split("\n").map((l) => l), start, "del", false);
    push((e.newText ?? "").split("\n"), start, "add", false);
  }
  const verb = e.kind === "write" ? "Write" : "Update";
  const live = part.status === "pending" || part.status === "running";
  const status = live ? "Writing…" : part.status === "failed" ? "Failed" : part.status === "cancelled" ? "Cancelled" : (part.summary ?? "");
  const running = state.busy ? '<span class="fv-live">agent still running</span>' : "";
  return `<div class="fv-head"><div class="fv-title"><b>${esc(verb)}</b><span class="fv-path" title="${esc(e.path)}">${esc(e.path)}</span><small>${esc(status)}</small>${running}</div><button class="plain-icon" id="close-viewer" title="Close (Esc)" aria-label="Close file view">${svg("close", 18)}</button></div><div class="fv-body" id="fv-body"><div class="fv-code">${rows.join("")}</div></div>`;
}
function syncViewer(): void {
  const host = document.querySelector<HTMLElement>("#workspace-content"); if (!host) return;
  let el = host.querySelector<HTMLElement>("#file-viewer");
  if (!viewerPart()) { el?.remove(); return; }
  const keep = el?.querySelector<HTMLElement>("#fv-body")?.scrollTop ?? 0;
  if (!el) { el = document.createElement("div"); el.id = "file-viewer"; el.className = "file-viewer"; host.appendChild(el); }
  el.innerHTML = renderViewer();
  const body = el.querySelector<HTMLElement>("#fv-body"); if (body) body.scrollTop = keep;
}
function openViewer(mi: number, pi: number): void { state.viewer = { mi, pi }; syncViewer(); }
function closeViewer(): void { state.viewer = null; syncViewer(); }

// ---- the rotating "Pondering" word: switches every 10–15 s, typed 1 letter per 25 ms, then "." / ".." / "..." cycling every 100 ms ----
const POND_WORDS = ["Pondering", "Misting", "Scurrying", "Shimmying", "Thundering"];
const pond_ = { index: 0, word: "Pondering", dots: 0, typing: false, text: "Pondering", typer: 0, timer: 0, dotTimer: 0 };
function pondSet(text: string): void { pond_.text = text; document.querySelectorAll(".pond-word").forEach((el) => { el.textContent = text; }); }
function pondType(word: string): void {
  window.clearInterval(pond_.typer);
  let n = 0; pond_.typing = true; pond_.word = word; pond_.dots = 0; pondSet("");
  pond_.typer = window.setInterval(() => {
    n++;
    if (n <= word.length) pondSet(word.slice(0, n));
    else { pond_.typing = false; window.clearInterval(pond_.typer); pondSet(word); }
  }, 25);
}
function pondDots(): void {
  window.clearInterval(pond_.dotTimer);
  pond_.dotTimer = window.setInterval(() => {
    if (pond_.typing) return;
    pond_.dots = (pond_.dots + 1) % 4;
    pondSet(pond_.word + ".".repeat(pond_.dots));
  }, 100);
}
function pondSchedule(): void {
  pond_.timer = window.setTimeout(() => { pond_.index = (pond_.index + 1) % POND_WORDS.length; pondType(POND_WORDS[pond_.index]); pondSchedule(); }, 10000 + Math.random() * 5000);
}

function renderHistory(): string {
  const rows = state.conversations.map((c) => `<div class="history-row ${c.id === state.conversationId ? "history-current" : ""}"><button class="history-open" data-open-conv="${esc(c.id)}"><b>${esc(c.title)}</b><small>${esc(new Date(c.updatedAt).toLocaleString())} · ${c.count} messages${c.id === state.conversationId ? " · current" : ""}</small></button><button class="plain-icon" data-delete-conv="${esc(c.id)}" title="Delete conversation">${svg("close", 16)}</button></div>`).join("");
  return `<div class="settings-backdrop" id="history-backdrop"><section class="key-settings-modal history-modal"><div class="modal-head"><div><h2>Conversation history</h2><p>Saved on this computer. Pick one to continue it.</p></div><button class="plain-icon" id="close-history">${svg("close", 18)}</button></div><div class="history-list">${rows || '<p class="history-empty">No saved conversations yet.</p>'}</div></section></div>`;
}

function renderPicker(): string {
  const search = state.query.trim().toLowerCase();
  let visible = state.models.filter((m) => {
    const matchesSearch = !search || `${m.name} ${m.id} ${m.description}`.toLowerCase().includes(search);
    const matchesCategory = state.category === "All" || (state.category === "Gemini" && !m.provider) || (state.category === "Custom" && !!m.provider) || (state.category === "Featured" && (m.featured || !!m.provider));
    return matchesSearch && matchesCategory;
  });
  if (state.category === "Live" || state.category === "Images" || state.category === "Video" || state.category === "Audio" || state.category === "Music" || state.category === "Agents" || state.category === "Gemma") visible = [];
  return `<div class="picker-backdrop" id="picker-backdrop"><section class="picker-panel" role="dialog" aria-modal="true" aria-label="Model selection">
    <div class="picker-header"><h2>Model selection</h2><button class="plain-icon" id="close-picker" aria-label="Close">${svg("close", 19)}</button></div>
    <div class="model-search">${svg("search", 17)}<input id="model-search" type="search" placeholder="Search for a model or agent" value="${esc(state.query)}" autocomplete="off"></div>
    <div class="category-tabs">${categories.map((category) => `<button class="category-tab ${state.category === category ? "selected" : ""}" data-category="${category}">${category}</button>`).join("")}</div>
    <div class="picker-meta"><div> <span class="meta-symbol">$</span> Gemini text models <span class="meta-separator">•</span> Availability varies by account</div><a href="https://ai.google.dev/gemini-api/docs/pricing" target="_blank" rel="noreferrer">Pricing details</a></div>
    <div class="picker-list" id="picker-list">
      ${state.modelLoadBusy ? `<div class="picker-empty"><span class="spinner"></span><p>Checking model access…</p></div>` : visible.length ? visible.map(renderModelCard).join("") : `<div class="picker-empty"><div class="empty-spark">✦</div><h3>${state.models.length ? "No models in this category" : "No eligible models found"}</h3><p>${state.category === "Custom" ? "No custom models yet. Use Custom OpenAI providers in the sidebar to add one." : state.models.length ? "This replica currently lists text-generation models only. Try the Gemini or Featured category." : "Check the API key and retry model discovery. The key must have access to at least one allowlisted free-tier model."}</p><button class="outline-button" id="retry-models">Refresh models</button></div>`}
    </div>
    <div class="picker-footer"><span>Some listed models are paid; check Google pricing before use.</span><span>Free-tier quotas and availability are controlled by Google.</span></div>
  </section></div>`;
}

function renderModelCard(model: ModelInfo): string {
  const selected = model.id === state.selectedModelId;
  const favorite = state.favorites.has(model.id);
  const context = model.maxInputTokens ? `${number(model.maxInputTokens)} input · ${number(model.maxOutputTokens)} output tokens` : "Context details unavailable";
  const custom = !!model.provider;
  const customMeta = custom ? `<div class="model-meta-line"><span>${svg("plug", 13)} Provider: <b>${esc(model.provider!)}</b> · OpenAI-compatible</span><span>Billing: <b>handled by your provider</b></span></div><div class="model-meta-line"><span>${model.reasoning ? "Reasoning model" : "Standard model"}${model.image ? " · Image input" : ""}</span></div>` : "";
  return `<article class="model-card ${selected ? "selected-model" : ""}" data-model-card="${esc(model.id)}">
    <div class="model-icon"><span>${custom ? svg("plug", 22) : "✦"}</span></div>
    <div class="model-card-content">
      <div class="model-card-title-row"><div class="model-name-wrap"><span class="model-name">${esc(model.name)}</span>${model.featured ? '<span class="new-pill">Featured</span>' : ""}${selected ? '<span class="current-pill"><i></i> Current</span>' : ""}</div>
        <div class="model-card-actions"><button class="card-icon ${favorite ? "favorite" : ""}" data-favorite="${esc(model.id)}" title="Favorite">${svg("star", 17)}</button><button class="card-icon" data-copy="${esc(model.id)}" title="Copy model ID">${svg("copy", 17)}</button><button class="card-icon choose-model" data-select="${esc(model.id)}" title="Select model">${svg("plus", 17)}</button></div></div>
      <div class="model-id">${esc(model.id)}</div>
      <p class="model-description">${esc(model.description)}</p>
      ${custom ? customMeta : `<div class="model-meta-line"><span>${svg("info", 13)} ${context}</span><span>${model.freeTier ? "Free tier: <b>$0.00 where eligible</b>" : "Free tier: <b>not documented</b> (billed)"}</span></div>
      <div class="model-meta-line paid-pricing"><span>Standard pricing: ${esc(model.inputPrice)} input / ${esc(model.outputPrice)} output per 1M tokens</span><a href="https://ai.google.dev/gemini-api/docs/pricing" target="_blank" rel="noreferrer">Learn more</a></div>
      <div class="model-meta-line"><span>Thinking: ${model.thinkingLevels.length ? model.thinkingLevels.map((x) => THINKING_LABELS[x] ?? x).join(", ") : "Not listed in current thinking controls"}</span></div>`}
    </div>
  </article>`;
}

function renderKeySettings(): string {
  return `<div class="settings-backdrop" id="settings-backdrop"><section class="key-settings-modal"><div class="modal-head"><div><h2>API key settings</h2><p>Replace the Gemini API key saved in Windows Credential Manager.</p></div><button class="plain-icon" id="close-key-settings">${svg("close", 18)}</button></div><form id="replace-key-form"><label for="replace-api-key">New Gemini API key</label><input id="replace-api-key" type="password" placeholder="Paste a replacement key" required minlength="10"><div id="replace-key-error" class="key-error"></div><div class="modal-actions"><button type="button" class="outline-button" id="remove-key">Remove saved key</button><button type="submit" class="primary-button" id="save-new-key">Validate and save</button></div></form><a class="external-link" href="https://aistudio.google.com/app/apikey" target="_blank" rel="noreferrer">Manage API keys ↗</a></section></div>`;
}

function attachShellEvents(): void {
  document.querySelector<HTMLButtonElement>("#open-model-picker")?.addEventListener("click", openPicker);
  document.querySelector<HTMLButtonElement>("#close-picker")?.addEventListener("click", closePicker);
  document.querySelector<HTMLDivElement>("#picker-backdrop")?.addEventListener("click", (e) => { if (e.target === e.currentTarget) closePicker(); });
  document.querySelector<HTMLInputElement>("#model-search")?.addEventListener("input", (e) => {
    state.query = (e.target as HTMLInputElement).value;
    const list = document.querySelector<HTMLDivElement>("#picker-list");
    if (list) list.innerHTML = renderPickerListOnly();
    attachPickerListEvents();
  });
  document.querySelectorAll<HTMLButtonElement>("[data-category]").forEach((button) => button.addEventListener("click", () => {
    state.category = button.dataset.category as ModelCategory;
    renderShell();
  }));
  attachPickerListEvents();
  document.querySelectorAll<HTMLButtonElement>(".example-prompt").forEach((button) => button.addEventListener("click", () => {
    const prompt = document.querySelector<HTMLTextAreaElement>("#prompt-input");
    if (prompt) { prompt.value = button.textContent ?? ""; draft = prompt.value; prompt.focus(); growPrompt(prompt); updateSlashMenu(); }
  }));
  document.querySelector<HTMLButtonElement>("#run-button")?.addEventListener("click", submitPrompt);
  document.querySelector<HTMLButtonElement>("#attach-btn")?.addEventListener("click", pickImages);
  refreshChips();
  document.querySelector<HTMLButtonElement>("#choose-project")?.addEventListener("click", chooseProject);
  document.querySelector<HTMLInputElement>("#opt-coder")?.addEventListener("change", (e) => {
    const on = (e.target as HTMLInputElement).checked;
    if (on && !state.projectPath && !state.fullAccess) { showError("Open a project folder first, or tick FULL ACCESS."); renderShell(); return; }
    state.projectMode = on; renderShell();
  });
  document.querySelector<HTMLInputElement>("#opt-full")?.addEventListener("change", (e) => {
    state.fullAccess = (e.target as HTMLInputElement).checked;
    if (state.fullAccess) state.projectMode = true; else if (!state.projectPath) state.projectMode = false;
    renderShell();
  });
  document.querySelector<HTMLInputElement>("#opt-web")?.addEventListener("change", (e) => {
    state.webSearch = (e.target as HTMLInputElement).checked;
    renderShell();
  });
  document.querySelector<HTMLButtonElement>("#stop-button")?.addEventListener("click", stopGeneration);
  document.querySelector<HTMLButtonElement>("#new-session")?.addEventListener("click", startNewConversation);
  document.querySelector<HTMLButtonElement>("#nav-history")?.addEventListener("click", openHistory);
  document.querySelector<HTMLButtonElement>("#nav-providers")?.addEventListener("click", openProviders);
  document.querySelector<HTMLButtonElement>("#nav-playground")?.addEventListener("click", () => { if (state.providerOpen) closeProviders(); });
  attachProviderEvents();
  document.querySelector<HTMLButtonElement>("#close-history")?.addEventListener("click", closeHistory);
  document.querySelector<HTMLDivElement>("#history-backdrop")?.addEventListener("click", (e) => { if (e.target === e.currentTarget) closeHistory(); });
  document.querySelectorAll<HTMLButtonElement>("[data-open-conv]").forEach((b) => b.addEventListener("click", () => void openConversation(b.dataset.openConv!)));
  document.querySelectorAll<HTMLButtonElement>("[data-delete-conv]").forEach((b) => b.addEventListener("click", () => void deleteConversation(b.dataset.deleteConv!)));
  // <details> "toggle" does not bubble; remember which tool cards the user expanded so re-renders keep them open.
  const convView = document.querySelector<HTMLDivElement>("#conversation-view");
  convView?.addEventListener("scroll", () => onConversationScroll(convView), { passive: true });
  convView?.addEventListener("wheel", (e) => { if (e.deltaY < 0) stickToBottom = false; }, { passive: true });
  convView?.addEventListener("touchmove", () => { if (convView.scrollHeight - convView.clientHeight - convView.scrollTop > 2) stickToBottom = false; }, { passive: true });
  const openFrom = (target: EventTarget | null): void => {
    const el = (target as HTMLElement | null)?.closest?.<HTMLElement>("[data-open-file]");
    const holder = el?.closest<HTMLElement>("[data-message-index]");
    if (el && holder) openViewer(Number(holder.dataset.messageIndex), Number(el.dataset.openFile));
  };
  convView?.addEventListener("click", (e) => openFrom(e.target));
  convView?.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { if ((e.target as HTMLElement).closest?.("[data-open-file]")) { e.preventDefault(); openFrom(e.target); } } });
  document.querySelector<HTMLElement>("#workspace-content")?.addEventListener("click", (e) => { if ((e.target as HTMLElement).closest?.("#close-viewer")) closeViewer(); });
  document.querySelector<HTMLDivElement>("#conversation-view")?.addEventListener("toggle", (e) => {
    const card = (e.target as HTMLElement).closest?.<HTMLDetailsElement>("details.activity-card");
    const holder = card?.closest<HTMLElement>("[data-message-index]");
    if (!card || !holder) return;
    const part = state.messages[Number(holder.dataset.messageIndex)]?.parts[Number(card.dataset.part)];
    if (part?.type === "tool") part.open = card.open;
  }, true);
  const promptEl = document.querySelector<HTMLTextAreaElement>("#prompt-input");
  promptEl?.addEventListener("input", (e) => {
    const el = e.target as HTMLTextAreaElement;
    draft = el.value; slashDismissed = false; slashIndex = 0;
    growPrompt(el); updateSlashMenu();
  });
  promptEl?.addEventListener("focus", () => updateSlashMenu());
  promptEl?.addEventListener("blur", () => { const m = document.querySelector<HTMLElement>("#slash-menu"); if (m) m.hidden = true; });
  promptEl?.addEventListener("keydown", (e) => {
    const el = e.target as HTMLTextAreaElement;
    const items = openSlashItems();
    const plainEnter = e.key === "Enter" && !e.ctrlKey && !e.metaKey && !e.shiftKey;
    const exact = SLASH_COMMANDS.some((c) => el.value.trim() === `/${c.name}`);
    if (items.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); slashIndex = (slashIndex + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length; updateSlashMenu(); return; }
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); slashDismissed = true; updateSlashMenu(); return; }
      if ((plainEnter && !exact) || e.key === "Tab") { e.preventDefault(); pickSlash(items[slashIndex].name); return; }
    }
    // A finished slash command sends on a plain Enter; everything else keeps Enter = newline, Ctrl+Enter = send.
    if (plainEnter && exact) { e.preventDefault(); void submitPrompt(); return; }
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void submitPrompt(); }
  });
  document.querySelector<HTMLSelectElement>("#thinking-select")?.addEventListener("change", (e) => { state.thinking = (e.target as HTMLSelectElement).value; });
  document.querySelector("#bell-btn")?.addEventListener("click", toggleBell);
  ["#settings-key", "#settings-key-2", "#profile-key"].forEach((selector) => document.querySelector(selector)?.addEventListener("click", openKeySettings));
  document.querySelector<HTMLButtonElement>("#free-tier-info")?.addEventListener("click", () => showError("Free-tier eligibility is determined by Google's current pricing, account tier, quota and project billing configuration."));
  document.querySelector<HTMLButtonElement>("#dismiss-error")?.addEventListener("click", () => { state.appError = ""; renderShell(); });
  document.querySelector<HTMLButtonElement>("#close-key-settings")?.addEventListener("click", closeKeySettings);
  document.querySelector<HTMLDivElement>("#settings-backdrop")?.addEventListener("click", (e) => { if (e.target === e.currentTarget) closeKeySettings(); });
  document.querySelector<HTMLFormElement>("#replace-key-form")?.addEventListener("submit", onReplaceKeySubmit);
  document.querySelector<HTMLButtonElement>("#remove-key")?.addEventListener("click", removeKey);
  document.querySelector<HTMLButtonElement>("#win-min")?.addEventListener("click", () => void window.studioDesk.minimize());
  document.querySelector<HTMLButtonElement>("#win-max")?.addEventListener("click", () => void window.studioDesk.toggleMaximize());
  document.querySelector<HTMLButtonElement>("#win-close")?.addEventListener("click", () => void window.studioDesk.close());
}

function renderPickerListOnly(): string {
  const search = state.query.trim().toLowerCase();
  const list = state.models.filter((m) => (!search || `${m.name} ${m.id} ${m.description}`.toLowerCase().includes(search)) && (state.category === "All" || state.category === "Gemini" || (state.category === "Featured" && m.featured)));
  return list.length ? list.map(renderModelCard).join("") : `<div class="picker-empty"><div class="empty-spark">✦</div><h3>No matching models</h3><p>Try another search or select Gemini.</p></div>`;
}

function attachPickerListEvents(): void {
  document.querySelectorAll<HTMLElement>("[data-model-card]").forEach((card) => card.addEventListener("click", (event) => {
    if ((event.target as HTMLElement).closest("button, a")) return;
    const id = card.dataset.modelCard;
    if (id) chooseModel(id);
  }));
  document.querySelectorAll<HTMLButtonElement>("[data-select]").forEach((button) => button.addEventListener("click", () => chooseModel(button.dataset.select!)));
  document.querySelectorAll<HTMLButtonElement>("[data-favorite]").forEach((button) => button.addEventListener("click", () => {
    const id = button.dataset.favorite!;
    if (state.favorites.has(id)) state.favorites.delete(id); else state.favorites.add(id);
    renderShell();
  }));
  document.querySelectorAll<HTMLButtonElement>("[data-copy]").forEach((button) => button.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(button.dataset.copy!); showError("Model ID copied."); }
    catch { showError("Clipboard access was unavailable."); }
  }));
  document.querySelector<HTMLButtonElement>("#retry-models")?.addEventListener("click", loadModels);
}

function applyConversation(c: Conversation): void { state.conversationId = c.id; state.messages = c.messages; }
function resetView(): void { state.viewer = null; stickToBottom = true; }
async function restoreConversation(): Promise<void> { applyConversation(await invoke<Conversation>("get_active_conversation")); }
// Re-read the saved transcript so the UI always shows exactly what will be sent as history; keep expanded cards open.
async function syncConversation(): Promise<void> {
  try {
    const open = new Set(state.messages.flatMap((m) => m.parts.filter((p) => p.type === "tool" && p.open).map((p) => (p as { id: string }).id)));
    const c = await invoke<Conversation>("get_conversation", { id: state.conversationId });
    c.messages.forEach((m) => m.parts.forEach((p) => { if (p.type === "tool" && open.has(p.id)) p.open = true; }));
    applyConversation(c);
  } catch { /* keep the live view */ }
}
async function startNewConversation(): Promise<void> {
  if (state.busy) { showError("Wait for the current response to finish first."); return; }
  try { applyConversation(await invoke<Conversation>("new_conversation")); resetView(); clearDraft(); attachments = []; slashDismissed = false; renderShell(); } catch (error) { showError(String(error)); }
}
async function openHistory(): Promise<void> {
  try { state.conversations = await invoke<ConversationMeta[]>("list_conversations"); state.historyOpen = true; renderShell(); } catch (error) { showError(String(error)); }
}
function closeHistory(): void { state.historyOpen = false; renderShell(); }
async function openConversation(id: string): Promise<void> {
  if (state.busy) { showError("Wait for the current response to finish first."); return; }
  try { applyConversation(await invoke<Conversation>("open_conversation", { id })); resetView(); state.historyOpen = false; renderShell(); } catch (error) { showError(String(error)); }
}
async function deleteConversation(id: string): Promise<void> {
  if (state.busy) { showError("Wait for the current response to finish first."); return; }
  try {
    await invoke("delete_conversation", { id });
    if (id === state.conversationId) { await restoreConversation(); resetView(); }
    state.conversations = await invoke<ConversationMeta[]>("list_conversations");
    renderShell();
  } catch (error) { showError(String(error)); }
}

async function chooseProject(): Promise<void> { try { const result = await invoke<{path:string;files:number}|null>("choose_project"); if (!result) return; state.projectPath = result.path; state.projectMode = true; renderShell(); } catch (error) { showError(String(error)); } }

function openPicker(): void { state.pickerOpen = true; state.query = ""; state.category = "Featured"; renderShell(); document.querySelector<HTMLInputElement>("#model-search")?.focus(); }
function closePicker(): void { state.pickerOpen = false; renderShell(); }
function chooseModel(id: string): void {
  const model = state.models.find((item) => item.id === id);
  if (!model) return;
  state.selectedModelId = model.id;
  state.thinking = thinkingDefault(model);
  state.pickerOpen = false;
  renderShell();
}
function openKeySettings(): void { state.settingsOpen = true; renderShell(); }
function closeKeySettings(): void { state.settingsOpen = false; renderShell(); }
function openSlashItems(): { name: string }[] {
  const input = document.querySelector<HTMLTextAreaElement>("#prompt-input");
  if (!input || state.busy || slashDismissed) return [];
  const m = /^\/(\S*)$/.exec(input.value);
  return m ? SLASH_COMMANDS.filter((c) => c.name.startsWith(m[1].toLowerCase())) : [];
}
function updateSlashMenu(): void {
  const menu = document.querySelector<HTMLElement>("#slash-menu");
  if (!menu) return;
  const items = openSlashItems();
  if (!items.length) { menu.hidden = true; menu.innerHTML = ""; return; }
  slashIndex = Math.min(slashIndex, items.length - 1);
  menu.innerHTML = items.map((c, i) => `<button type="button" class="slash-item ${i === slashIndex ? "active" : ""}" data-slash="${c.name}">/${c.name}</button>`).join("");
  menu.hidden = false;
  // mousedown (not click) with preventDefault keeps the textarea focused.
  menu.querySelectorAll<HTMLButtonElement>("[data-slash]").forEach((b) => b.addEventListener("mousedown", (e) => { e.preventDefault(); pickSlash(b.dataset.slash!); }));
}
function pickSlash(name: string): void {
  const input = document.querySelector<HTMLTextAreaElement>("#prompt-input");
  if (!input) return;
  input.value = `/${name}`; draft = input.value; slashDismissed = true;
  growPrompt(input); input.focus(); input.setSelectionRange(input.value.length, input.value.length);
  updateSlashMenu();
}
function growPrompt(el: HTMLTextAreaElement): void { el.style.height = "auto"; el.style.height = `${Math.min(el.scrollHeight, 170)}px`; }
function showError(message: string): void { state.appError = message; renderShell(); window.setTimeout(() => { if (state.appError === message) { state.appError = ""; renderShell(); } }, 5000); }

async function onKeySubmit(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  const key = document.querySelector<HTMLInputElement>("#api-key")?.value.trim() ?? "";
  if (!key) return;
  state.keyBusy = true; state.keyError = ""; renderKeyScreen();
  try {
    await invoke("save_api_key", { apiKey: key });
    state.hasKey = true;
    await loadModels();
  } catch (error) {
    state.keyError = String(error);
    state.keyBusy = false;
    renderKeyScreen();
  }
}

async function onReplaceKeySubmit(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  const input = document.querySelector<HTMLInputElement>("#replace-api-key");
  const error = document.querySelector<HTMLDivElement>("#replace-key-error");
  const button = document.querySelector<HTMLButtonElement>("#save-new-key");
  if (!input?.value.trim() || !button) return;
  button.disabled = true; button.textContent = "Validating…";
  try {
    await invoke("save_api_key", { apiKey: input.value.trim() });
    state.settingsOpen = false;
    state.models = [];
    state.selectedModelId = "";
    await loadModels();
  } catch (reason) {
    if (error) error.textContent = String(reason);
    button.disabled = false; button.textContent = "Validate and save";
  }
}

async function removeKey(): Promise<void> {
  try {
    await invoke("remove_api_key");
    state.hasKey = false; state.models = []; state.settingsOpen = false; state.keyError = "";
    await startNewConversation();
    renderKeyScreen();
  } catch (error) { showError(String(error)); }
}

async function loadModels(): Promise<void> {
  state.modelLoadBusy = true;
  if (state.hasKey) renderShell();
  try {
    if (!state.conversationId) await restoreConversation();
    state.providers = await invoke<ProviderMeta[]>("list_providers").catch(() => state.providers);
    const models = await invoke<ModelInfo[]>("list_free_models");
    state.models = models;
    if (!models.some((m) => m.id === state.selectedModelId)) state.selectedModelId = models[0]?.id ?? "";
    state.thinking = thinkingDefault(currentModel());
    state.hasKey = true;
    state.modelLoadBusy = false;
    state.keyBusy = false;
    renderShell();
  } catch (error) {
    state.modelLoadBusy = false;
    state.keyBusy = false;
    state.appError = String(error);
    if (state.hasKey) renderShell(); else { state.keyError = String(error); renderKeyScreen(); }
  }
}

async function submitPrompt(): Promise<void> {
  if (state.busy) return;
  const input = document.querySelector<HTMLTextAreaElement>("#prompt-input");
  const prompt = input?.value.trim() ?? "";
  const model = currentModel();
  if (!prompt || !model) return;
  if (/^\/compact$/i.test(prompt)) {
    if (state.messages.every((m) => m.compaction)) { showError("Nothing to compact yet."); return; }
    clearDraft();
    await compactSession(model);
    return;
  }
  clearDraft();
  const images = attachments; attachments = [];
  const note = images.length ? `\n\n[Attached: ${images.map((a) => a.name).join(", ")}]` : "";
  const requestId = crypto.randomUUID();
  state.messages.push({ role: "user", parts: [{ type: "text", text: prompt + note }] }, { role: "assistant", model: model.name, parts: [] });
  state.busy = true; state.activeRequestId = requestId; state.appError = ""; state.viewer = null; stickToBottom = true;
  renderShell();
  const conversation = document.querySelector<HTMLDivElement>("#conversation-view");
  conversation?.scrollTo({ top: conversation.scrollHeight, behavior: "auto" });
  try {
    await invoke("start_generation", {
      requestId,
      conversationId: state.conversationId,
      prompt,
      images: images.map((a) => a.url),
      imageNames: images.map((a) => a.name),
      modelId: model.id,
      modelName: model.name,
      maxInputTokens: model.maxInputTokens,
      thinkingLevel: state.thinking || null,
      projectMode: state.projectMode,
      fullAccess: state.fullAccess,
      webSearch: state.webSearch,
    });
  } catch (error) {
    state.busy = false; state.activeRequestId = "";
    const last = state.messages[state.messages.length - 1];
    if (last?.role === "assistant") last.error = `Request could not start: ${String(error)}`;
    renderShell();
  }
}

// /compact: the model summarises the session. The moment the summary starts to arrive, every earlier message disappears
// from the screen and only the summary paragraph stays; the chat then carries on as if nothing happened.
async function compactSession(model: ModelInfo): Promise<void> {
  const requestId = crypto.randomUUID();
  state.messages.push({ role: "assistant", model: model.name, compaction: true, parts: [] });
  state.busy = true; state.activeRequestId = requestId; state.appError = ""; state.viewer = null; stickToBottom = true;
  renderShell();
  scrollConversation(true);
  try {
    await invoke("start_compaction", { requestId, conversationId: state.conversationId, modelId: model.id, modelName: model.name, maxInputTokens: model.maxInputTokens, thinkingLevel: state.thinking || null, projectMode: state.projectMode, fullAccess: state.fullAccess });
  } catch (error) {
    state.busy = false; state.activeRequestId = ""; state.messages.pop();
    showError(cleanError(error));
  }
}

async function stopGeneration(): Promise<void> {
  if (!state.activeRequestId) return;
  try { await invoke("stop_generation", { requestId: state.activeRequestId }); }
  catch (error) { showError(String(error)); }
}

let unlisteners: Array<() => void> = [];
async function registerEvents(): Promise<void> {
  unlisteners.forEach((fn) => fn()); unlisteners = [];
  unlisteners.push(window.studioDesk.on("generation://chunk", (payload) => {
    if (payload.requestId !== state.activeRequestId) return;
    state.statusText = "";
    const last = state.messages[state.messages.length - 1];
    if (last?.role !== "assistant") return;
    if (last.compaction && state.messages.length > 1) {
      state.messages = [last]; state.viewer = null; stickToBottom = true;
      last.parts.push({ type: "text", text: payload.text });
      renderShell(); scrollConversation(true);
      return;
    }
    const tail = last.parts[last.parts.length - 1];
    if (tail?.type === "text") {
      tail.text += payload.text;
      const target = document.querySelector<HTMLElement>(`.message-parts[data-message-index="${state.messages.length - 1}"] [data-part="${last.parts.length - 1}"]`);
      if (target) { scheduleTextRender(); return; }
    } else last.parts.push({ type: "text", text: payload.text });
    refreshLast();
  }));
  unlisteners.push(window.studioDesk.on("generation://thinking_start", (payload) => {
    if (payload.requestId !== state.activeRequestId) return;
    if (state.messages[state.messages.length - 1]?.compaction) return;
    state.liveThinking = { startedAt: Date.now(), text: "" };
    refreshLast();
  }));
  unlisteners.push(window.studioDesk.on("generation://thought_chunk", (payload) => {
    if (payload.requestId !== state.activeRequestId) return;
    if (state.messages[state.messages.length - 1]?.compaction) return;
    if (state.liveThinking) { state.liveThinking.text += payload.text; refreshLast(); }
  }));
  unlisteners.push(window.studioDesk.on("generation://thought", (payload) => {
    if (payload.requestId !== state.activeRequestId) return;
    state.liveThinking = null;
    const last = state.messages[state.messages.length - 1];
    if (last?.role !== "assistant" || last.compaction) return;
    last.parts.push({ ...payload.part }); refreshLast();
  }));
  unlisteners.push(window.studioDesk.on("generation://status", (payload) => {
    if (payload.requestId !== state.activeRequestId) return;
    state.statusText = payload.text; refreshLast();
  }));
  // A tool card is created only from a real tool call the main process reports, at its place in the timeline.
  unlisteners.push(window.studioDesk.on("generation://tool", (payload) => {
    if (payload.requestId !== state.activeRequestId) return;
    const last = state.messages[state.messages.length - 1];
    if (last?.role !== "assistant") return;
    const incoming = payload.part as Extract<MessagePart, { type: "tool" }>;
    const existing = last.parts.find((p) => p.type === "tool" && p.id === incoming.id);
    if (existing) Object.assign(existing, incoming, { open: (existing as { open?: boolean }).open }); else last.parts.push({ ...incoming });
    refreshLast();
    if (state.viewer) syncViewer();
  }));
  unlisteners.push(window.studioDesk.on("generation://done", async (payload) => {
    if (payload.requestId !== state.activeRequestId) return;
    if (!payload.compacted && !payload.cancelled) notifyDone();
    state.liveThinking = null;
    if (payload.compacted) {
      // The summary paragraph is now the whole saved transcript; just show it and carry on.
      await syncConversation();
      resetView();
      state.busy = false; state.activeRequestId = ""; renderShell();
      return;
    }
    await syncConversation();
    state.busy = false; state.activeRequestId = ""; renderShell();
  }));
  unlisteners.push(window.studioDesk.on("generation://error", async (payload) => {
    if (payload.requestId !== state.activeRequestId) return;
    state.liveThinking = null;
    await syncConversation();
    state.busy = false; state.activeRequestId = "";
    if (payload.compaction) { showError(`Compaction failed, the session was left as it is: ${payload.message}`); return; }
    const last = state.messages[state.messages.length - 1];
    if (last?.role === "assistant" && !last.error) last.error = payload.message;
    renderShell();
  }));
}

// ---- Live thinking timer: re-renders the elapsed counter every second while thinking ----
setInterval(() => {
  if (state.liveThinking && state.busy) {
    const el = document.getElementById("live-thinking-details");
    if (el) {
      const elapsed = Math.round((Date.now() - state.liveThinking.startedAt) / 1000);
      const span = el.querySelector<HTMLElement>(".thinking-elapsed");
      if (span) span.textContent = elapsed < 1 ? "" : ` · ${elapsed}s`;
    }
  }
}, 1000);

// ---- Custom OpenAI-compatible providers: one scrollable window that covers the agent area ----
function renderProviderWindow(): string {
  const d = state.providerDraft;
  const busy = state.providerBusy;
  const saved = state.providers.map((p) => `<div class="pw-saved-row"><span class="pw-saved-icon">${svg("plug", 16)}</span><div class="pw-saved-text"><b>${esc(p.name)}</b><small>${esc(p.baseUrl)} · ${p.models.length} model${p.models.length === 1 ? "" : "s"}${p.hasKey ? " · key saved" : ""}</small></div><button type="button" class="plain-icon pw-edit" data-pw="edit-provider" data-id="${esc(p.id)}" title="Edit provider" aria-label="Edit ${esc(p.name)}">${svg("pencil", 15)}</button><button type="button" class="plain-icon" data-pw="remove-provider" data-id="${esc(p.id)}" title="Remove provider" aria-label="Remove ${esc(p.name)}">${svg("trash", 16)}</button></div>`).join("");
  const checkSvg = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';
  const modelRows = d.models.map((m, i) => `
    <div class="pw-model">
      <div class="pw-model-fields">
        <label class="pw-sublabel">ID<input class="pw-input" data-pf="m-id" data-i="${i}" value="${esc(m.id)}" placeholder="model-id" autocomplete="off" spellcheck="false"></label>
        <label class="pw-sublabel">Name<input class="pw-input" data-pf="m-name" data-i="${i}" value="${esc(m.name)}" placeholder="Display Name" autocomplete="off"></label>
        <button type="button" class="plain-icon pw-trash" data-pw="remove-model" data-i="${i}" title="Remove model" aria-label="Remove model">${svg("trash", 16)}</button>
      </div>
      <div class="pw-checks">
        <label class="pw-check"><input type="checkbox" data-pf="m-reasoning" data-i="${i}" ${m.reasoning ? "checked" : ""}><span class="tick-box">${checkSvg}</span><span>Reasoning</span></label>
        <label class="pw-check"><input type="checkbox" data-pf="m-image" data-i="${i}" ${m.image ? "checked" : ""}><span class="tick-box">${checkSvg}</span><span>Image</span></label>
      </div>
    </div>`).join("");
  const headerRows = d.headers.map((h, i) => `
    <div class="pw-header-row">
      <input class="pw-input" data-pf="h-name" data-i="${i}" value="${esc(h.name)}" placeholder="Header name" autocomplete="off" spellcheck="false">
      <input class="pw-input" data-pf="h-value" data-i="${i}" value="${esc(h.value)}" placeholder="Value" autocomplete="off" spellcheck="false">
      <button type="button" class="plain-icon pw-trash" data-pw="remove-header" data-i="${i}" title="Remove header" aria-label="Remove header">${svg("trash", 16)}</button>
    </div>`).join("");
  return `<section class="provider-window" id="provider-window" role="dialog" aria-label="Custom provider">
    <header class="pw-head">
      <div class="pw-title-wrap">
        <span class="pw-badge"><span class="pw-badge-gem">✦</span><span class="pw-badge-star">✻</span></span>
        <div><h2>Custom provider</h2><p>Connect any OpenAI-compatible endpoint. Its models show up in the model picker.</p></div>
      </div>
      <button type="button" class="plain-icon pw-close" id="close-provider" title="Close (Esc)" aria-label="Close">${svg("close", 19)}</button>
    </header>
    <div class="pw-form" id="pw-form">
      <div class="pw-body">
        <div class="pw-inner">
          ${saved ? `<div class="pw-group"><div class="pw-label">${svg("plug", 15)}<span>Connected providers</span></div><div class="pw-saved">${saved}</div></div>` : ""}
          <div class="pw-group">
            <label class="pw-label" for="pw-id">${svg("sparkle", 15)}<span>Provider ID</span></label>
            <input class="pw-input" id="pw-id" data-pf="id" value="${esc(d.id)}" placeholder="myprovider" autocomplete="off" spellcheck="false" ${state.providerEditingId ? "disabled" : ""}>
            <div class="pw-hint">Lowercase letters, numbers, hyphens, or underscores</div>
          </div>
          <div class="pw-group">
            <label class="pw-label" for="pw-name">${svg("info", 15)}<span>Display name</span></label>
            <input class="pw-input" id="pw-name" data-pf="name" value="${esc(d.name)}" placeholder="My AI Provider" autocomplete="off">
          </div>
          <div class="pw-group">
            <label class="pw-label" for="pw-api">${svg("cpu", 15)}<span>Provider API</span></label>
            <div class="pw-select"><select class="pw-input" id="pw-api" data-pf="api"><option value="openai-compatible" selected>OpenAI Compatible</option></select><span class="pw-select-caret">${svg("chevron", 14)}</span></div>
          </div>
          <div class="pw-group">
            <label class="pw-label" for="pw-url">${svg("server", 15)}<span>Base URL</span></label>
            <input class="pw-input" id="pw-url" data-pf="baseUrl" value="${esc(d.baseUrl)}" placeholder="http://localhost:20128/v1" autocomplete="off" spellcheck="false">
            <div class="pw-hint">Requests go to <code>{Base URL}/chat/completions</code></div>
          </div>
          <div class="pw-group">
            <label class="pw-label" for="pw-key">${svg("key", 15)}<span>API key</span></label>
            <div class="pw-key-wrap"><input class="pw-input" id="pw-key" data-pf="apiKey" type="${d.showKey ? "text" : "password"}" value="${esc(d.apiKey)}" placeholder="${state.providerEditingId ? "Leave blank to keep saved key" : "sk-…"}" autocomplete="off" spellcheck="false"><button type="button" class="plain-icon" data-pw="toggle-key" title="Show or hide the key" aria-label="Show or hide the key">${svg(d.showKey ? "eyeoff" : "eye", 17)}</button></div>
            <div class="pw-hint">Optional. Leave empty if you manage auth via headers. Stored encrypted on this computer.</div>
          </div>
          <div class="pw-group">
            <div class="pw-label">${svg("list", 15)}<span>Models</span></div>
            <div class="pw-models">${modelRows}<button type="button" class="pw-add" data-pw="add-model">${svg("plus", 15)} Add model</button></div>
          </div>
          <div class="pw-group">
            <div class="pw-label">${svg("tune", 15)}<span>Headers</span><small>optional</small></div>
            ${headerRows ? `<div class="pw-headers">${headerRows}</div>` : ""}
            <button type="button" class="pw-add pw-add-solo" data-pw="add-header">${svg("plus", 15)} Add header</button>
          </div>
        </div>
      </div>
      <footer class="pw-foot">
        <div class="pw-foot-inner">
          <div class="pw-error" id="pw-error" role="alert">${esc(state.providerError)}</div>
          <button type="button" class="pw-save" data-pw="save" ${busy ? "disabled" : ""}>${busy ? '<span class="spinner"></span> Saving…' : "Save"}</button>
        </div>
      </footer>
    </div>
  </section>`;
}

function attachProviderEvents(): void {
  const win = document.querySelector<HTMLElement>("#provider-window");
  if (!win) return;
  win.querySelector("#close-provider")?.addEventListener("click", closeProviders);
  win.addEventListener("input", onProviderInput);
  win.addEventListener("change", onProviderInput);
  win.addEventListener("click", onProviderClick);
}

// Re-render only the provider window (keeps scroll position and the field being edited).
function renderProviderOnly(): void {
  const win = document.querySelector<HTMLElement>("#provider-window");
  if (!win) return;
  const keep = captureProviderFocus();
  const top = win.querySelector<HTMLElement>(".pw-body")?.scrollTop ?? 0;
  win.outerHTML = renderProviderWindow();
  attachProviderEvents();
  const body = document.querySelector<HTMLElement>(".pw-body"); if (body) body.scrollTop = top;
  restoreProviderFocus(keep);
}

type FocusKeep = { pf: string; i?: string; id: string; start: number | null; end: number | null } | null;
function captureProviderFocus(): FocusKeep {
  const el = document.activeElement as HTMLInputElement | null;
  if (!el || !el.closest?.("#provider-window") || !el.dataset?.pf) return null;
  return { pf: el.dataset.pf, i: el.dataset.i, id: el.id, start: el.selectionStart ?? null, end: el.selectionEnd ?? null };
}
function restoreProviderFocus(keep: FocusKeep): void {
  if (!keep) return;
  const el = document.querySelector<HTMLInputElement>(`#provider-window [data-pf="${keep.pf}"]${keep.i !== undefined ? `[data-i="${keep.i}"]` : ""}`);
  if (!el) return;
  el.focus({ preventScroll: true });
  try { if (keep.start !== null && el.setSelectionRange) el.setSelectionRange(keep.start, keep.end ?? keep.start); } catch { /* checkbox/select */ }
}

function onProviderInput(event: Event): void {
  const el = event.target as HTMLInputElement | HTMLSelectElement;
  const f = el.dataset?.pf;
  if (!f) return;
  const d = state.providerDraft;
  const i = Number(el.dataset.i);
  const value = el.value;
  switch (f) {
    case "id": d.id = value; break;
    case "name": d.name = value; break;
    case "api": d.api = value; break;
    case "baseUrl": d.baseUrl = value; break;
    case "apiKey": d.apiKey = value; break;
    case "m-id": if (d.models[i]) d.models[i].id = value; break;
    case "m-name": if (d.models[i]) d.models[i].name = value; break;
    case "m-reasoning": if (d.models[i]) d.models[i].reasoning = (el as HTMLInputElement).checked; break;
    case "m-image": if (d.models[i]) d.models[i].image = (el as HTMLInputElement).checked; break;
    case "h-name": if (d.headers[i]) d.headers[i].name = value; break;
    case "h-value": if (d.headers[i]) d.headers[i].value = value; break;
  }
  if (state.providerError) { state.providerError = ""; const box = document.querySelector<HTMLElement>("#pw-error"); if (box) box.textContent = ""; }
}

function onProviderClick(event: Event): void {
  const btn = (event.target as HTMLElement).closest<HTMLElement>("[data-pw]");
  if (!btn) return;
  const d = state.providerDraft;
  const i = Number(btn.dataset.i);
  switch (btn.dataset.pw) {
    case "add-model": d.models.push({ id: "", name: "", reasoning: false, image: false }); renderProviderOnly(); break;
    case "remove-model": if (d.models.length > 1) d.models.splice(i, 1); else d.models[0] = { id: "", name: "", reasoning: false, image: false }; renderProviderOnly(); break;
    case "add-header": d.headers.push({ name: "", value: "" }); renderProviderOnly(); break;
    case "remove-header": d.headers.splice(i, 1); renderProviderOnly(); break;
    case "toggle-key": {
      d.showKey = !d.showKey;
      const input = document.querySelector<HTMLInputElement>("#pw-key");
      if (input) { input.type = d.showKey ? "text" : "password"; btn.innerHTML = svg(d.showKey ? "eyeoff" : "eye", 17); }
      break;
    }
    case "save": void saveProvider(); break;
    case "remove-provider": void removeProvider(btn.dataset.id || ""); break;
    case "edit-provider": editProvider(btn.dataset.id || ""); break;
  }
}

function editProvider(id: string): void {
  const p = state.providers.find((x) => x.id === id);
  if (!p) return;
  state.providerEditingId = id;
  state.providerDraft = {
    id: p.id, name: p.name, api: p.api, baseUrl: p.baseUrl, apiKey: "", showKey: false,
    models: p.models.length ? p.models.map((m) => ({ ...m })) : [{ id: "", name: "", reasoning: false, image: false }],
    headers: p.headerNames.length ? p.headerNames.map((name) => ({ name, value: "" })) : [],
  };
  state.providerError = "";
  renderProviderOnly();
  document.querySelector<HTMLInputElement>("#pw-name")?.focus();
}

function validateDraft(d: ProviderDraft): string {
  if (!/^[a-z0-9_-]+$/.test(d.id.trim())) return "Provider ID must use lowercase letters, numbers, hyphens, or underscores.";
  const url = d.baseUrl.trim();
  if (!url) return "Enter the Base URL, for example http://localhost:20128/v1";
  try { if (!/^https?:$/.test(new URL(url).protocol)) throw new Error("scheme"); } catch { return "Base URL must be a valid http:// or https:// address."; }
  const ids = d.models.map((m) => m.id.trim()).filter(Boolean);
  if (!ids.length) return "Add at least one model ID.";
  if (new Set(ids).size !== ids.length) return "Model IDs must be unique.";
  if (d.headers.some((h) => h.name.trim() && !/^[A-Za-z0-9-]+$/.test(h.name.trim()))) return "Header names may only contain letters, numbers and hyphens.";
  return "";
}
const cleanError = (e: unknown): string => String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, "").replace(/^Error:\s*/, "");

async function refreshModels(): Promise<void> {
  const models = await invoke<ModelInfo[]>("list_free_models");
  state.models = models;
  if (!models.some((m) => m.id === state.selectedModelId)) { state.selectedModelId = models[0]?.id ?? ""; state.thinking = thinkingDefault(currentModel()); }
}

async function saveProvider(): Promise<void> {
  if (state.providerBusy) return;
  const d = state.providerDraft;
  const problem = validateDraft(d);
  if (problem) { state.providerError = problem; renderProviderOnly(); return; }
  state.providerBusy = true; state.providerError = ""; renderProviderOnly();
  try {
    const saved = await invoke<ProviderMeta>("save_provider", {
      id: d.id.trim(), name: d.name.trim() || d.id.trim(), api: d.api, baseUrl: d.baseUrl.trim(), apiKey: d.apiKey.trim(),
      models: d.models.filter((m) => m.id.trim()).map((m) => ({ id: m.id.trim(), name: m.name.trim() || m.id.trim(), reasoning: m.reasoning, image: m.image })),
      headers: d.headers.filter((h) => h.name.trim()).map((h) => ({ name: h.name.trim(), value: h.value })),
    });
    state.providers = await invoke<ProviderMeta[]>("list_providers");
    await refreshModels();
    state.providerBusy = false; state.providerOpen = false; state.providerDraft = blankDraft(); state.providerError = ""; state.providerEditingId = "";
    renderShell();
    showToast(`${saved.name} connected`, `${saved.name} models are now available to use.`);
  } catch (error) {
    state.providerBusy = false; state.providerError = cleanError(error);
    renderProviderOnly();
  }
}

async function removeProvider(id: string): Promise<void> {
  const meta = state.providers.find((p) => p.id === id);
  if (!meta) return;
  try {
    await invoke("delete_provider", { id });
    state.providers = await invoke<ProviderMeta[]>("list_providers");
    await refreshModels();
    renderShell();
    showToast(`${meta.name} removed`, `${meta.name} models are no longer available.`);
  } catch (error) { state.providerError = cleanError(error); renderProviderOnly(); }
}

async function openProviders(): Promise<void> {
  state.pickerOpen = false; state.historyOpen = false; state.settingsOpen = false; state.viewer = null;
  state.providerOpen = true; state.providerError = "";
  try { state.providers = await invoke<ProviderMeta[]>("list_providers"); } catch { /* keep the list we have */ }
  renderShell();
  document.querySelector<HTMLInputElement>("#pw-id")?.focus();
}
function closeProviders(): void { state.providerOpen = false; state.providerError = ""; state.providerEditingId = ""; state.providerDraft = blankDraft(); renderShell(); }

// ---- Notification bell: when it is on (blue), a themed popup appears in the corner of the screen whenever the agent finishes.
let notifyOn = false;
try { notifyOn = localStorage.getItem("sd.notify") === "1"; } catch { /* storage unavailable */ }
const bellTip = () => notifyOn ? "Notifications on - you get a popup when the agent finishes" : "Notifications off - click to get a popup when the agent finishes";
const bellHtml = () => `<button class="small-tool bell-btn${notifyOn ? " bell-on" : ""}" id="bell-btn" title="${bellTip()}" aria-pressed="${notifyOn}">${svg("bell", 17)}<svg class="bell-waves" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M3.2 7.5A9 9 0 0 1 6 3.6M20.8 7.5A9 9 0 0 0 18 3.6"/></svg></button>`;
let bellTimer = 0;
function toggleBell(): void {
  notifyOn = !notifyOn;
  try { localStorage.setItem("sd.notify", notifyOn ? "1" : "0"); } catch { /* ignore */ }
  const b = document.querySelector<HTMLButtonElement>("#bell-btn"); if (!b) return;
  b.classList.toggle("bell-on", notifyOn); b.setAttribute("aria-pressed", String(notifyOn)); b.title = bellTip();
  b.classList.remove("ringing"); void b.offsetWidth; b.classList.add("ringing");   // silent ringing animation
  window.clearTimeout(bellTimer); bellTimer = window.setTimeout(() => b.classList.remove("ringing"), 1100);
}
const NOTIFY_LINES: { t: string; b: (c: string) => string }[] = [
  { t: "All done!", b: (c) => `Clawd wrapped up \u201c${c}\u201d. Come take a look!` },
  { t: "Ready for you", b: (c) => `The agent just finished \u201c${c}\u201d.` },
  { t: "Mission complete", b: (c) => `\u201c${c}\u201d is done and waiting for your review.` },
  { t: "Fresh out of the oven", b: (c) => `\u201c${c}\u201d has finished \u2014 take a peek.` },
  { t: "Your turn!", b: (c) => `Everything on \u201c${c}\u201d is finished. What shall we do next?` },
];
let notifyLast = -1;
function notifyDone(): void {
  if (!notifyOn) return;
  const first = state.messages.find((m) => m.role === "user")?.parts.find((p) => p.type === "text") as { text: string } | undefined;
  let chat = (first?.text ?? "").split("\n\n[Attached:")[0].replace(/\s+/g, " ").trim();
  if (chat.length > 40) chat = chat.slice(0, 40).trimEnd() + "\u2026";
  if (!chat) chat = "your request";
  let i = Math.floor(Math.random() * NOTIFY_LINES.length); if (i === notifyLast) i = (i + 1) % NOTIFY_LINES.length; notifyLast = i;
  const line = NOTIFY_LINES[i], title = line.t, body = line.b(chat);
  invoke("show_notification", { title, body, chat }).catch(() => showToast(title, body));
}

// Small confirmation card in the bottom-right corner. Lives outside #app so re-renders never remove it.
function showToast(title: string, text: string): void {
  document.querySelector(".toast-ok")?.remove();
  const el = document.createElement("div");
  el.className = "toast-ok"; el.setAttribute("role", "status");
  el.innerHTML = `<span class="toast-ok-icon">${svg("checkcircle", 20)}</span><div class="toast-ok-text"><b>${esc(title)}</b><span>${esc(text)}</span></div><button type="button" class="toast-ok-x" aria-label="Dismiss">${svg("close", 14)}</button>`;
  el.querySelector("button")!.addEventListener("click", () => el.remove());
  document.body.appendChild(el);
  window.setTimeout(() => el.remove(), 7000);
}

async function bootstrap(): Promise<void> {
  pondSchedule(); pondDots();
  try {
    await registerEvents();
    const project = await invoke<{path:string}|null>("get_project");
    if (project?.path) { state.projectPath = project.path; state.projectMode = true; }
    const hasKey = await invoke<boolean>("has_api_key");
    state.hasKey = hasKey;
    if (hasKey) await loadModels(); else renderKeyScreen();
  } catch (error) {
    // Running in an ordinary browser is useful for inspecting the UI, but API access needs Tauri.
    state.hasKey = false;
    state.keyError = `Launch the Windows desktop build to connect securely. ${String(error)}`;
    renderKeyScreen();
  }
}

window.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    if (state.viewer) closeViewer();
    else if (state.pickerOpen) closePicker();
    else if (state.providerOpen && !state.historyOpen && !state.settingsOpen) closeProviders();
    if (state.historyOpen) closeHistory();
    if (state.settingsOpen) closeKeySettings();
  }
});

void bootstrap();
