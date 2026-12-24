"use strict";

/* The page's code. The search is in solver.js, and peel.js builds on the grid you have. */

const $ = (id) => document.getElementById(id);
const tilesInput = $("tiles"), solveButton = $("solve"), autoButton = $("autoplay"), drawSwitch = $("draw");
const boardBox = $("board"), trayBox = $("tray"), messageBox = $("message"), wordBox = $("word");
const STORAGE_KEY = "bananagrams";

const dictionary = AnnaGram.compileTrie(AnnaGram.packed("bananagrams"), { parents: true });

/** The 144 tiles of the real game. */
const ALL_TILES = Object.entries({ a: 13, b: 3, c: 3, d: 6, e: 18, f: 3, g: 4, h: 3, i: 12, j: 2, k: 2, l: 5, m: 3,
  n: 8, o: 11, p: 3, q: 2, r: 9, s: 6, t: 9, u: 6, v: 3, w: 3, x: 2, y: 3, z: 2 }).map(([l, n]) => l.repeat(n)).join("");
const HAND = 21; // tiles to start with, for up to four players

// How long the solver may run before letting the browser draw and handle input.
const SLICE_MS = 10;
// When tiles are drawn for you there's always a way on, so a hard search gives up in time to dump a letter
// instead. With too few left to dump, it's worth trying for longer.
const GIVE_UP_MS = 2500, LAST_CHANCE_MS = 20000;

// Pacing, so a new grid can be watched as it's built: about one step a frame to start with, and twice as fast
// every DOUBLING_MS. Fitting tiles into the grid you have runs at full speed: its moves are shown at the end.
const FRAME_MS = 1000 / 60, DOUBLING_MS = 100;
const PACE_SCALE = DOUBLING_MS / FRAME_MS / Math.LN2;
const allowedSteps = (ms) => Math.floor(PACE_SCALE * (Math.pow(2, ms / DOUBLING_MS) - 1));

const rate = () => window.AnimationSpeed?.rate() ?? 1;
const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const names = (letters) => {
  const l = [...letters].map((c) => c.toUpperCase());
  return l.length < 2 ? l.join("") : `${l.slice(0, -1).join(", ")} and ${l[l.length - 1]}`;
};
const tilesText = (n) => (n === 1 ? "one tile" : `${n} tiles`);

let hand = "";       // your tiles
let grid = null;     // the last solved board: what's on your table, to build on after a peel
let banned = [];     // words you've said not to use
let drawing = false; // "Draw new tiles for me"
let auto = false;    // is Auto on, solving each time the tiles change?
let job = null;      // the search going on: { solver, built, added, worked, startedAt, paceAt, paceSteps }
let outcome = "";    // of the last search: "", "solved", "none" (no grid), "late" (gave up) or "stopped"
let dumped = null;   // the last dump, to say so: { out, in }
let picked = null;   // the word being looked at: { word, cells }
let timer = 0;       // what happens next by itself
let nextUp = null;

/* ---------- what happens next by itself ---------- */

/** Do something in a moment, unless something else happens first. It waits while you look at a word. */
function soon(what, ms) {
  clearTimeout(timer);
  nextUp = what;
  timer = setTimeout(() => {
    if (picked || document.querySelector("dialog[open]")) return void soon(what, 300);
    nextUp = null;
    what();
  }, ms / rate());
}
function notNow() {
  clearTimeout(timer);
  nextUp = null;
}

/* ---------- the tiles in your hand and in the bag ---------- */

const clean = (text) => text.replace(/[^A-Z]/gi, "").toLowerCase();
const loose = () => (grid ? looseLetters(grid, hand) : hand);

/** The tiles that aren't in your hand. */
function bag() {
  const left = [...ALL_TILES];
  for (const c of hand) {
    const i = left.indexOf(c);
    if (i >= 0) left.splice(i, 1);
  }
  return left;
}

