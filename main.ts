// Rubik's Cube solver: a two-phase (Kociemba) search with a multi-view driver.
//
// Reads every instance under MAKEFUN_INPUT_DIR (default /input): <id>/cube.txt holds a 54-letter
// facelet string (faces in the order U, R, F, D, L, B). Writes MAKEFUN_OUTPUT_DIR (default
// /output)/<id>/solution.txt with a space-separated move string in the half-turn metric.
//
// Method: the cube is solved in six views -- the three choices of the up/down axis, each for the
// cube and for its inverse -- and the shortest solution found wins. Inside a view, phase 1
// (iterative deepening on the twist/flip/slice coordinates, with product pruning tables) reaches
// the subgroup <U, D, R2, F2, L2, B2>; every phase-1 solution is completed by an optimal-length
// phase-2 search (corner/edge permutation + parity pruning tables), and the total length bound
// tightens as better solutions appear, so a view ends with its shortest two-phase solution or
// with its node budget spent. Phase 1 is pruned by three product tables -- (twist, slice),
// (flip, slice) and (twist, flip) -- whose maximum is a strong lower bound on the phase-1
// length. All budgets are node counts, never the clock: two runs of this program on the same
// input write byte-identical output.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ cubie cube
// Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB; edges UR, UF, UL, UB, DR, DF, DL, DB, FR, FL,
// BL, BR. A cubie cube is {cp, co, ep, eo}; the product a*b applies a, then b.

const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

/** The 18 move cubes: index = face * 3 + power (0 quarter, 1 half, 2 counter-quarter). */
const MOVE_CUBE = [];
for (let f = 0; f < 6; f++) {
  let c = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
  for (let p = 0; p < 3; p++) {
    c = multiply(c, BASIC[f]);
    MOVE_CUBE.push(c);
  }
}

function multiply(a, b) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const j = b.cp[i];
    cp[i] = a.cp[j];
    co[i] = (a.co[j] + b.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    const j = b.ep[i];
    ep[i] = a.ep[j];
    eo[i] = (a.eo[j] + b.eo[i]) % 2;
  }
  return { cp, co, ep, eo };
}

function invertCube(c) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    cp[c.cp[i]] = i;
    co[c.cp[i]] = (3 - c.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[c.ep[i]] = i;
    eo[c.ep[i]] = c.eo[i];
  }
  return { cp, co, ep, eo };
}

// ------------------------------------------------------------------ facelets

