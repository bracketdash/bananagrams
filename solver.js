"use strict";

/*
 * Bananagrams solver engine (no DOM access).
 *
 * The dictionary is the shared word list read into typed arrays (a "first
 * child / next sibling" trie) by AnnaGram.compileTrie(packed, { parents: true }),
 * so no intermediate JSON and no per-node JS objects are created.
 *
 * The search is the same depth-first, backtracking tree search as before:
 *   - the root tries every word that can be made from the tiles, laid out
 *     horizontally;
 *   - every other board state generates its candidate moves by scanning each
 *     row (top to bottom) and then each column (left to right) for words that
 *     can be made from the tray plus one tile already in that row/column,
 *     placed at the first spot in that row/column where they fit;
 *   - candidates are tried in order of how compact they keep the board;
 *   - when a branch runs out of candidates, the solver backs up a level;
 *   - if all of that finds nothing, a second, wider pass runs before giving up:
 *     words may cross any number of tiles in their row/column and go in any
 *     spot there, which a few tightly packed boards need.
 *
 * With options.board (a snapshot), the search starts from that board instead of
 * an empty one and only ever adds to it: peel.js uses that to keep your grid.
 *
 * options.first (a letter) has it start with a word that uses that letter.
 *
 * The search advances one move per call to step(), so the UI can show it as
 * it goes.
 */

const STEP_CONTINUE = 0;
const STEP_SOLVED = 1;
const STEP_NO_SOLUTION = 2;

