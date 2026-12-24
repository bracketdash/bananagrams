"use strict";

/*
 * Keeping your grid when your tiles change (no DOM access).
 *
 * After a peel you have the grid in front of you and a tile or two more. Taking it all apart is
 * the last thing you want, so this tries, in turn:
 *   1. the grid as it is, with the new tiles added on;
 *   2. the grid with one word lifted off, then two, the fewest tiles first;
 *   3. the grid with one corner of it taken apart, bigger and bigger ones;
 *   4. a new grid from scratch.
 * Each try starts with the hardest of the loose letters, while there's still room for it.
 * It looks like one solver to the page: step(), steps and snapshot(), as in solver.js.
 */

if (typeof module !== "undefined") Object.assign(globalThis, require("./solver.js"));

const TRY_STEPS = 400; // for each way of lifting words off
const KEEP_STEPS = 4000; // for the grid as it is
const MOST_TRIES = 150;
const CORNER_TRIES = 1500; // for taking a corner apart
const CORNER_FROM = 30; // tiles: a smaller hand is better off with a new grid
const HARDEST = "qzxjvkwyfbghmpucldrsnotaie"; // letters, the hardest to place first

/** The words on a board, across and down: [{ word, cells }], cells as places in board.cells. */
function boardWords({ rows, cols, cells }) {
  const words = [];
  const line = (places) => {
    let run = [];
    for (const i of [...places, -1]) {
      if (i >= 0 && cells[i] !== " ") run.push(i);
      else {
        if (run.length > 1) words.push({ word: run.map((k) => cells[k]).join(""), cells: run });
        run = [];
      }
    }
  };
  for (let r = 0; r < rows; r++) line(Array.from({ length: cols }, (_, c) => r * cols + c));
  for (let c = 0; c < cols; c++) line(Array.from({ length: rows }, (_, r) => r * cols + c));
  return words;
}

/** Is this a board to build on: some tiles, all joined up, every one in a word, and only words that count? */
function goodBoard(board, isWord) {
  const { rows, cols, cells } = board;
  const tiles = cells.flatMap((c, i) => (c === " " ? [] : [i]));
  if (!tiles.length) return false;
  const words = boardWords(board);
  if (!words.every(({ word }) => isWord(word))) return false;
  const seen = new Set([tiles[0]]), stack = [tiles[0]];
  while (stack.length) {
    const i = stack.pop(), c = i % cols;
    for (const j of [c ? i - 1 : -1, c < cols - 1 ? i + 1 : -1, i - cols, i + cols]) {
      if (j >= 0 && j < rows * cols && cells[j] !== " " && !seen.has(j)) { seen.add(j); stack.push(j); }
    }
  }
  return tiles.length > 1 && seen.size === tiles.length;
}

/**
 * The boards to build on, the most like yours first, each worked out only when it's asked for: a big grid
 * has thousands. Each keeps the size of `board`, so places match up.
 */
function* boardsToKeep(board, letters, isWord) {
  const have = {};
  for (const c of letters) have[c] = (have[c] || 0) + 1;
  const words = boardWords(board);
  const over = board.cells.map(() => 0); // how many words each tile is in
  words.forEach((w) => w.cells.forEach((i) => over[i]++));
  const frees = words.map((w) => w.cells.filter((i) => over[i] === 1).length);
  const ways = [{ lifted: [], n: 0 }];
  words.forEach((w, i) => {
    ways.push({ lifted: [w], n: frees[i] });
    for (let k = i + 1; k < words.length; k++) {
      const shared = w.cells.some((c) => words[k].cells.includes(c)) ? 1 : 0;
      ways.push({ lifted: [w, words[k]], n: frees[i] + frees[k] + shared });
    }
  });
  ways.sort((a, b) => a.n - b.n);
  const seen = new Set();
  for (const { lifted } of ways) {
    const stay = new Set(words.filter((w) => !lifted.includes(w)).flatMap((w) => w.cells));
    const cells = board.cells.map((c, i) => (stay.has(i) ? c : " "));
    const key = cells.join("");
    if (seen.has(key)) continue;
    seen.add(key);
    const left = { ...have };
    if (cells.some((c) => c !== " " && !(left[c]-- > 0))) continue; // a tile you no longer have
    const kept = { ...board, cells };
    if (!goodBoard(kept, isWord)) continue;
    yield kept;
    if (seen.size > MOST_TRIES * 4) return;
  }
}

/** The hardest of some letters to find a place for. */
const hardest = (letters) => [...HARDEST].find((c) => letters.includes(c)) || "";

/** The letters you have that aren't on the board. */
function looseLetters(board, letters) {
  const loose = [...letters];
  for (const c of board.cells) {
    const i = c === " " ? -1 : loose.indexOf(c);
    if (i >= 0) loose.splice(i, 1);
  }
  return loose.join("");
}

