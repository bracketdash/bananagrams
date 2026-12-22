// Bananagrams: every board the solver finishes must follow the rules, and
// "no possible solution" must be right. Run from the app's folder:
// npm test, or node tests/solver.test.js
const W = require("playset-words");
require("../bananagrams.js"); // the list ships in this folder
const R = require("playset/utils").random;
const S = require("../solver.js");
const { check, eq, section, done } = require("./check.js").suite();

const DICT = W.compileTrie(W.packed("bananagrams"), { parents: true });
const WORDS = new Set(W.list("bananagrams"));
const LETTERS = "abcdefghijklmnopqrstuvwxyz";
// The 144 tiles in a Bananagrams bag.
const BAG = Object.entries({ a: 13, b: 3, c: 3, d: 6, e: 18, f: 3, g: 4, h: 3, i: 12, j: 2, k: 2, l: 5, m: 3,
  n: 8, o: 11, p: 3, q: 2, r: 9, s: 6, t: 9, u: 6, v: 3, w: 3, x: 2, y: 3, z: 2 }).map(([l, n]) => l.repeat(n)).join("");

/** Run the solver to the end (or `limit` steps). */
function solve(tiles, blacklist = [""], options, limit = 3e6) {
  const solver = S.createSolver(DICT, tiles, blacklist, options);
  let result = S.STEP_CONTINUE;
  while (result === S.STEP_CONTINUE && solver.steps < limit) result = solver.step();
  return { result, board: solver.snapshot(), steps: solver.steps };
}

/** What's wrong with a finished board, or "" if nothing: every tile used once, every run a word, all joined up. */
function problems({ rows, cols, cells, tray }, tiles, banned = new Set()) {
  if (tray !== "") return `tiles left over: ${tray}`;
  const on = cells.filter((c) => c !== " ").sort().join("");
  if (on !== [...tiles].sort().join("")) return `the board's letters ${on} aren't the tiles`;
  const at = (r, c) => (r >= 0 && c >= 0 && r < rows && c < cols ? cells[r * cols + c] : " ");
  const runs = [];
  for (let r = 0; r < rows; r++) runs.push(...Array.from({ length: cols }, (_, c) => at(r, c)).join("").split(" "));
  for (let c = 0; c < cols; c++) runs.push(...Array.from({ length: rows }, (_, r) => at(r, c)).join("").split(" "));
  for (const run of runs) {
    if (run.length < 2) continue;
    if (!WORDS.has(run)) return `${run} isn't a word`;
    if (banned.has(run)) return `${run} is on the blacklist`;
  }
  // Every tile joined to the first, across and down.
  const filled = cells.map((c, i) => (c !== " " ? i : -1)).filter((i) => i >= 0);
  const seen = new Set([filled[0]]), todo = [filled[0]];
  while (todo.length) {
    const i = todo.pop(), r = Math.floor(i / cols), c = i % cols;
    for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const j = (r + dr) * cols + c + dc;
      if (at(r + dr, c + dc) !== " " && !seen.has(j)) { seen.add(j); todo.push(j); }
    }
  }
  if (seen.size !== filled.length) return "the board is in pieces";
  // A tile alone in its row and column would be a one-letter "word".
  if (tiles.length > 1 && filled.some((i) => {
    const r = Math.floor(i / cols), c = i % cols;
    return at(r - 1, c) === " " && at(r + 1, c) === " " && at(r, c - 1) === " " && at(r, c + 1) === " ";
  })) return "a tile touches nothing";
  return "";
}

section("Two and three tiles: worked out by hand, every hand", () => {
  // Two tiles fit only as a word. Three fit as a word, or as an L: one tile
  // making a two-letter word with each of the others (corners don't touch).
  const two = (a, b) => WORDS.has(a + b) || WORDS.has(b + a);
  let wrong = [], solvedOk = true, hands = 0;
  for (let i = 0; i < 26; i++) {
    for (let j = i; j < 26; j++) {
      const t = LETTERS[i] + LETTERS[j], got = solve(t);
      hands++;
      if ((got.result === S.STEP_SOLVED) !== two(t[0], t[1])) wrong.push(t);
      if (got.result === S.STEP_SOLVED && problems(got.board, t)) solvedOk = false;
      for (let k = j; k < 26; k++) {
        const u = t + LETTERS[k], [a, b, c] = u, res = solve(u);
        hands++;
        const word = [a + b + c, a + c + b, b + a + c, b + c + a, c + a + b, c + b + a].some((w) => WORDS.has(w));
        const ell = (two(a, b) && two(a, c)) || (two(b, a) && two(b, c)) || (two(c, a) && two(c, b));
        if ((res.result === S.STEP_SOLVED) !== (word || ell)) wrong.push(u);
        if (res.result === S.STEP_SOLVED && problems(res.board, u)) solvedOk = false;
      }
    }
  }
  eq(`solved exactly when it can be (${hands} hands)`, wrong, []);
  check("and every one it solved follows the rules", solvedOk);
});