function createSolver(dict, letters, blacklist, options) {
  const memoBits = (options && options.memoBits) || 18;
  const useMemo = !(options && options.memo === false);
  // The shared trie names its arrays child / next / end; this search calls them firstChild / nextSibling.
  const { child: firstChild, next: nextSibling, parent, letter, depth, mask, step: child } = dict;

  // Word flags for this solve: dictionary words minus the blacklist.
  const ok = dict.end.slice();
  for (const word of blacklist) {
    const node = dict.find(word);
    if (node > 0) ok[node] = 0;
  }

  const tileCount = letters.length;
  const tray = new Int32Array(26);
  for (let i = 0; i < tileCount; i++) tray[letters.charCodeAt(i) - 97]++;
  let trayTotal = tileCount;
  const boardLetters = new Int32Array(26);

  // The board lives in a fixed square grid that is big enough for any board
  // these tiles can make (plus room to look past the edges). Cells hold
  // letter + 1, or 0 when empty.
  const margin = dict.maxDepth + 2;
  const C = tileCount + margin;
  const W = 2 * C + 1;
  const grid = new Uint8Array(W * W);
  let minR = C, maxR = C - 1, minC = C, maxC = C - 1; // empty box

  // ---- move storage ------------------------------------------------------
  // Each move is 2 ints: word node, start cell + (vertical ? 1 : 0) << 30.
  let pool = new Int32Array(1 << 16);
  let poolTop = 0;
  function ensurePool(extra) {
    if (poolTop + extra <= pool.length) return;
    let size = pool.length * 2;
    while (size < poolTop + extra) size *= 2;
    const next = new Int32Array(size);
    next.set(pool.subarray(0, poolTop));
    pool = next;
  }

  // Search stack. Frame d = board state at depth d.
  const maxFrames = tileCount + 2;
  const fStart = new Int32Array(maxFrames);
  const fEnd = new Int32Array(maxFrames);
  const fCursor = new Int32Array(maxFrames);
  const fUndo = new Int32Array(maxFrames); // undo stack top before the move that made this frame
  const fBox = new Int32Array(maxFrames * 4);
  let top = -1;

  const undo = new Int32Array(tileCount + 1); // newly placed cells
  let undoTop = 0;

  // ---- visited boards (transposition table) ------------------------------
  // A board that was already fully explored can't lead anywhere new, so it is
  // skipped. Keys are 64-bit hashes of the board (position-independent).
  let hashBits = 14;
  let hashKeys = new Int32Array(2 << hashBits);
  let hashSize = 0;
  function hashInsert(keys, bits, h1, h2) {
    const m = (1 << bits) - 1;
    let i = h2 & m;
    for (;;) {
      const k = keys[i * 2];
      if (k === 0) {
        keys[i * 2] = h1;
        keys[i * 2 + 1] = h2;
        return true;
      }
      if (k === h1 && keys[i * 2 + 1] === h2) return false;
      i = (i + 1) & m;
    }
  }
  function visit(h1, h2) {
    if (h1 === 0) h1 = 1;
    if (hashSize * 2 >= 1 << hashBits) {
      if (hashBits >= memoBits) {
        // Full: forget everything and start over. Recently seen boards are
        // the ones most likely to come up again, so this costs little.
        hashKeys.fill(0);
        hashSize = 0;
      } else {
        const bits = hashBits + 1;
        const keys = new Int32Array(2 << bits);
        for (let i = 0; i < 1 << hashBits; i++) {
          if (hashKeys[i * 2] !== 0) {
            hashInsert(keys, bits, hashKeys[i * 2], hashKeys[i * 2 + 1]);
          }
        }
        hashBits = bits;
        hashKeys = keys;
      }
    }
    const added = hashInsert(hashKeys, hashBits, h1, h2);
    if (added) hashSize++;
    return !added;
  }
  function fmix(h) {
    h ^= h >>> 16;
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    return h ^ (h >>> 16);
  }
  function boardSeen() {
    let h1 = 0x811c9dc5 ^ (maxR - minR);
    let h2 = 0x6a09e667 ^ ((maxC - minC) << 8);
    for (let r = minR; r <= maxR; r++) {
      const row = r * W;
      for (let c = minC; c <= maxC; c++) {
        const v = grid[row + c];
        h1 = Math.imul(h1 ^ v, 0x01000193);
        h2 = Math.imul(h2 + v + 1, 0x9e3779b1);
        h2 ^= h2 >>> 15;
      }
    }
    return visit(fmix(h1), fmix(h2 ^ h1));
  }

  // ---- candidate generation ----------------------------------------------
  // Words makeable from the tray plus at most one extra letter (the "joker")
  // that is already on the board. Collected once per board state in
  // dictionary order, then matched against each row and column.
  let wNode = new Int32Array(4096);
  let wJoker = new Int8Array(4096);
  let wOff = new Int32Array(4096);
  let wBuf = new Uint8Array(4096 * 8);
  let wCount = 0;
  let wBufTop = 0;
  const path = new Uint8Array(64);
  let jokerMask = 0;
  let wide = false; // the second pass: any number of board letters, any spot in the line

  function growWords() {
    const size = wNode.length * 2;
    const n = new Int32Array(size); n.set(wNode); wNode = n;
    const j = new Int8Array(size); j.set(wJoker); wJoker = j;
    const o = new Int32Array(size); o.set(wOff); wOff = o;
  }

  function collect(node, joker, d) {
    for (let ch = firstChild[node]; ch >= 0; ch = nextSibling[ch]) {
      const L = letter[ch];
      let j = joker;
      const fromTray = tray[L] > 0;
      if (fromTray) tray[L]--;
      else if ((joker < 0 || wide) && (jokerMask >>> L) & 1) j = joker < 0 ? L : joker;
      else continue;
      path[d] = L;
      if (ok[ch]) {
        if (wCount === wNode.length) growWords();
        if (wBufTop + d + 1 > wBuf.length) {
          const b = new Uint8Array(wBuf.length * 2);
          b.set(wBuf);
          wBuf = b;
        }
        wNode[wCount] = ch;
        wJoker[wCount] = j;
        wOff[wCount] = wBufTop;
        for (let k = 0; k <= d; k++) wBuf[wBufTop++] = path[k];
        wCount++;
      }
      collect(ch, j, d + 1);
      if (fromTray) tray[L]++;
    }
  }

  // Candidate list for the current state, before sorting by score.
  let cWord = new Int32Array(1024);
  let cPos = new Int32Array(1024);
  let cScore = new Uint8Array(1024);
  let cCount = 0;
  function addCandidate(node, pos, score) {
    if (cCount === cWord.length) {
      const size = cWord.length * 2;
      const a = new Int32Array(size); a.set(cWord); cWord = a;
      const b = new Int32Array(size); b.set(cPos); cPos = b;
      const s = new Uint8Array(size); s.set(cScore); cScore = s;
    }
    cWord[cCount] = node;
    cPos[cCount] = pos;
    cScore[cCount] = score;
    cCount++;
  }

  const rank = new Int32Array(26);
  let order = new Int32Array(4096);
  const groupCount = new Int32Array(27);
  const need = new Int32Array(26);
  const buckets = new Int32Array(9);

  // Is the line through `p` (perpendicular to the word, step `ps`) still a
  // word once letter L is placed at p?
  function crossOk(p, ps, L) {
    if (grid[p - ps] === 0 && grid[p + ps] === 0) return true;
    let q = p;
    while (grid[q - ps] !== 0) q -= ps;
    let node = 0;
    for (;;) {
      const v = q === p ? L : grid[q] - 1;
      node = child(node, v);
      if (node < 0) return false;
      q += ps;
      if (q !== p && grid[q] === 0) break;
    }
    return ok[node] === 1;
  }

  // Scans one row (vertical = false) or column for candidates.
  // `line` is the row/column index; positions along it run from lo to hi.
  function scanLine(vertical, line, lo, hi) {
    const stride = vertical ? W : 1;
    const ps = vertical ? 1 : W;
    const base = vertical ? line : line * W;

    let first = -1, last = -1, stripMask = 0, ranks = 0;
    rank.fill(-1);
    for (let i = lo; i <= hi; i++) {
      const v = grid[base + i * stride];
      if (v === 0) continue;
      if (first < 0) first = i;
      last = i;
      const L = v - 1;
      stripMask |= 1 << L;
      if (rank[L] < 0) rank[L] = ranks++;
    }
    if (first < 0) return;

    // Order: words that need no board letter (or the first letter in the
    // line) first, then words that need the next new letter, and so on;
    // dictionary order within each group.
    groupCount.fill(0, 0, ranks + 1);
    if (order.length < wCount) order = new Int32Array(wNode.length);
    for (let w = 0; w < wCount; w++) {
      if ((mask[wNode[w]] & stripMask) === 0) continue;
      const j = wJoker[w];
      const g = j < 0 ? 0 : rank[j];
      if (g < 0) continue;
      groupCount[g + 1]++;
    }
    for (let g = 1; g <= ranks; g++) groupCount[g] += groupCount[g - 1];
    let total = 0;
    for (let w = 0; w < wCount; w++) {
      if ((mask[wNode[w]] & stripMask) === 0) continue;
      const j = wJoker[w];
      const g = j < 0 ? 0 : rank[j];
      if (g < 0) continue;
      order[groupCount[g]++] = w;
      total++;
    }

    const rows = maxR - minR + 1;
    const cols = maxC - minC + 1;
    const lineRel = vertical ? line - minC : line - minR;
    const lineSize = vertical ? cols : rows;
    const alongMin = vertical ? minR : minC;
    const alongSize = vertical ? rows : cols;

    for (let o = 0; o < total; o++) {
      const w = order[o];
      const node = wNode[w];
      const len = depth[node];
      const off = wOff[w];
      // Leftmost (topmost) spot where the word crosses at least one tile in
      // this line, matches every tile it covers, doesn't run into other
      // tiles at either end, adds at least one tile from the tray and leaves
      // every word it touches valid.
      for (let s = first - len + 1; s <= last; s++) {
        if (grid[base + (s - 1) * stride] !== 0) continue;
        if (grid[base + (s + len) * stride] !== 0) continue;
        let overlap = 0;
        let fits = true;
        let k = 0;
        for (; k < len; k++) {
          const v = grid[base + (s + k) * stride];
          const L = wBuf[off + k];
          if (v !== 0) {
            if (v - 1 !== L) { fits = false; break; }
            overlap++;
          } else if (++need[L] > tray[L]) {
            fits = false;
            k++;
            break;
          }
        }
        for (let kk = 0; kk < k; kk++) {
          if (grid[base + (s + kk) * stride] === 0) need[wBuf[off + kk]]--;
        }
        if (!fits || overlap === 0 || overlap === len) continue;
        let crossesOk = true;
        for (k = 0; k < len; k++) {
          const p = base + (s + k) * stride;
          if (grid[p] === 0 && !crossOk(p, ps, wBuf[off + k])) {
            crossesOk = false;
            break;
          }
        }
        if (!crossesOk) continue;

        // Score: lower = keeps the board more compact = tried first.
        const startRel = s - alongMin;
        let score = 7;
        if (lineRel > 0 && lineRel < lineSize) score -= 1;
        if (startRel > 0 && startRel < alongSize) {
          score -= startRel + len < alongSize ? 3 : 1;
        }
        addCandidate(node, (base + s * stride) | (vertical ? 1 << 30 : 0), score);
        if (!wide) break;
      }
    }
  }

  // Generates the current board's moves into the pool; returns how many.
  function generateMoves() {
    jokerMask = 0;
    for (let L = 0; L < 26; L++) if (boardLetters[L] > 0) jokerMask |= 1 << L;
    wCount = 0;
    wBufTop = 0;
    collect(0, -1, 0);
    cCount = 0;
    for (let r = minR; r <= maxR; r++) scanLine(false, r, minC, maxC);
    for (let c = minC; c <= maxC; c++) scanLine(true, c, minR, maxR);
    if (cCount === 0) return 0;
    // Stable counting sort by score into the pool.
    ensurePool(cCount * 2);
    buckets.fill(0);
    for (let i = 0; i < cCount; i++) buckets[cScore[i] + 1]++;
    for (let b = 1; b < 9; b++) buckets[b] += buckets[b - 1];
    for (let i = 0; i < cCount; i++) {
      const at = poolTop + buckets[cScore[i]]++ * 2;
      pool[at] = cWord[i];
      pool[at + 1] = cPos[i];
    }
    return cCount;
  }

  // Root moves: every makeable word, laid out across the middle of the grid.
  // Same order as before: depth-first through the dictionary, trying letters
  // in the order they appear in what's left of the tiles.
  function generateRootMoves() {
    const positions = [];
    for (let L = 0; L < 26; L++) positions.push([]);
    for (let i = 0; i < tileCount; i++) {
      positions[letters.charCodeAt(i) - 97].push(i);
    }
    const used = new Int32Array(26);
    const start = C * W + C;
    let n = 0;
    const walk = (node) => {
      const avail = [];
      for (let L = 0; L < 26; L++) {
        if (used[L] < positions[L].length) avail.push(L);
      }
      avail.sort((a, b) => positions[a][used[a]] - positions[b][used[b]]);
      for (const L of avail) {
        const ch = child(node, L);
        if (ch < 0) continue;
        used[L]++;
        if (ok[ch]) {
          ensurePool(2);
          pool[poolTop + n * 2] = ch;
          pool[poolTop + n * 2 + 1] = start;
          n++;
        }
        walk(ch);
        used[L]--;
      }
    };
    walk(0);
    return n;
  }

  function pushFrame(count) {
    top++;
    fStart[top] = poolTop;
    fEnd[top] = poolTop + count * 2;
    fCursor[top] = poolTop;
    poolTop += count * 2;
  }

  function saveBox(f) {
    fBox[f * 4] = minR;
    fBox[f * 4 + 1] = maxR;
    fBox[f * 4 + 2] = minC;
    fBox[f * 4 + 3] = maxC;
  }
  function restoreBox(f) {
    minR = fBox[f * 4];
    maxR = fBox[f * 4 + 1];
    minC = fBox[f * 4 + 2];
    maxC = fBox[f * 4 + 3];
  }

  // Places a move on the board (box saved in slot f).
  function apply(node, pos, f) {
    const vertical = (pos & (1 << 30)) !== 0;
    const startCell = pos & ~(1 << 30);
    const stride = vertical ? W : 1;
    const len = depth[node];
    saveBox(f);
    fUndo[f] = undoTop;
    let p = startCell + (len - 1) * stride;
    for (let n = node; n > 0; n = parent[n], p -= stride) {
      if (grid[p] === 0) {
        const L = letter[n];
        grid[p] = L + 1;
        tray[L]--;
        boardLetters[L]++;
        trayTotal--;
        undo[undoTop++] = p;
      }
    }
    const endCell = startCell + (len - 1) * stride;
    const r0 = (startCell / W) | 0, c0 = startCell - r0 * W;
    const r1 = (endCell / W) | 0, c1 = endCell - r1 * W;
    if (minR > maxR) {
      minR = r0; maxR = r1; minC = c0; maxC = c1;
    } else {
      if (r0 < minR) minR = r0;
      if (r1 > maxR) maxR = r1;
      if (c0 < minC) minC = c0;
      if (c1 > maxC) maxC = c1;
    }
  }

  function revert(f) {
    const stop = fUndo[f];
    while (undoTop > stop) {
      const p = undo[--undoTop];
      const L = grid[p] - 1;
      grid[p] = 0;
      tray[L]++;
      boardLetters[L]--;
      trayTotal++;
    }
    restoreBox(f);
  }

  let done = false;
  let steps = 0;

  // The board to build on, if there is one, set down around the middle of the grid.
  const seed = (options && options.board) || null;
  const seedR = seed ? C - (seed.rows >> 1) : C;
  const seedC = seed ? C - (seed.cols >> 1) : C;
  if (seed) {
    minR = minC = W;
    maxR = maxC = -1;
    seed.cells.forEach((cell, i) => {
      if (cell === " ") return;
      const r = seedR + Math.floor(i / seed.cols), c = seedC + (i % seed.cols), L = cell.charCodeAt(0) - 97;
      grid[r * W + c] = L + 1;
      tray[L]--;
      boardLetters[L]++;
      trayTotal--;
      minR = Math.min(minR, r);
      maxR = Math.max(maxR, r);
      minC = Math.min(minC, c);
      maxC = Math.max(maxC, c);
    });
    if (trayTotal === 0) done = STEP_SOLVED;
    else pushFrame(startMoves());
  } else if (tileCount > 0) {
    const n = generateRootMoves();
    if (n > 0) pushFrame(n);
  }

  // The first moves on a board to build on: with options.first (a letter), only the ones that use it. A Q
  // left until last has nowhere to go.
  function startMoves() {
    const count = generateMoves();
    if (!options.first) return count;
    const bit = 1 << (options.first.charCodeAt(0) - 97);
    let n = 0;
    for (let i = 0; i < count; i++) {
      const node = pool[poolTop + i * 2];
      if ((mask[node] & bit) === 0) continue;
      pool[poolTop + n * 2] = node;
      pool[poolTop + n * 2 + 1] = pool[poolTop + i * 2 + 1];
      n++;
    }
    return n;
  }

  // Nothing left to try: start again with the wider pass, or give up after it.
  function startOver() {
    if (wide || (steps === 1 && !seed)) {
      done = STEP_NO_SOLUTION; // (both passes are done, or there was no word to start from)
      return done;
    }
    wide = true;
    hashKeys.fill(0);
    hashSize = 0;
    poolTop = 0;
    pushFrame(seed ? startMoves() : generateRootMoves());
    return STEP_CONTINUE;
  }

  // Advances the search by one move. Returns STEP_CONTINUE, STEP_SOLVED or
  // STEP_NO_SOLUTION.
  function step() {
    if (done) return done;
    steps++;
    if (top < 0) return startOver();
    const f = top;
    if (fCursor[f] >= fEnd[f]) {
      // Branch exhausted: back up.
      poolTop = fStart[f];
      top--;
      if (top < 0) return startOver();
      revert(top + 1);
      return STEP_CONTINUE;
    }
    const at = fCursor[f];
    fCursor[f] = at + 2;
    const slot = f + 1;
    apply(pool[at], pool[at + 1], slot);
    if (trayTotal === 0) {
      done = STEP_SOLVED;
      return done;
    }
    if (useMemo && boardSeen()) {
      revert(slot);
      return STEP_CONTINUE;
    }
    const count = generateMoves();
    if (count === 0) {
      revert(slot);
      return STEP_CONTINUE;
    }
    pushFrame(count);
    return STEP_CONTINUE;
  }

  // Current board as rows of characters (" " for empty) plus the tray.
  function snapshot() {
    let rows, cols;
    const cells = [];
    if (minR > maxR) {
      rows = 1;
      cols = 0;
    } else {
      rows = maxR - minR + 1;
      cols = maxC - minC + 1;
      for (let r = minR; r <= maxR; r++) {
        for (let c = minC; c <= maxC; c++) {
          const v = grid[r * W + c];
          cells.push(v === 0 ? " " : String.fromCharCode(96 + v));
        }
      }
    }
    // Tray in the original order, minus the tiles on the board.
    const skip = new Int32Array(26);
    for (let L = 0; L < 26; L++) skip[L] = boardLetters[L];
    let trayStr = "";
    for (let i = 0; i < tileCount; i++) {
      const L = letters.charCodeAt(i) - 97;
      if (skip[L] > 0) skip[L]--;
      else trayStr += letters[i];
    }
    // `top` and `left` say where its corner is, counting from the corner of the board it was built on.
    return { rows, cols, cells, tray: trayStr, top: minR - seedR, left: minC - seedC };
  }

  return {
    step,
    snapshot,
    get steps() {
      return steps;
    },
    get visited() {
      return hashSize;
    },
  };
}

if (typeof module !== "undefined") {
  module.exports = {
    createSolver,
    STEP_CONTINUE,
    STEP_SOLVED,
    STEP_NO_SOLUTION,
  };
}
