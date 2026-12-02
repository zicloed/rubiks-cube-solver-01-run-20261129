// CubeForge — a Rubik's Cube solver for make.fun's
// "Build the best Rubik's Cube solver, 29 November 2026" bounty.
//
// One program answers a set of 10 scrambled cubes. Each cube arrives as a
// 54-letter facelet string (Kociemba order, faces U R F D L B) in
// /input/<id>/cube.txt; this program writes a whitespace-separated move
// string to /output/<id>/solution.txt, as short as it can find in the
// half-turn metric, inside one 60-second wall budget for the whole set.
//
// Method: Herbert Kociemba's two-phase algorithm, implemented here from
// the published description of the algorithm. Phase 1 drives the cube
// into the subgroup <U, D, R2, F2, L2, B2> (all corners and edges
// oriented, the four middle-slice edges back in the slice); phase 2
// finishes inside that subgroup. Both phases are iterative-deepening
// searches guided by pruning tables built once at startup by breadth
// first search, and every search step is charged against a fixed node
// budget, never the wall clock, so two runs write the same bytes.
//
// Pure Node 22, no dependencies, no network, no clock reads, no
// environment reads except the input/output directory contract the
// harness documents. Deterministic by construction.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ cube

// Faces: U R F D L B. A move number is face * 3 + power, power 0 a
// clockwise quarter turn as seen looking at the face, 1 a half turn,
// 2 a counter-clockwise quarter turn.
const FACES = 'URFDLB';

// Corners URF UFL ULB UBR DFR DLF DBL DRB; edges UR UF UL UB DR DF DL DB
// FR FL BL BR. A cube is cp/co (8 corners) and ep/eo (12 edges): cp[i]
// is the cubie sitting at corner position i, co[i] its twist (0..2);
// ep[i] the cubie at edge position i, eo[i] its flip (0..1).
// A quarter turn t acts as: newCp[to] = cp[t.cp[to]],
// newCo[to] = (co[t.cp[to]] + t.co[to]) % 3, and likewise for edges.
const TURNS = [
  // U
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // R
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // F
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  // D
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // L
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // B
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// A mutable cube state used only while building tables and parsing.
function freshCube() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

function applyTurn(c, face) {
  const t = TURNS[face];
  const cp = new Array(8);
  const co = new Array(8);
  for (let to = 0; to < 8; to++) {
    const from = t.cp[to];
    cp[to] = c.cp[from];
    co[to] = (c.co[from] + t.co[to]) % 3;
  }
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 12; to++) {
    const from = t.ep[to];
    ep[to] = c.ep[from];
    eo[to] = (c.eo[from] + t.eo[to]) % 2;
  }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
  return c;
}

// Applies move number m (face * 3 + power) to cube c.
function applyMove(c, m) {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyTurn(c, face);
  return c;
}

// ------------------------------------------------------------------ facelets

// Facelet positions of each corner (U/D facelet first) and each edge,
// in the 54-letter string: faces in U R F D L B order, nine facelets
// each, row by row as the face is seen from outside.
const facelet = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [facelet('U', 9), facelet('R', 1), facelet('F', 3)],
  [facelet('U', 7), facelet('F', 1), facelet('L', 3)],
  [facelet('U', 1), facelet('L', 1), facelet('B', 3)],
  [facelet('U', 3), facelet('B', 1), facelet('R', 3)],
  [facelet('D', 3), facelet('F', 9), facelet('R', 7)],
  [facelet('D', 1), facelet('L', 9), facelet('F', 7)],
  [facelet('D', 7), facelet('B', 9), facelet('L', 7)],
  [facelet('D', 9), facelet('R', 9), facelet('B', 7)],
];
const EDGE_FACELET = [
  [facelet('U', 6), facelet('R', 2)], [facelet('U', 8), facelet('F', 2)],
  [facelet('U', 4), facelet('L', 2)], [facelet('U', 2), facelet('B', 2)],
  [facelet('D', 6), facelet('R', 8)], [facelet('D', 2), facelet('F', 8)],
  [facelet('D', 4), facelet('L', 8)], [facelet('D', 8), facelet('B', 8)],
  [facelet('F', 6), facelet('R', 4)], [facelet('F', 4), facelet('L', 6)],
  [facelet('B', 6), facelet('L', 4)], [facelet('B', 4), facelet('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// Parses a 54-letter facelet string into a cube, or null when the
// string names no cube a 3x3x3 can be in.
function cubeFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = freshCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

// Serialises a cube back to its 54-letter facelet string (used by tests).
function cubeToFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) {
      out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
    }
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) {
      out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
    }
  }
  return out.join('');
}