section("Hands from a real bag", () => {
  // Some hands (most with a Q) take millions of steps to settle; on the page
  // you can stop those with Escape. Here each hand gets 300,000 steps.
  const rng = R.seeded(2024);
  let finished = 0, solved = 0, bad = [];
  for (let n = 4; n <= 30; n++) {
    for (let k = 0; k < 3; k++) {
      const tiles = R.shuffle([...BAG], rng).slice(0, n).join("");
      const got = solve(tiles, [""], undefined, 3e5);
      if (got.result !== S.STEP_CONTINUE) finished++;
      if (got.result === S.STEP_SOLVED) {
        solved++;
        const p = problems(got.board, tiles);
        if (p) bad.push(`${tiles}: ${p}`);
      }
    }
  }
  check("most hands of 4 to 30 tiles finish in 300,000 steps", finished >= 65, `${finished} of 81 finished`);
  check("and most can be played", solved >= 50, `${solved} of 81 solved`);
  eq("every board it finished follows the rules", bad, []);
});

section("Known hands", () => {
  const these = solve("thesewordsarefun");
  eq("THESEWORDSAREFUN is solved", these.result, S.STEP_SOLVED);
  eq("with every tile on a good board", problems(these.board, "thesewordsarefun"), "");
  eq("BANANAGRAMS is solved", solve("bananagrams").result, S.STEP_SOLVED);
  eq("one word's tiles: CAT", solve("cat").result, S.STEP_SOLVED);
  eq("QQQQ has no solution", solve("qqqq").result, S.STEP_NO_SOLUTION);
  // Each of these needs a word that crosses two or more tiles already down.
  for (const tight of ["gkbipedd", "aeffrjxo", "egzkyidt"]) {
    const got = solve(tight);
    eq(`${tight.toUpperCase()}, a tight fit, is solved`, [got.result, problems(got.board, tight)], [S.STEP_SOLVED, ""]);
  }
  eq("nor do five vowels", solve("aeiou").result, S.STEP_NO_SOLUTION);
  eq("a single tile can't make a word", solve("a").result, S.STEP_NO_SOLUTION);
  const none = S.createSolver(DICT, "", [""]).snapshot();
  eq("no tiles: an empty board and tray", [none.cells.length, none.tray], [0, ""]);
});

section("The blacklist", () => {
  eq("CAT with its words banned has no solution", solve("cat", ["cat", "act", "ta", "at"]).result, S.STEP_NO_SOLUTION);
  // Ban every word the first answer used, and solve again: the new answer
  // must follow the rules without any of them.
  const first = solve("doghouse");
  const { rows, cols, cells } = first.board;
  const used = new Set();
  const add = (line) => line.split(" ").forEach((w) => w.length > 1 && used.add(w));
  for (let r = 0; r < rows; r++) add(cells.slice(r * cols, r * cols + cols).join(""));
  for (let c = 0; c < cols; c++) add(Array.from({ length: rows }, (_, r) => cells[r * cols + c]).join(""));
  const again = solve("doghouse", [...used]);
  eq("DOGHOUSE without the words it used first is still solved", again.result, S.STEP_SOLVED);
  eq("with none of those words", problems(again.board, "doghouse", used), "");
  eq("banning words it doesn't know changes nothing", solve("thesewordsarefun", ["zzzz", "qqq"]).board, solve("thesewordsarefun").board);
  const noThe = solve("thesewordsarefun", ["the"]);
  eq("banning THE: no THE on the board", noThe.result === S.STEP_SOLVED ? problems(noThe.board, "thesewordsarefun", new Set(["the"])) : "", "");
});

section("While it searches", () => {
  const tiles = "ziairieatsutzrsuagiicecoswodjd";
  const solver = S.createSolver(DICT, tiles, [""]);
  let result = S.STEP_CONTINUE, steady = true, n = 0;
  while (result === S.STEP_CONTINUE && n < 5000) {
    result = solver.step();
    n++;
    const { cells, tray } = solver.snapshot();
    const all = (cells.join("").replaceAll(" ", "") + tray).split("").sort().join("");
    if (all !== [...tiles].sort().join("")) steady = false;
  }
  check("the board plus the tray is always the hand", steady);
  eq("it counts its steps", solver.steps, n);
  eq("the same hand gives the same board every time", solve("alnawernocivgnhiuzafe").board, solve("alnawernocivgnhiuzafe").board);
  const plain = solve("pimgfsdfler", [""], { memo: false });
  eq("remembering positions only saves time: same answer without it", plain.board, solve("pimgfsdfler").board);
});

done();