const FACES = 'URFDLB';
const cf = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [cf('U', 9), cf('R', 1), cf('F', 3)], [cf('U', 7), cf('F', 1), cf('L', 3)],
  [cf('U', 1), cf('L', 1), cf('B', 3)], [cf('U', 3), cf('B', 1), cf('R', 3)],
  [cf('D', 3), cf('F', 9), cf('R', 7)], [cf('D', 1), cf('L', 9), cf('F', 7)],
  [cf('D', 7), cf('B', 9), cf('L', 7)], [cf('D', 9), cf('R', 9), cf('B', 7)],
];
const EDGE_FACELET = [
  [cf('U', 6), cf('R', 2)], [cf('U', 8), cf('F', 2)], [cf('U', 4), cf('L', 2)], [cf('U', 2), cf('B', 2)],
  [cf('D', 6), cf('R', 8)], [cf('D', 2), cf('F', 8)], [cf('D', 4), cf('L', 8)], [cf('D', 8), cf('B', 8)],
  [cf('F', 6), cf('R', 4)], [cf('F', 4), cf('L', 6)], [cf('B', 6), cf('L', 4)], [cf('B', 4), cf('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const c1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const c2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) if (CORNER_COLOR[k][0] === s[CORNER_FACELET[i][ori]] && CORNER_COLOR[k][1] === c1 && CORNER_COLOR[k][2] === c2) j = k;
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = -1, o = 0;
    for (let k = 0; k < 12; k++) if (EDGE_COLOR[k][0] === a && EDGE_COLOR[k][1] === b) j = k;
    if (j < 0) {
      for (let k = 0; k < 12; k++) if (EDGE_COLOR[k][0] === b && EDGE_COLOR[k][1] === a) j = k;
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}

function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

// ------------------------------------------------------------------ coordinates
// Combinatorial coordinates in the usual colex ranking: a permutation coordinate is
// (combination rank of the positions the tracked cubies occupy) * (factorial of their count)
// + (Lehmer code of their order).

const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK.push([]);
  for (let k = 0; k <= 12; k++) {
    if (k > n) CNK[n].push(0);
    else if (k === 0 || k === n) CNK[n].push(1);
    else CNK[n].push(CNK[n - 1][k - 1] + CNK[n - 1][k]);
  }
}
const FACT = [1, 1, 2, 6, 24, 120, 720];

function twistGet(c) {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + c.co[i];
  return v;
}
function twistSet(c, v) {
  let parity = 0;
  for (let i = 6; i >= 0; i--) {
    c.co[i] = v % 3;
    parity += c.co[i];
    v = (v / 3) | 0;
  }
  c.co[7] = (3 - (parity % 3)) % 3;
}
function flipGet(c) {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i];
  return v;
}
function flipSet(c, v) {
  let parity = 0;
  for (let i = 10; i >= 0; i--) {
    c.eo[i] = v % 2;
    parity += c.eo[i];
    v = (v / 2) | 0;
  }
  c.eo[11] = (2 - (parity % 2)) % 2;
}

/** Permutation coordinate of the cubies start..end within perm[] (length n). The tracked
 * positions, taken in ascending order, give the sequence for the Lehmer code; the combination
 * rank counts those positions from the front, or from the end when fromEnd is set (so the
 * coordinate is 0 exactly at the identity arrangement in both cases). */
function permGet(perm, start, end, fromEnd) {
  const cnt = end - start + 1;
  const n = perm.length;
  const seq = [];
  let a = 0;
  for (let j = 0; j < n; j++) {
    if (perm[j] >= start && perm[j] <= end) {
      const k = seq.length;
      a += fromEnd ? CNK[n - 1 - j][cnt - k] : CNK[j][k + 1];
      seq.push(perm[j]);
    }
  }
  let b = 0;
  for (let i = 0; i < cnt; i++) {
    let k = 0;
    for (let j = i + 1; j < cnt; j++) if (seq[j] < seq[i]) k++;
    b = b * (cnt - i) + k;
  }
  return a * FACT[cnt] + b;
}

function permSet(perm, start, end, fromEnd, index) {
  const cnt = end - start + 1;
  const n = perm.length;
  const a = (index / FACT[cnt]) | 0;
  let b = index % FACT[cnt];
  // Lehmer decode: seq[i] is the digits[i]-th smallest cubie still unused.
  const digits = new Array(cnt);
  for (let i = 0; i < cnt; i++) {
    const f = FACT[cnt - 1 - i];
    digits[i] = (b / f) | 0;
    b -= digits[i] * f;
  }
  const pool = [];
  for (let i = 0; i < cnt; i++) pool.push(start + i);
  const seq = new Array(cnt);
  for (let i = 0; i < cnt; i++) {
    seq[i] = pool[digits[i]];
    pool.splice(digits[i], 1);
  }
  // Colex decode of the rank: in offset space (offset = position, or n-1-position when
  // fromEnd) the rank is sum CNK[o_k][k+1] over ascending offsets o_k, found largest first.
  const offsets = new Array(cnt);
  let rem = a, maxO = n - 1;
  for (let k = cnt; k >= 1; k--) {
    let o = maxO;
    while (CNK[o][k] > rem) o--;
    offsets[k - 1] = o;
    rem -= CNK[o][k];
    maxO = o - 1;
  }
  for (let i = 0; i < n; i++) perm[i] = -1;
  for (let k = 0; k < cnt; k++) {
    // seq[k] sits at the k-th tracked position in ascending order: offset o_k from the front,
    // or offset o_{cnt-1-k} from the end.
    const pos = fromEnd ? n - 1 - offsets[cnt - 1 - k] : offsets[k];
    perm[pos] = seq[k];
  }
}

function cornerParity(c) {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
}

// ------------------------------------------------------------------ tables

const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495, N_FRTOBR = 11880;
const N_URFtoDLF = 20160, N_URtoDF = 20160, N_URtoUL = 1320, N_UBtoDF = 1320;
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16]; // U U2 U' R2 F2 D D2 D' L2 B2
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

/** Moves allowed after a move whose face is `last` (6 = none yet). */
const NEXT1 = [], NEXT2 = [];
for (let last = 0; last <= 6; last++) {
  const a = [], b = [];
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (last === 6 || (f !== last && f !== last - 3)) {
      a.push(m);
      if (IN_MOVES2[m]) b.push(m);
    }
  }
  NEXT1.push(Int8Array.from(a));
  NEXT2.push(Int8Array.from(b));
}