// ------------------------------------------------------------------ coordinates

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const CNK = (n, k) => {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = 0; i < k; i++) s = (s * (n - i)) / (i + 1);
  return s;
};

// Corner twist: base-3 number of co[0..6]; co[7] follows from the sum.
function twistOf(c) {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + c.co[i];
  return v;
}
function twistToCube(v, c) {
  let parity = 0;
  for (let i = 6; i >= 0; i--) {
    c.co[i] = v % 3;
    parity += c.co[i];
    v = (v / 3) | 0;
  }
  c.co[7] = (3 - (parity % 3)) % 3;
}

// Edge flip: base-2 number of eo[0..10]; eo[11] follows from the sum.
function flipOf(c) {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i];
  return v;
}
function flipToCube(v, c) {
  let parity = 0;
  for (let i = 10; i >= 0; i--) {
    c.eo[i] = v % 2;
    parity += c.eo[i];
    v = (v / 2) | 0;
  }
  c.eo[11] = (2 - (parity % 2)) % 2;
}

// Middle-slice coordinate: which 4 of the 12 edge positions hold the
// FR/FL/BL/BR edges (cubies 8..11). Ranked by combinations so the
// solved cube is 0: index = 494 - (C(p0,1)+C(p1,2)+C(p2,3)+C(p3,4))
// for the sorted slice positions p0 < p1 < p2 < p3.
const SLICE_EDGES = [8, 9, 10, 11];
function sliceOf(c) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) pos.push(i);
  return 494 - (CNK(pos[0], 1) + CNK(pos[1], 2) + CNK(pos[2], 3) + CNK(pos[3], 4));
}
function sliceToCube(v, c) {
  let raw = 494 - v;
  const pos = [];
  let need = 4;
  for (let p = 11; p >= 0 && need > 0; p--) {
    if (CNK(p, need) <= raw) {
      raw -= CNK(p, need);
      pos.unshift(p);
      need--;
    }
  }
  // Place the slice edges at `pos` in order, the other edges in order.
  const others = [0, 1, 2, 3, 4, 5, 6, 7];
  let oi = 0;
  let si = 0;
  for (let i = 0; i < 12; i++) {
    if (si < 4 && pos[si] === i) { c.ep[i] = SLICE_EDGES[si]; si++; }
    else { c.ep[i] = others[oi]; oi++; }
  }
}

// Corner permutation: Lehmer (factorial number system) index of cp.
function cornerPermOf(c) {
  let v = 0;
  for (let i = 0; i < 8; i++) {
    let smaller = 0;
    for (let j = i + 1; j < 8; j++) if (c.cp[j] < c.cp[i]) smaller++;
    v += smaller * FACT[7 - i];
  }
  return v;
}
function cornerPermToCube(v, c) {
  const items = [0, 1, 2, 3, 4, 5, 6, 7];
  for (let i = 0; i < 8; i++) {
    const f = FACT[7 - i];
    const k = (v / f) | 0;
    v %= f;
    c.cp[i] = items.splice(k, 1)[0];
  }
}

// Permutation of the 8 U/D edges (cubies 0..7) over edge positions
// 0..7, as a Lehmer index. In phase 2 these edges never leave those
// positions, so this coordinate is closed under phase-2 moves.
function edgePermOf(c) {
  let v = 0;
  for (let i = 0; i < 8; i++) {
    let smaller = 0;
    for (let j = i + 1; j < 8; j++) if (c.ep[j] < c.ep[i]) smaller++;
    v += smaller * FACT[7 - i];
  }
  return v;
}
function edgePermToCube(v, c) {
  const items = [0, 1, 2, 3, 4, 5, 6, 7];
  for (let i = 0; i < 8; i++) {
    const f = FACT[7 - i];
    const k = (v / f) | 0;
    v %= f;
    c.ep[i] = items.splice(k, 1)[0];
  }
  for (let i = 8; i < 12; i++) c.ep[i] = i;
}

// Permutation of the 4 slice edges over slice positions 8..11,
// as a Lehmer index (0..23).
function slicePermOf(c) {
  let v = 0;
  for (let i = 0; i < 4; i++) {
    let smaller = 0;
    for (let j = i + 1; j < 4; j++) if (c.ep[8 + j] < c.ep[8 + i]) smaller++;
    v += smaller * FACT[3 - i];
  }
  return v;
}
function slicePermToCube(v, c) {
  const items = [8, 9, 10, 11];
  for (let i = 0; i < 4; i++) {
    const f = FACT[3 - i];
    const k = (v / f) | 0;
    v %= f;
    c.ep[8 + i] = items.splice(k, 1)[0];
  }
  for (let i = 0; i < 8; i++) c.ep[i] = i;
}