/** The biggest piece of a board that's all joined up, with the rest taken off. */
function biggestPiece({ rows, cols, cells }) {
  const seen = new Uint8Array(cells.length);
  let best = [];
  cells.forEach((cell, start) => {
    if (cell === " " || seen[start]) return;
    const piece = [start];
    seen[start] = 1;
    for (let k = 0; k < piece.length; k++) {
      const i = piece[k], c = i % cols;
      for (const j of [c ? i - 1 : -1, c < cols - 1 ? i + 1 : -1, i - cols, i + cols]) {
        if (j >= 0 && j < cells.length && cells[j] !== " " && !seen[j]) { seen[j] = 1; piece.push(j); }
      }
    }
    if (piece.length > best.length) best = piece;
  });
  const stay = new Set(best);
  return { rows, cols, cells: cells.map((c, i) => (stay.has(i) ? c : " ")) };
}

/**
 * One corner of the board taken apart: the words nearest some tile, more of them as `n` grows. Null if
 * what's left isn't a board to build on. The same `n` always gives the same corner.
 */
function cornerOff(board, words, isWord, n, want) {
  // A Q goes nowhere without a U, so take apart somewhere that has one.
  const tiles = board.cells.flatMap((c, i) => (c === " " || (want === "q" && c !== "u") ? [] : [i]));
  if (!tiles.length) return null;
  const mixed = Math.imul(n + 1, 0x9e3779b1) >>> 0;
  const at = tiles[mixed % tiles.length], r = Math.floor(at / board.cols), c = at % board.cols;
  const far = ({ cells }) => Math.min(...cells.map((i) => Math.abs(Math.floor(i / board.cols) - r) + Math.abs((i % board.cols) - c)));
  const lift = 3 + ((mixed >>> 12) % 4) + Math.floor(n / 150);
  const stay = new Set(words.map((w) => ({ w, d: far(w) })).sort((a, b) => a.d - b.d).slice(lift).flatMap(({ w }) => w.cells));
  const left = biggestPiece({ ...board, cells: board.cells.map((x, i) => (stay.has(i) ? x : " ")) });
  return goodBoard(left, isWord) ? left : null;
}

/**
 * A solver for `letters` that keeps as much of `board` (a solved snapshot, or null) as it can.
 * snapshot() also has `fresh`, the places of the tiles that weren't there before, and `kept`,
 * whether any of the old grid is being kept.
 */
function createPeelSolver(dict, letters, blacklist, board) {
  const banned = new Set(blacklist);
  const isWord = (w) => { const node = dict.find(w); return node > 0 && !!dict.end[node] && !banned.has(w); };
  const seeds = board ? boardsToKeep(board, letters, isWord) : null;
  // Corners come off the first board that can stay, which is yours unless a tile or a word has gone.
  let base = null, baseWords, want;
  let at = -1, corners = 0, keeping = false, solver, limit, before = 0;

  function next() {
    if (solver) before += solver.steps;
    at++;
    let seed = seeds && at < MOST_TRIES ? seeds.next().value : null;
    if (seed && !at && letters.length >= CORNER_FROM) {
      base = seed;
      baseWords = boardWords(base);
      want = hardest(looseLetters(base, letters));
    }
    while (!seed && base && corners < CORNER_TRIES) seed = cornerOff(base, baseWords, isWord, corners++, want);
    keeping = !!seed;
    solver = createSolver(dict, letters, blacklist, seed ? { board: seed, first: hardest(looseLetters(seed, letters)) } : undefined);
    limit = !seed ? Infinity : at ? TRY_STEPS : KEEP_STEPS;
  }
  next();

  return {
    step() {
      const result = solver.step();
      if (!keeping) return result;
      if (result === STEP_SOLVED) return result;
      if (result === STEP_NO_SOLUTION || solver.steps >= limit) next();
      return STEP_CONTINUE;
    },
    snapshot() {
      const snap = solver.snapshot(), kept = keeping;
      // Where the snapshot's corner is on the old board.
      const fresh = !kept ? [] : snap.cells.flatMap((c, i) => {
        const r = Math.floor(i / snap.cols) + snap.top, col = (i % snap.cols) + snap.left;
        const old = r >= 0 && r < board.rows && col >= 0 && col < board.cols ? board.cells[r * board.cols + col] : " ";
        return c !== " " && c !== old ? [i] : [];
      });
      return { ...snap, kept, fresh };
    },
    /** Is it still trying to keep your grid? */
    get keeping() {
      return keeping;
    },
    get steps() {
      return before + solver.steps;
    },
  };
}

if (typeof module !== "undefined") module.exports = { createPeelSolver, hardest, looseLetters, boardWords, goodBoard, boardsToKeep };