let twistMove, flipMove, frtobrMove, urfMove, urtodfMove, urtoulMove, ubtodfMove, mergeTable;
let pruneSliceTwist, pruneSliceFlip, pruneURtoDF, pruneURFtoDLF, pruneFlipTwist;

function blankCube() {
  return {
    cp: [-1, -1, -1, -1, -1, -1, -1, -1], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [-1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

function buildMoveTable(size, setFn, getFn, kind) {
  const table = new Int32Array(size * 18);
  const cube = blankCube();
  for (let i = 0; i < size; i++) {
    setFn(cube, i);
    for (let m = 0; m < 18; m++) {
      const mc = MOVE_CUBE[m];
      if (kind === 'c') {
        const cp = new Array(8), co = new Array(8);
        for (let t = 0; t < 8; t++) {
          const j = mc.cp[t];
          cp[t] = cube.cp[j];
          co[t] = (cube.co[j] + mc.co[t]) % 3;
        }
        cube.cp = cp; cube.co = co;
        table[i * 18 + m] = getFn(cube);
        // undo: apply the inverse move thrice more (quarter) -- cheaper: re-set below
      } else {
        const ep = new Array(12), eo = new Array(12);
        for (let t = 0; t < 12; t++) {
          const j = mc.ep[t];
          ep[t] = cube.ep[j];
          eo[t] = (cube.eo[j] + mc.eo[t]) % 2;
        }
        cube.ep = ep; cube.eo = eo;
        table[i * 18 + m] = getFn(cube);
      }
      setFn(cube, i); // restore representative (cheap for these sizes)
    }
  }
  return table;
}

/** Breadth-first distances over a product coordinate; next(state, move) -> state. */
function buildPruning(size, moves, next) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++];
    const d = table[s] + 1;
    for (let k = 0; k < moves.length; k++) {
      const t = next(s, moves[k]);
      if (table[t] === 255) {
        table[t] = d;
        queue[tail++] = t;
      }
    }
  }
  return table;
}

function initTables() {
  twistMove = buildMoveTable(N_TWIST, (c, i) => twistSet(c, i), (c) => twistGet(c), 'c');
  flipMove = buildMoveTable(N_FLIP, (c, i) => flipSet(c, i), (c) => flipGet(c), 'e');
  frtobrMove = buildMoveTable(N_FRTOBR, (c, i) => permSet(c.ep, 8, 11, true, i), (c) => permGet(c.ep, 8, 11, true), 'e');
  urfMove = buildMoveTable(N_URFtoDLF, (c, i) => permSet(c.cp, 0, 5, false, i), (c) => permGet(c.cp, 0, 5, false), 'c');
  urtodfMove = buildMoveTable(N_URtoDF, (c, i) => permSet(c.ep, 0, 5, false, i), (c) => permGet(c.ep, 0, 5, false), 'e');
  urtoulMove = buildMoveTable(N_URtoUL, (c, i) => permSet(c.ep, 0, 2, false, i), (c) => permGet(c.ep, 0, 2, false), 'e');
  ubtodfMove = buildMoveTable(N_UBtoDF, (c, i) => permSet(c.ep, 3, 5, false, i), (c) => permGet(c.ep, 3, 5, false), 'e');

  mergeTable = new Int32Array(336 * 336);
  {
    const a = blankCube(), b = blankCube();
    for (let x = 0; x < 336; x++) {
      for (let y = 0; y < 336; y++) {
        permSet(a.ep, 0, 2, false, x);
        permSet(b.ep, 3, 5, false, y);
        let ok = true;
        for (let i = 0; i < 8; i++) {
          if (a.ep[i] !== -1) {
            if (b.ep[i] !== -1) { ok = false; break; }
            b.ep[i] = a.ep[i];
          }
        }
        mergeTable[x * 336 + y] = ok ? permGet(b.ep, 0, 5, false) : -1;
      }
    }
  }

  const ALL = Array.from({ length: 18 }, (_, m) => m);
  pruneSliceTwist = buildPruning(N_TWIST * N_SLICE, ALL, (s, m) => {
    const slice = s % N_SLICE, twist = (s / N_SLICE) | 0;
    return twistMove[twist * 18 + m] * N_SLICE + ((frtobrMove[slice * 24 * 18 + m] / 24) | 0);
  });
  pruneSliceFlip = buildPruning(N_FLIP * N_SLICE, ALL, (s, m) => {
    const slice = s % N_SLICE, flip = (s / N_SLICE) | 0;
    return flipMove[flip * 18 + m] * N_SLICE + ((frtobrMove[slice * 24 * 18 + m] / 24) | 0);
  });
  pruneFlipTwist = buildPruning(N_TWIST * N_FLIP, ALL, (s, m) => {
    const flip = s % N_FLIP, twist = (s / N_FLIP) | 0;
    return twistMove[twist * 18 + m] * N_FLIP + flipMove[flip * 18 + m];
  });
  pruneURtoDF = buildPruning(N_URtoDF * 24 * 2, MOVES2, (s, m) => {
    const parity = s % 2;
    const rest = (s / 2) | 0;
    const slice = rest % 24, u = (rest / 24) | 0;
    const np = parity ^ (m % 3 === 1 ? 0 : 1);
    return (urtodfMove[u * 18 + m] * 24 + frtobrMove[slice * 18 + m]) * 2 + np;
  });
  pruneURFtoDLF = buildPruning(N_URFtoDLF * 24 * 2, MOVES2, (s, m) => {
    const parity = s % 2;
    const rest = (s / 2) | 0;
    const slice = rest % 24, u = (rest / 24) | 0;
    const np = parity ^ (m % 3 === 1 ? 0 : 1);
    return (urfMove[u * 18 + m] * 24 + frtobrMove[slice * 18 + m]) * 2 + np;
  });
}