function take(from, n) {
  let out = "";
  while (out.length < n && from.length) out += from.splice(Math.floor(Math.random() * from.length), 1)[0];
  return out;
}

/** Your tiles are now these. `keep` leaves the grid on the table. */
function setHand(letters, { keep = true, typed = false } = {}) {
  stopSearch();
  notNow();
  closeWord();
  hand = letters;
  if (!typed) tilesInput.value = letters;
  if (!keep) grid = null;
  outcome = "";
  dumped = null;
  save();
  showGrid();
  render();
  if (auto && hand) soon(solve, typed ? 700 : 350);
}

function deal() {
  drawing = true; // a hand dealt here is played here, so its new tiles come from here too
  setHand(take([...ALL_TILES], HAND), { keep: false });
}

function peel() {
  setHand(hand + take(bag(), 1));
}

/** The tile to put back: the hardest one that didn't fit. */
const toDump = () => hardest(loose() || hand);

function dump() {
  const out = toDump(), at = hand.lastIndexOf(out), more = take(bag(), 3);
  setHand(hand.slice(0, at) + hand.slice(at + 1) + more);
  dumped = { out, in: more };
  render();
}

/* ---------- searching ---------- */

// MessageChannel callbacks run as soon as possible, without the minimum
// delay that chained setTimeout calls get.
const channel = new MessageChannel();
let sliceQueued = false;
channel.port1.onmessage = runSlice;
function queueSlice() {
  if (sliceQueued) return;
  sliceQueued = true;
  channel.port2.postMessage(null);
}

function solve() {
  outcome = "";
  notNow();
  closeWord();
  stopSearch();
  if (!hand) {
    grid = null;
    showGrid();
    render();
    if (!auto) tilesInput.focus();
    return;
  }
  job = {
    solver: createPeelSolver(dictionary, hand, banned, grid),
    built: !!grid,
    added: hand.length - (grid ? grid.cells.filter((c) => c !== " ").length : 0),
    worked: 0,
    startedAt: performance.now(),
    paceAt: 0,
    paceSteps: 0,
  };
  render();
  queueSlice();
}

function stopSearch() {
  job = null;
}

function runSlice() {
  sliceQueued = false;
  if (!job || picked) return; // (looking at a word holds everything: closeWord() carries on)
  const { solver } = job, now = performance.now(), deadline = now + SLICE_MS;
  let result = STEP_CONTINUE, limit = Infinity;
  while (result === STEP_CONTINUE && solver.steps < limit && performance.now() < deadline) {
    if (!solver.keeping && limit === Infinity) {
      if (!job.paceAt) Object.assign(job, { paceAt: now, paceSteps: solver.steps });
      limit = job.paceSteps + Math.max(1, allowedSteps((now - job.paceAt) * rate()));
      if (solver.steps >= limit) break;
    }
    result = solver.step();
  }
  job.worked += performance.now() - now;
  if (result === STEP_SOLVED) return finish("solved");
  if (result === STEP_NO_SOLUTION) return finish("none");
  if (drawing && job.worked > (bag().length < 3 ? LAST_CHANCE_MS : GIVE_UP_MS)) return finish("late");
  if (!solver.keeping) showSearch(solver.snapshot()); // a new grid: watch it being built
  renderButtons();
  if (solver.steps < limit) queueSlice();
  else setTimeout(queueSlice, FRAME_MS); // ahead of the pace: wait for the next frame
}

function finish(result) {
  const { solver, built, added } = job;
  outcome = result;
  job = null;
  if (result === "solved") {
    const snap = solver.snapshot(), live = !solver.keeping;
    const old = grid;
    grid = { rows: snap.rows, cols: snap.cols, cells: snap.cells };
    Object.assign(grid, { note: { built, added, kept: snap.kept, fresh: snap.fresh } });
    if (live) showSearch(snap);
    else showGrid({ snap, old });
  } else showGrid(); // back to the grid as it was
  dumped = null;
  save();
  render();
  goOn();
}