// ------------------------------------------------------------------ move tables

// A move table maps (coordinate, move) -> coordinate after the move.
// Built by taking the coordinate's representative cube, applying the
// move, and reading the coordinate back. Phase-1 tables use all 18
// moves; phase-2 tables use the 10 subgroup moves
// U U2 U' R2 F2 D D2 D' L2 B2 (move numbers 0,1,2,4,7,9,10,11,13,16).
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

function buildMoveTable(size, moves, setFn, getFn) {
  const table = new Int32Array(size * moves.length);
  const c = freshCube();
  for (let v = 0; v < size; v++) {
    // Reset the cube to the solved state, then set only this coordinate.
    c.cp = [0, 1, 2, 3, 4, 5, 6, 7]; c.co = [0, 0, 0, 0, 0, 0, 0, 0];
    c.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]; c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    setFn(v, c);
    for (let mi = 0; mi < moves.length; mi++) {
      const save = { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
      applyMove(c, moves[mi]);
      table[v * moves.length + mi] = getFn(c);
      c.cp = save.cp; c.co = save.co; c.ep = save.ep; c.eo = save.eo;
    }
  }
  return table;
}

// ------------------------------------------------------------------ pruning tables

// Breadth-first distances for a PAIR of coordinates (a, b), indexed
// a * sizeB + b, under the given moves. Pair tables prune far harder
// than the max of the two single tables: the classic example is the
// slice+twist and slice+flip tables of phase 1, without which the
// phase-1 search wanders millions of nodes before reaching the
// subgroup. tableA/tableB are the single-coordinate move tables.
function buildPairPruningTable(sizeA, sizeB, moves, tableA, tableB) {
  const size = sizeA * sizeB;
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 1;
  queue[0] = 0;
  const mlen = moves.length;
  while (head < tail) {
    const i = queue[head++];
    const d = table[i];
    const a = (i / sizeB) | 0;
    const b = i % sizeB;
    for (let mi = 0; mi < mlen; mi++) {
      const j = tableA[a * mlen + mi] * sizeB + tableB[b * mlen + mi];
      if (table[j] === 255) {
        table[j] = d + 1;
        queue[tail++] = j;
      }
    }
  }
  for (let i = 0; i < size; i++) if (table[i] === 255) table[i] = 0;
  return table;
}

// ------------------------------------------------------------------ tables

const ALL18 = Array.from({ length: 18 }, (_, m) => m);
const MOVE2_INDEX = new Int8Array(18).fill(-1);
for (let i = 0; i < MOVES2.length; i++) MOVE2_INDEX[MOVES2[i]] = i;

let TABLES = null;

function initTables() {
  if (TABLES) return TABLES;
  const twistMove = buildMoveTable(2187, ALL18, twistToCube, twistOf);
  const flipMove = buildMoveTable(2048, ALL18, flipToCube, flipOf);
  const sliceMove = buildMoveTable(495, ALL18, sliceToCube, sliceOf);
  const cpMove = buildMoveTable(40320, MOVES2, cornerPermToCube, cornerPermOf);
  const epMove = buildMoveTable(40320, MOVES2, edgePermToCube, edgePermOf);
  const spMove = buildMoveTable(24, MOVES2, slicePermToCube, slicePermOf);
  // Pair tables: (twist, slice) and (flip, slice) for phase 1,
  // (corner perm, slice perm) and (edge perm, slice perm) for phase 2.
  const pSliceTwist = buildPairPruningTable(2187, 495, ALL18, twistMove, sliceMove);
  const pSliceFlip = buildPairPruningTable(2048, 495, ALL18, flipMove, sliceMove);
  const pCpSlice = buildPairPruningTable(40320, 24, MOVES2, cpMove, spMove);
  const pEpSlice = buildPairPruningTable(40320, 24, MOVES2, epMove, spMove);
  TABLES = { twistMove, flipMove, sliceMove, cpMove, epMove, spMove,
             pSliceTwist, pSliceFlip, pCpSlice, pEpSlice };
  return TABLES;
}

// ------------------------------------------------------------------ search

// Node budget per cube. Charged per recursive call in either phase, so
// a run's work — and therefore its output — depends only on the input
// cubes, never on the clock. Tune for the 60-second wall over 10 cubes.
const NODES_PER_CUBE = 20000000;

// Phase 1 is only explored up to this many moves past its lower bound:
// a longer phase 1 almost never pays for itself in phase 2, and the
// deep levels would eat the whole node budget enumerating subgroup
// paths that cannot beat the best solution already found.
const D1_EXTRA = 6;

