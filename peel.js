"use strict";

/*
 * Keeping your grid when your tiles change (no DOM access).
 *
 * After a peel you have the grid in front of you and a tile or two more. Taking it all apart is
 * the last thing you want, so this tries, in turn:
 *   1. the grid as it is, with the new tiles added on;
 *   2. the grid with one word lifted off, then two, the fewest tiles first;
 *   3. a new grid from scratch.
 * It looks like one solver to the page: step(), steps and snapshot(), as in solver.js.
 */

if (typeof module !== "undefined") Object.assign(globalThis, require("./solver.js"));

const TRY_STEPS = 400; // for each way of lifting words off
const KEEP_STEPS = 4000; // for the grid as it is
const MOST_TRIES = 150;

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

/** The boards to build on, the most like yours first. Each keeps the size of `board`, so places match up. */
function boardsToKeep(board, letters, isWord) {
  const have = {};
  for (const c of letters) have[c] = (have[c] || 0) + 1;
  const total = board.cells.filter((c) => c !== " ").length;
  const words = boardWords(board);
  const found = new Map();
  const consider = (lifted) => {
    const stay = new Set(words.filter((w) => !lifted.includes(w)).flatMap((w) => w.cells));
    const cells = board.cells.map((c, i) => (stay.has(i) ? c : " "));
    const key = cells.join("");
    if (found.has(key)) return;
    const left = { ...have };
    if (cells.some((c) => c !== " " && !(left[c]-- > 0))) return; // a tile you no longer have
    const kept = { ...board, cells };
    if (goodBoard(kept, isWord)) found.set(key, { board: kept, lifted: total - stay.size });
  };
  consider([]);
  words.forEach((w) => consider([w]));
  words.forEach((w, i) => words.slice(i + 1).forEach((v) => consider([w, v])));
  return [...found.values()].sort((a, b) => a.lifted - b.lifted).slice(0, MOST_TRIES).map((k) => k.board);
}

/**
 * A solver for `letters` that keeps as much of `board` (a solved snapshot, or null) as it can.
 * snapshot() also has `fresh`, the places of the tiles that weren't there before, and `kept`,
 * whether any of the old grid is being kept.
 */
function createPeelSolver(dict, letters, blacklist, board) {
  const banned = new Set(blacklist);
  const isWord = (w) => { const node = dict.find(w); return node > 0 && !!dict.end[node] && !banned.has(w); };
  const seeds = board ? boardsToKeep(board, letters, isWord) : [];
  let at = -1, solver, limit, before = 0;

  function next() {
    if (solver) before += solver.steps;
    at++;
    const seed = seeds[at];
    solver = createSolver(dict, letters, blacklist, seed ? { board: seed } : undefined);
    limit = !seed ? Infinity : at ? TRY_STEPS : KEEP_STEPS;
  }
  next();

  return {
    step() {
      const result = solver.step();
      if (at >= seeds.length) return result;
      if (result === STEP_SOLVED) return result;
      if (result === STEP_NO_SOLUTION || solver.steps >= limit) next();
      return STEP_CONTINUE;
    },
    snapshot() {
      const snap = solver.snapshot(), kept = at < seeds.length;
      // Where the snapshot's corner is on the old board.
      const fresh = !kept ? [] : snap.cells.flatMap((c, i) => {
        const r = Math.floor(i / snap.cols) + snap.top, col = (i % snap.cols) + snap.left;
        const old = r >= 0 && r < board.rows && col >= 0 && col < board.cols ? board.cells[r * board.cols + col] : " ";
        return c !== " " && c !== old ? [i] : [];
      });
      return { ...snap, kept, fresh };
    },
    get steps() {
      return before + solver.steps;
    },
  };
}

if (typeof module !== "undefined") module.exports = { createPeelSolver, boardWords, goodBoard, boardsToKeep };