/** After a search: draw the next tile, or dump one that won't fit. */
function goOn() {
  if (!drawing || !hand || job) return;
  if (outcome === "solved") {
    if (bag().length) soon(peel, 700);
    else setAuto(false); // Bananas!
  } else if (outcome === "none" || outcome === "late") {
    if (!auto) return; // the button offers it
    if (bag().length >= 3) soon(dump, 900);
    else setAuto(false);
  }
}

function setAuto(on) {
  auto = on;
  if (on) {
    closeWord();
    if (!hand) return deal();
    if (outcome === "solved" || outcome === "none" || outcome === "late") { render(); return goOn(); }
    if (!job) return solve();
  } else if (nextUp === solve || nextUp === dump) notNow();
  render();
}

/* ---------- drawing the grid ---------- */

// Each tile on the board is an element of its own, kept from one grid to the next so that it can move.
let shown = []; // [{ el, letter, i, r, c }], and the size of the board they're on
let size = { rows: 0, cols: 0 };
let moving = [];

function stopMoving() {
  moving.forEach((a) => a.cancel());
  moving = [];
}

function newTile() {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "tile";
  el.tabIndex = -1;
  boardBox.append(el);
  return { el, letter: "" };
}

function setSize(rows, cols) {
  size = { rows, cols };
  boardBox.style.setProperty("--rows", rows);
  boardBox.style.setProperty("--cols", cols);
}

function put(tile, letter, i, cols) {
  const r = Math.floor(i / cols), c = i % cols;
  Object.assign(tile, { letter, i, r, c });
  if (tile.el.textContent !== letter) tile.el.textContent = letter;
  tile.el.style.setProperty("--r", r);
  tile.el.style.setProperty("--c", c);
  tile.el.classList.remove("fresh", "picked");
}

/** A step of the search for a new grid, drawn as it is. */
function showSearch({ rows, cols, cells, tray }) {
  stopMoving();
  const places = cells.flatMap((c, i) => (c === " " ? [] : [i]));
  setSize(rows, cols);
  while (shown.length < places.length) shown.push(newTile());
  shown.splice(places.length).forEach(({ el }) => el.remove());
  places.forEach((i, k) => put(shown[k], cells[i], i, cols));
  showTray(tray);
  if (!job) label();
}

