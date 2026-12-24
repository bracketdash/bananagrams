// Bananagrams: keeping your grid after a peel or a dump.
// Run from the app's folder: npm test, or node tests/peel.test.js
const W = require("anna-gram");
require("../bananagrams.js"); // the list ships in this folder
const R = require("playset/utils").random;
const P = require("../peel.js");
const problems = require("./rules.js");
const { check, eq, section, done } = require("./check.js").suite();

const DICT = W.compileTrie(W.packed("bananagrams"), { parents: true });
const BAG = Object.entries({ a: 13, b: 3, c: 3, d: 6, e: 18, f: 3, g: 4, h: 3, i: 12, j: 2, k: 2, l: 5, m: 3,
  n: 8, o: 11, p: 3, q: 2, r: 9, s: 6, t: 9, u: 6, v: 3, w: 3, x: 2, y: 3, z: 2 }).map(([l, n]) => l.repeat(n)).join("");

function solve(tiles, board, blacklist = [""], limit = 3e5) {
  const solver = P.createPeelSolver(DICT, tiles, blacklist, board);
  let result = STEP_CONTINUE;
  while (result === STEP_CONTINUE && solver.steps < limit) result = solver.step();
  return { solved: result === STEP_SOLVED, board: solver.snapshot(), steps: solver.steps };
}
const count = (board) => board.cells.filter((c) => c !== " ").length;
/** How many tiles of the old board are in the same place on the new one, found by trying every way to line them up. */
function overlap(old, now) {
  let best = 0;
  for (let dr = -old.rows; dr <= now.rows; dr++) for (let dc = -old.cols; dc <= now.cols; dc++) {
    let n = 0;
    old.cells.forEach((c, i) => {
      const r = Math.floor(i / old.cols) + dr, col = (i % old.cols) + dc;
      if (c !== " " && r >= 0 && r < now.rows && col >= 0 && col < now.cols && now.cells[r * now.cols + col] === c) n++;
    });
    best = Math.max(best, n);
  }
  return best;
}

section("Whole hands, a peel at a time", () => {
  let peels = 0, still = 0, few = 0, rebuilt = 0, most = 0;
  const bad = [];
  for (let game = 0; game < 12; game++) {
    const bag = R.shuffle([...BAG], R.seeded(`peel ${game}`));
    let tiles = bag.slice(0, 15).join(""), got = solve(tiles, null);
    for (let k = 15; k < 40; k++) {
      const before = got.solved ? got.board : null;
      tiles += bag[k];
      got = solve(tiles, before);
      most = Math.max(most, got.steps);
      if (!got.solved) continue;
      const wrong = problems(got.board, tiles);
      if (wrong) bad.push(`${tiles}: ${wrong}`);
      if (!before) continue;
      peels++;
      const { kept, fresh } = got.board, old = count(before);
      if (!kept) { rebuilt++; continue; }
      if (overlap(before, got.board) < count(got.board) - fresh.length) bad.push(`${tiles}: says it kept more than it did`);
      if (fresh.length === tiles.length - old) still++;
      else few++;
    }
  }
  eq("every grid follows the rules, and the tiles that stayed are where they were", bad, []);
  check("about half of peels leave the grid alone", still > peels * 0.45, `${still} of ${peels}`);
  check("and few need a new grid", rebuilt < peels * 0.1, `${rebuilt} of ${peels}`);
  console.log(`  ${peels} peels: ${still} stayed put, ${few} moved some tiles, ${rebuilt} started over; ${most} steps at most`);
});

section("The whole bag, all 144 tiles", () => {
  // As the page plays it: a peel after each grid, and a dump when the tiles won't fit.
  const rand = R.seeded("whole bag"), bad = [];
  let bag = R.shuffle([...BAG], rand), hand = bag.splice(0, 21).join(""), board = null, dumps = 0;
  for (;;) {
    const got = solve(hand, board, [""], bag.length < 3 ? 1e6 : 60000);
    if (got.solved) {
      const wrong = problems(got.board, hand);
      if (wrong) bad.push(wrong);
      board = got.board;
      if (!bag.length) break;
      hand += bag.pop();
    } else {
      if (bag.length < 3) break;
      const out = P.hardest(board ? P.looseLetters(board, hand) : hand);
      hand = hand.replace(out, "") + bag.splice(-3).join("");
      bag = R.shuffle([...bag, out], rand);
      dumps++;
    }
  }
  eq("every grid on the way follows the rules", bad, []);
  eq("and it ends with every tile in one grid", [hand.length, bag.length, count(board)], [144, 0, 144]);
  console.log(`  ${dumps} dumps`);
});

section("Loose letters", () => {
  const board = { rows: 1, cols: 3, cells: ["c", "a", "t"] };
  eq("the ones not on the board", P.looseLetters(board, "tacqat"), "qat");
  eq("and the hardest of them", [P.hardest("qat"), P.hardest("eats"), P.hardest("")], ["q", "s", ""]);
});

section("Dumps, and other changes", () => {
  const first = solve("thesewordsarefun", null);
  check("a new hand has nothing to keep", first.solved && !first.board.kept && !first.board.fresh.length);
  const same = solve("thesewordsarefun", first.board);
  eq("the same tiles: the same grid, at once", [same.solved, same.board.cells, same.board.fresh, same.steps], [true, first.board.cells, [], 0]);
  const dump = solve("thesewordsareun" + "ate", first.board); // the F goes back, for three more
  eq("a dump follows the rules", [dump.solved, problems(dump.board, "thesewordsareunate")], [true, ""]);
  check("and keeps some of the grid", dump.board.kept && dump.board.fresh.length < 14, dump.board.fresh.length);
  const word = P.boardWords(first.board)[0].word;
  const banned = solve("thesewordsarefun", first.board, [word]);
  check(`banning ${word.toUpperCase()} takes it off the grid`, !banned.solved || problems(banned.board, "thesewordsarefun", new Set([word])) === "");
  const other = solve("bananagrams", first.board);
  eq("a different hand gets its own grid", [other.solved, problems(other.board, "bananagrams"), other.board.kept], [true, "", false]);
});

done();