const MOVE_NAME = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// Solves one cube. Returns the move numbers of the shortest solution
// found inside the node budget, or null when none was found (the
// caller then falls back to a longer, cheaper search rather than
// leaving the instance unanswered).
function solveCube(cube, nodeBudget, d1Extra = D1_EXTRA) {
  const { twistMove, flipMove, sliceMove, cpMove, epMove, spMove,
          pSliceTwist, pSliceFlip, pCpSlice, pEpSlice } = TABLES;
  const flip0 = flipOf(cube);
  const twist0 = twistOf(cube);
  const slice0 = sliceOf(cube);

  const path = new Int8Array(48);
  let best = null;
  let bestLen = 99;
  let bestD1 = -1;
  let bestD2 = -1;
  let spent = 0;
  let stop = false;

  const dist1 = (flip, twist, slice) =>
    Math.max(pSliceFlip[flip * 495 + slice], pSliceTwist[twist * 495 + slice]);
  const dist2 = (cp, ep, sp) =>
    Math.max(pCpSlice[cp * 24 + sp], pEpSlice[ep * 24 + sp]);

  // A move of face `face` may not follow a move of the same face, nor
  // a move of the opposite face in the reverse order (U then D is
  // allowed, D then U is not; same for R/L and F/B). `last` is 6 when
  // there is no previous move.
  const faceAllowed = (face, last) =>
    face !== last && !(last >= 3 && face === last - 3);

  function phase2(depth, togo, cp, ep, sp, last) {
    if (++spent > nodeBudget) { stop = true; return false; }
    if (togo === 0) return cp === 0 && ep === 0 && sp === 0;
    if (dist2(cp, ep, sp) > togo) return false;
    for (let mi = 0; mi < 10; mi++) {
      const m = MOVES2[mi];
      const face = (m / 3) | 0;
      if (!faceAllowed(face, last)) continue;
      path[depth] = m;
      if (phase2(depth + 1, togo - 1,
                 cpMove[cp * 10 + mi], epMove[ep * 10 + mi], spMove[sp * 10 + mi], face)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    // Replay the phase-1 path on a scratch cube and read the phase-2
    // coordinates from it. (The phase-2 move tables only cover the 10
    // subgroup moves, so a phase-1 move such as R has no row in them.)
    const work = { cp: cube.cp.slice(), co: cube.co.slice(), ep: cube.ep.slice(), eo: cube.eo.slice() };
    for (let i = 0; i < d1; i++) applyMove(work, path[i]);
    const cp = cornerPermOf(work);
    const ep = edgePermOf(work);
    const sp = slicePermOf(work);
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(cp, ep, sp);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, cp, ep, sp, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        bestD1 = d1;
        bestD2 = d2;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, last) {
    if (++spent > nodeBudget) { stop = true; return; }
    if (togo === 0) {
      if (flip === 0 && twist === 0 && slice === 0 &&
          (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      if (!faceAllowed(face, last)) continue;
      path[depth] = m;
      phase1(depth + 1, togo - 1,
             flipMove[flip * 18 + m], twistMove[twist * 18 + m],
             sliceMove[slice * 18 + m], face);
      if (stop) return;
    }
  }

  const d1min = dist1(flip0, twist0, slice0);
  const d1max = Math.min(bestLen - 1, d1min + d1Extra);
  for (let d1 = d1min; d1 <= d1max && !stop; d1++) {
    phase1(0, d1, flip0, twist0, slice0, 6);
  }
  return { moves: best, nodes: spent, d1min, bestD1, bestD2 };
}

// ------------------------------------------------------------------ driver

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

function main() {
  initTables();
  const ids = readdirSync(INPUT_DIR).sort();
  for (const id of ids) {
    const facelets = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
    const cube = cubeFromFacelets(facelets);
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    let { moves } = solveCube(cube, NODES_PER_CUBE);
    if (moves === null) {
      // No solution inside the budget (should not happen for a
      // 16-18 move scramble): spend a second, larger budget with a
      // wider phase-1 cap rather than leave the instance unanswered.
      ({ moves } = solveCube(cube, NODES_PER_CUBE * 4, D1_EXTRA + 3));
    }
    if (moves === null) throw new Error(`${id}: no solution found`);
    mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
    writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'),
      moves.map(MOVE_NAME).join(' ') + '\n');
  }
}

// Only run as a program (node /bot/main.ts); importing this module for
// tests must not start a run.
export { cubeFromFacelets, cubeToFacelets, applyMove, freshCube, twistOf, flipOf, sliceOf,
         cornerPermOf, edgePermOf, slicePermOf, initTables, solveCube, TABLES };
if (process.argv[1] && process.argv[1].endsWith('main.ts')) main();