/** Your grid. Given the search that made it, its tiles move to it from the one before. */
function showGrid({ snap = null, old = null } = {}) {
  const now = grid || { rows: 0, cols: 0, cells: [] };
  const animate = snap && !still() && !document.hidden;
  const before = new Map(), from = new Map();
  if (animate) {
    shown.forEach((t) => before.set(t, t.el.getBoundingClientRect()));
    for (const el of trayBox.children) {
      const l = el.textContent;
      from.set(l, [...(from.get(l) || []), el.getBoundingClientRect()]);
    }
  }
  stopMoving();
  // Who goes where: tiles that stay put first, then the nearest one of the same letter, then new ones.
  const top = snap && old ? snap.top : 0, left = snap && old ? snap.left : 0;
  const places = now.cells.flatMap((c, i) => (c === " " ? [] : [{ letter: c, i, r: Math.floor(i / now.cols) + top, c: (i % now.cols) + left }]));
  const free = new Set(shown), at = new Map(shown.map((t) => [`${t.r},${t.c}`, t]));
  for (const p of places) {
    const t = at.get(`${p.r},${p.c}`);
    if (t && t.letter === p.letter) { p.tile = t; p.stays = true; free.delete(t); }
  }
  for (const p of places) {
    if (p.tile) continue;
    let best = null, near = Infinity;
    for (const t of free) {
      const d = Math.abs(t.r - p.r) + Math.abs(t.c - p.c);
      if (t.letter === p.letter && d < near) { best = t; near = d; }
    }
    if (best) { p.tile = best; free.delete(best); }
  }
  free.forEach((t) => t.el.remove());
  setSize(now.rows, now.cols);
  shown = places.map((p) => {
    p.isNew = !p.tile;
    const t = p.tile || (p.tile = newTile());
    put(t, p.letter, p.i, now.cols);
    return t;
  });
  if (snap && snap.kept) shown.forEach((t) => t.el.classList.toggle("fresh", snap.fresh.includes(t.i)));
  showTray(loose());
  label();
  if (!animate) return;

  const zoom = boardBox.offsetWidth ? boardBox.getBoundingClientRect().width / boardBox.offsetWidth : 1;
  const time = 380 / rate(), moved = places.some((p) => !p.isNew && !p.stays);
  const rects = places.map((p) => p.tile.el.getBoundingClientRect());
  places.forEach((p, k) => {
    const el = p.tile.el, to = rects[k];
    const was = p.isNew ? from.get(p.letter)?.pop() : before.get(p.tile);
    if (!was) {
      moving.push(el.animate([{ transform: "scale(0.4)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: time * 0.7, easing: "ease-out" }));
      return;
    }
    const x = (was.left + was.width / 2 - to.left - to.width / 2) / zoom, y = (was.top + was.height / 2 - to.top - to.height / 2) / zoom;
    const scale = was.width / to.width;
    if (Math.abs(x) < 0.5 && Math.abs(y) < 0.5 && Math.abs(scale - 1) < 0.01) return;
    if (!p.stays) el.classList.add("is-moving");
    // The ones being rearranged go first, then the new ones drop in.
    moving.push(el.animate([{ transform: `translate(${x}px, ${y}px) scale(${scale})` }, { transform: "none" }],
      { duration: time, delay: p.isNew && moved ? time * 0.5 : 0, easing: "ease-in-out", fill: "backwards" }));
  });
  Promise.allSettled(moving.map((a) => a.finished)).then(() => {
    if (moving.every((a) => a.playState === "finished")) boardBox.querySelectorAll(".is-moving").forEach((el) => el.classList.remove("is-moving"));
  });
}

/** The letters left over in your hand. */
function showTray(letters) {
  if (trayBox.dataset.shows === letters) return;
  trayBox.dataset.shows = letters;
  trayBox.innerHTML = [...letters].map((c) => `<span class="tile">${c}</span>`).join("");
}

/** Say what each tile is part of, and leave one of them for Tab to land on. */
function label() {
  const words = grid ? boardWords(grid) : [];
  boardBox.setAttribute("aria-label", `Your grid: ${tilesText(shown.length)}`);
  for (const t of shown) {
    const mine = words.filter((w) => w.cells.includes(t.i)).map((w) => w.word.toUpperCase());
    t.el.setAttribute("aria-label", `${t.letter.toUpperCase()}, in ${mine.join(" and ")}`);
  }
  const focused = shown.find((t) => t.el === document.activeElement);
  const first = focused || shown.reduce((a, b) => (!a || b.i < a.i ? b : a), null);
  shown.forEach((t) => { t.el.tabIndex = t === first ? 0 : -1; });
}

/* ---------- looking at a word ---------- */

/** Look at a word through this tile; the same tile again looks at the other one. */
function pick(tile) {
  if (!grid || (job && !job.solver.keeping)) return; // a new grid is still being built
  const words = boardWords(grid).filter((w) => w.cells.includes(tile.i));
  if (!words.length) return;
  const now = picked ? words.findIndex((w) => w.cells.join() === picked.cells.join()) : -1;
  picked = words[(now + 1) % words.length];
  shown.forEach((t) => { t.el.classList.toggle("picked", picked.cells.includes(t.i)); t.el.tabIndex = t === tile ? 0 : -1; });
  const { word, cells } = picked;
  const crosses = boardWords(grid).filter((w) => w !== picked && w.cells.join() !== cells.join() && w.cells.some((i) => cells.includes(i))).map((w) => w.word);
  const { before, after } = AnnaGram.hooks(word, "bananagrams");
  const ok = (w) => !banned.includes(w) && !AnnaGram.isRude?.(w);
  const longer = [...before.map((c) => c + word), ...after.map((c) => word + c)].filter(ok);
  const same = AnnaGram.anagrams(word, "bananagrams", { min: word.length }).filter((w) => w.length === word.length && w !== word && ok(w));
  const list = (l) => l.slice(0, 6).map((w) => `<b>${w.toUpperCase()}</b>`).join(", ") + (l.length > 6 ? ` and ${l.length - 6} more` : "");
  $("word-name").textContent = word.toUpperCase();
  $("word-facts").innerHTML = [
    `${word.length} letters, ${cells[1] - cells[0] === 1 ? "across" : "down"}${crosses.length ? `. Crosses ${list(crosses)}` : ""}.`,
    longer.length ? `One more letter makes ${list(longer)}.` : "No single letter makes it longer.",
    same.length ? `The same letters make ${list(same)}.` : "",
  ].filter(Boolean).map((t) => `<li>${t}</li>`).join("");
  $("look-up").href = `https://www.merriam-webster.com/dictionary/${word}`;
  wordBox.hidden = false;
  render();
  const hides = tile.el.getBoundingClientRect().bottom + 12 - wordBox.getBoundingClientRect().top;
  if (hides > 0) scrollBy({ top: hides, behavior: still() ? "auto" : "smooth" }); // the card floats over the board
}

function closeWord() {
  if (!picked) return;
  const had = wordBox.contains(document.activeElement);
  picked = null;
  wordBox.hidden = true;
  shown.forEach((t) => t.el.classList.remove("picked"));
  if (had) shown.find((t) => t.el.tabIndex === 0)?.el.focus();
  if (job) queueSlice();
  render();
}

function ban() {
  const { word } = picked;
  banned = [...new Set([...banned, word])].sort();
  closeWord();
  solve();
  save();
  renderBanned();
}

function renderBanned() {
  $("banned").hidden = !banned.length;
  $("banned-title").textContent = banned.length === 1 ? "1 word not used" : `${banned.length} words not used`;
  $("banned-list").innerHTML = banned.map((w) => `<li><button type="button" class="ps-chip" data-word="${w}" aria-label="Use ${w.toUpperCase()} again">${w.toUpperCase()} <span aria-hidden="true">×</span></button></li>`).join("");
}

/* ---------- the rest of the page ---------- */

/** What became of your grid, when you're the one with the tiles in front of you. */
function solvedText({ built, added, kept, fresh }) {
  if (!built) return "Solved!";
  if (!kept) return "Solved, but it took a new grid.";
  const moved = fresh.length - added; // tiles that have to come off
  if (!fresh.length) return moved > 0 ? `Solved! Just lift off ${tilesText(moved)}.` : "Solved! Your grid already uses every tile.";
  return moved > 0 ? `Solved! Lift off ${tilesText(moved)}, then add the outlined ones.` : "Solved! Your grid stays put: just add the outlined tiles.";
}

/** The line above the board, and its color. */
function status() {
  const left = bag().length, over = loose();
  if (picked) return ["Paused while you look at a word.", "is-quiet"];
  if (job) {
    if (!job.solver.keeping) return [job.built ? "That needs a new grid…" : "Building a grid…", "is-busy"];
    return [over && over.length <= 5 ? `Fitting in ${names(over)}…` : "Solving…", "is-busy"];
  }
  if (!hand) return ["Type your tiles, or deal a hand.", "is-quiet"];
  if (outcome === "solved") {
    if (!left && drawing) return ["Bananas! All 144 tiles in one grid.", "is-done"];
    return [drawing ? `Peel! ${hand.length} tiles down, ${left} to go.` : solvedText(grid.note || {}), "is-done"];
  }
  if (outcome === "none" || outcome === "late") {
    if (drawing && left < 3) return [`So close! There's no place for ${names(over || hand)}, and too few tiles left to dump.`, "is-error"];
    if (drawing) return [`${over && over.length <= 5 ? `${names(over)} won't fit` : "No luck with these"}. Dump the ${toDump().toUpperCase()} and take three.`, "is-error"];
    return ["No grid uses every tile. Wait for the next peel, or dump a hard letter.", "is-error"];
  }
  if (outcome === "stopped") return ["Stopped.", "is-quiet"];
  if (dumped) return [`Dumped the ${dumped.out.toUpperCase()} for ${names(dumped.in)}.`, "is-quiet"];
  if (grid && !over) return ["Tap a word to see more about it.", "is-quiet"];
  if (auto) return [grid ? `Drew ${names(over)}…` : "Here we go…", "is-busy"];
  if (grid && drawing) return [`You drew ${names(over)}. Tap Solve to fit ${over.length === 1 ? "it" : "them"} in.`, "is-quiet"];
  return [grid ? "Tap Solve to fit your new tiles in." : "Tap Solve to use every tile.", "is-quiet"];
}

const canDump = () => drawing && !job && (outcome === "none" || outcome === "late") && bag().length >= 3;

function renderButtons() {
  const long = job && !auto && performance.now() - job.startedAt > 900;
  const text = long ? "Stop" : canDump() ? `Dump the ${toDump().toUpperCase()}` : "Solve";
  if (solveButton.textContent !== text) solveButton.textContent = text;
}

function render() {
  const [text, state] = status();
  messageBox.className = `message ps-status ${state}`;
  messageBox.setAttribute("aria-live", auto ? "off" : "polite"); // too fast to read out
  if (messageBox.textContent !== text) messageBox.textContent = text;
  autoButton.setAttribute("aria-pressed", auto);
  autoButton.querySelector(".ps-autoplay__icon").innerHTML = auto ? Playset.icons.pause : Playset.icons.play;
  drawSwitch.checked = drawing;
  trayBox.classList.toggle("is-kept", drawing); // room for the next tile, so the board stays where it is
  $("count").textContent = !hand ? "The game starts with 21 for each player, or fewer with five or more."
    : drawing ? `${tilesText(hand.length)[0].toUpperCase()}${tilesText(hand.length).slice(1)}, with ${bag().length} left in the bag.`
      : auto ? "Auto is on: it solves each time you change these."
        : "After a peel, add the new tile and tap Solve: your grid stays put if it can.";
  $("tip").hidden = !(outcome === "solved" && !job && !auto && !picked);
  $("new-grid").hidden = !(outcome === "solved" && !job && !auto && !drawing && grid.note?.kept);
  renderButtons();
}

solveButton.addEventListener("click", () => {
  if (solveButton.textContent === "Stop") {
    stopSearch();
    outcome = "stopped";
    showGrid();
    render();
  } else if (canDump()) dump();
  else solve();
});
autoButton.addEventListener("click", () => setAuto(!auto));
$("deal").addEventListener("click", deal);
$("new-grid").addEventListener("click", () => {
  outcome = "";
  grid = null;
  solve();
});
drawSwitch.addEventListener("change", () => {
  drawing = drawSwitch.checked;
  save();
  if (!drawing) {
    if (nextUp === peel || nextUp === dump) notNow();
    render();
  } else if (!hand) deal();
  else { render(); goOn(); }
});
tilesInput.addEventListener("input", () => setHand(clean(tilesInput.value), { typed: true }));
tilesInput.addEventListener("change", () => { tilesInput.value = hand; });
tilesInput.addEventListener("keydown", (e) => { if (e.key === "Enter") solve(); });

boardBox.addEventListener("click", (e) => {
  let tile = shown.find((t) => t.el === e.target);
  if (!tile && shown.length) {
    // Tiles get small on a big grid: a near miss still counts.
    const box = boardBox.getBoundingClientRect(), cell = box.width / size.cols;
    const r = (e.clientY - box.top) / cell - 0.5, c = (e.clientX - box.left) / cell - 0.5;
    const off = (t) => Math.hypot(t.r - r, t.c - c);
    const near = shown.reduce((a, b) => (off(b) < off(a) ? b : a));
    if (off(near) < 1.3) tile = near;
  }
  if (tile) pick(tile);
});
/** Arrow keys go to the nearest tile that way. */
const DIRS = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
boardBox.addEventListener("keydown", (e) => {
  const dir = DIRS[e.key], from = shown.find((t) => t.el === e.target);
  if (!dir || !from || e.ctrlKey || e.metaKey || e.altKey) return;
  e.preventDefault();
  let best = null, least = Infinity;
  for (const t of shown) {
    const dr = t.r - from.r, dc = t.c - from.c, along = dr * dir[0] + dc * dir[1], aside = Math.abs(dir[0] ? dc : dr);
    if (along > 0 && along + aside * 3 < least) { best = t; least = along + aside * 3; }
  }
  if (!best) return;
  shown.forEach((t) => { t.el.tabIndex = t === best ? 0 : -1; });
  best.el.focus();
});

$("word-close").addEventListener("click", closeWord);
$("ban").addEventListener("click", ban);
$("banned-list").addEventListener("click", (e) => {
  const word = e.target.closest("[data-word]")?.dataset.word;
  if (!word) return;
  banned = banned.filter((w) => w !== word);
  save();
  renderBanned();
  ($("banned-list").querySelector("button") || solveButton).focus();
});
// Escape closes the word, or stops a long search (unless it's closing the How to play window).
window.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || document.querySelector("dialog[open]")) return;
  if (picked) closeWord();
  else if (auto) setAuto(false);
  else if (job) {
    stopSearch();
    outcome = "stopped";
    showGrid();
    render();
  }
});

/* ---------- saving: your tiles, your grid, and the words not to use ---------- */

function save() {
  Playset.store.write(STORAGE_KEY, { tiles: hand, blacklist: banned.join(","), draw: drawing, grid: grid && { rows: grid.rows, cols: grid.cols, cells: grid.cells } }); // private mode: carry on
}

/** A save made safe. Older ones have what was typed in the boxes. */
function normalize(saved) {
  const s = saved && typeof saved === "object" ? saved : {};
  const text = (v) => (typeof v === "string" ? v.slice(0, 5000) : "");
  const g = s.grid;
  const ok = g && Number.isInteger(g.rows) && Number.isInteger(g.cols) && g.rows > 0 && g.cols > 0 && g.rows * g.cols < 1e5 &&
    Array.isArray(g.cells) && g.cells.length === g.rows * g.cols && g.cells.every((c) => typeof c === "string" && /^[a-z ]$/.test(c));
  return {
    tiles: clean(text(s.tiles)).slice(0, 500), draw: s.draw === true, grid: ok ? { rows: g.rows, cols: g.cols, cells: g.cells } : null,
    banned: [...new Set(text(s.blacklist).toLowerCase().split(/[^a-z]+/).filter(Boolean))].sort(),
  };
}

{
  const saved = normalize(Playset.store.read(STORAGE_KEY)); // a broken save starts fresh
  hand = saved.tiles;
  banned = saved.banned;
  grid = saved.grid;
  drawing = saved.draw;
  tilesInput.value = hand;
  if (!hand) grid = null;
  showGrid();
  renderBanned();
  // The grid may be finished already: then the next tile can come.
  if (grid && !loose() && grid.cells.filter((c) => c !== " ").length === hand.length) {
    outcome = "solved";
    grid.note = { built: true, added: 0, kept: true, fresh: [] };
  }
  render();
  goOn();
}