// ------------------------------------------------------------------ rotations (views)
// Each facelet gets a 3D position and an outward normal; a whole-cube rotation permutes the
// facelets. rotX turns about the R axis (the F/B axis becomes vertical), rotZ about the F axis
// (the R/L axis becomes vertical).

const FACE_NORMALS = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]]; // U R F D L B
const POS = [], NOR = [];
for (let f = 0; f < 6; f++) {
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      let p;
      if (f === 0) p = [c - 1, 1, r - 1];        // U: row 0 at the B side
      else if (f === 3) p = [c - 1, -1, 1 - r];  // D: row 0 at the F side
      else if (f === 2) p = [c - 1, 1 - r, 1];   // F
      else if (f === 5) p = [1 - c, 1 - r, -1];  // B
      else if (f === 1) p = [1, 1 - r, 1 - c];   // R
      else p = [-1, 1 - r, c - 1];               // L
      POS.push(p);
      NOR.push(FACE_NORMALS[f]);
    }
  }
}
const FACELET_KEY = new Map();
for (let i = 0; i < 54; i++) FACELET_KEY.set(POS[i].join(',') + '|' + NOR[i].join(','), i);

function rotationView(rot) {
  const perm = new Int32Array(54);
  for (let i = 0; i < 54; i++) {
    const p = rot(POS[i]), n = rot(NOR[i]);
    perm[i] = FACELET_KEY.get(p.join(',') + '|' + n.join(','));
  }
  // perm[i] = where the sticker at i lands. out[perm[i]] = in[i].
  // Face rename: the centre of face f lands on face img[f]; a move named img[f] in the rotated
  // frame turns the layer of the original face f.
  const img = new Array(6);
  for (let f = 0; f < 6; f++) img[f] = (perm[9 * f + 4] / 9) | 0;
  const rename = new Array(6);
  for (let f = 0; f < 6; f++) rename[img[f]] = f;
  return { perm, rename };
}
const ROT_ID = rotationView((p) => p);
const ROT_X = rotationView(([x, y, z]) => [x, -z, y]);
const ROT_Z = rotationView(([x, y, z]) => [-y, x, z]);
const ROTATIONS = [ROT_ID, ROT_X, ROT_Z];

function applyPerm(s, perm) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[perm[i]] = s[i];
  return out.join('');
}

/** A rotated cube's string has permuted centres; relabel each colour by the face whose centre
 * carries it, giving the standard string of the cube in the rotated frame. */
function relabelByCenters(s) {
  const posOfColor = {};
  for (let f = 0; f < 6; f++) posOfColor[s[9 * f + 4]] = f;
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[i] = FACES[posOfColor[s[i]]];
  return out.join('');
}

// ------------------------------------------------------------------ the two-phase search

const NODE_CAP_VIEW = 6000000; // per view, in search nodes (deterministic; never the clock)

function solveView(cube, maxLen, nodeCap) {
  const flip0 = flipGet(cube), twist0 = twistGet(cube);
  const frtobr0 = permGet(cube.ep, 8, 11, true);
  const slice0 = (frtobr0 / 24) | 0;
  const urf0 = permGet(cube.cp, 0, 5, false);
  const urtoul0 = permGet(cube.ep, 0, 2, false);
  const ubtodf0 = permGet(cube.ep, 3, 5, false);
  const parity0 = cornerParity(cube);

  const path = new Int8Array(64);
  let best = null;
  let bestLen = maxLen + 1;
  let spent = 0;
  let stop = false;

  const dist1 = (flip, twist, slice) =>
    Math.max(pruneSliceFlip[flip * N_SLICE + slice], pruneSliceTwist[twist * N_SLICE + slice],
      pruneFlipTwist[twist * N_FLIP + flip]);
  const dist2 = (urtodf, urf, frtobr, parity) =>
    Math.max(pruneURtoDF[(urtodf * 24 + frtobr) * 2 + parity], pruneURFtoDLF[(urf * 24 + frtobr) * 2 + parity]);

  function phase2(depth, togo, urtodf, urf, frtobr, parity, last) {
    if (++spent > nodeCap) { stop = true; return false; }
    if (togo === 0) return urtodf === 0 && urf === 0 && frtobr === 0 && parity === 0;
    if (dist2(urtodf, urf, frtobr, parity) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1,
        urtodfMove[urtodf * 18 + m], urfMove[urf * 18 + m], frtobrMove[frtobr * 18 + m],
        parity ^ (m % 3 === 1 ? 0 : 1), (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    let urf = urf0, frtobr = frtobr0, urtoul = urtoul0, ubtodf = ubtodf0, parity = parity0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urf = urfMove[urf * 18 + m];
      frtobr = frtobrMove[frtobr * 18 + m];
      urtoul = urtoulMove[urtoul * 18 + m];
      ubtodf = ubtodfMove[ubtodf * 18 + m];
      parity ^= (m % 3 === 1 ? 0 : 1);
    }
    const urtodf = mergeTable[urtoul * 336 + ubtodf];
    if (urtodf < 0) return;
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    for (let d2 = dist2(urtodf, urf, frtobr, parity); d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urf, frtobr, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, last) {
    if (++spent > nodeCap) { stop = true; return; }
    if (togo === 0) {
      if (flip === 0 && twist === 0 && slice === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1,
        flipMove[flip * 18 + m], twistMove[twist * 18 + m],
        (frtobrMove[slice * 24 * 18 + m] / 24) | 0, (m / 3) | 0);
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return best;
}

/** Combine adjacent same-face moves (powers add in quarter turns, mod 4). */
function mergePass(moves) {
  const stack = [];
  for (const m of moves) {
    const f = (m / 3) | 0, q = (m % 3) + 1;
    if (stack.length && ((stack[stack.length - 1] / 3) | 0) === f) {
      const prev = stack.pop();
      const sum = ((prev % 3) + 1 + q) % 4;
      if (sum !== 0) stack.push(f * 3 + sum - 1);
    } else stack.push(m);
  }
  return stack;
}

const INV_POWER = [2, 1, 0];

function solveCube(facelets) {
  let best = null;
  for (const rot of ROTATIONS) {
    for (let inv = 0; inv < 2; inv++) {
      const viewStr = rot === ROT_ID ? facelets : relabelByCenters(applyPerm(facelets, rot.perm));
      let cube = fromFacelets(viewStr);
      if (cube === null) continue;
      if (inv) cube = invertCube(cube);
      const maxLen = best === null ? 24 : best.length - 1;
      if (maxLen < 0) return best;
      const sol = solveView(cube, maxLen, NODE_CAP_VIEW);
      if (sol !== null) {
        let moves = sol;
        if (inv) moves = sol.slice().reverse().map((m) => ((m / 3) | 0) * 3 + INV_POWER[m % 3]);
        if (rot !== ROT_ID) moves = moves.map((m) => rot.rename[(m / 3) | 0] * 3 + (m % 3));
        moves = mergePass(moves);
        if (best === null || moves.length < best.length) best = moves;
      }
    }
  }
  return best ?? [];
}

// ------------------------------------------------------------------ driver

const MOVE_NAME = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

initTables();
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const cube = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  // A failure on one instance must not cost the rest of the set: fall back to an empty
  // solution for that instance and keep going.
  let moves = [];
  try {
    moves = solveCube(cube);
  } catch {
    moves = [];
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(MOVE_NAME).join(' ') + '\n');
}
