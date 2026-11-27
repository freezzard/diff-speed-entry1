// zhaldra-diff 1.0.0: a faster drop-in for makefun-diff 1.0.0.
//
// The contract is make.fun's own patch of { old, new }, two texts, as one JSON
// string, exactly as makefun-diff 1.0.0 returns it. Lines are cut after every
// "\n" (the only separator; a "\r" is part of its line); a last line with no
// "\n" is a line too; two lines are equal only when they are the same code
// units, newline or its absence included. The edit script is Myers's greedy
// search after the common prefix and the common suffix are kept, with the
// deletion preferred when a deletion and an insertion reach the same point
// into the old text, no move past either text's end, no edge pruning, and a
// snake following every run of equal lines as far as it goes. The patch
// header, the hunk layout, the 3 kept lines of context, the 6-line hunk
// merge, the deletions-before-insertions order inside a change run, and the
// "%" line after a line with no trailing newline are all reproduced exactly.
//
// Speed comes from three measured choices, not from a different answer:
//   1. Lines are interned to small integers once, straight from the split
//      parts, so every comparison inside the search is an integer comparison
//      and the snake never re-hashes or re-compares long strings. A line's
//      id carries its trailing-newline flag in its low bit, so a bare last
//      line never collides with the same text followed by a newline, and no
//      joined line string is ever built for lines the patch never prints.
//   2. The search keeps its diagonals in flat Int32Array rows, one row per
//      edit distance, and stores the furthest old-line count reached on each
//      diagonal. No path object is ever allocated per cell, which is where
//      the reference spends most of its time: a case here carries about
//      3,800 edits over 20,000-40,000 lines, so the search visits millions
//      of cells and the reference builds a linked path object for each.
//      Row d starts at flat index d*(d+2) and holds 2d+3 slots, so the two
//      edge cells are handled on their own and the interior loop walks its
//      three indices forward by two per step with no range test at all.
//      Each snake is bounded once by a single limit, so its steps test one
//      bound instead of two.
//   3. The script is rebuilt by walking those rows backwards, recomputing
//      each step's deletion-or-insertion choice from the same rule the
//      forward search used, so the rebuilt script is the search's own.
//
// The reference's tie-break, bounds and snake rules are followed literally;
// the only thing changed is how the same search is stored and replayed.

/** The patch's first word. */
export const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
export const CONTEXT = 3;

/** The op of a kept, a deleted and an inserted line, as the patch writes them. */
const KEEP = '=';
const DELETE = '-';
const INSERT = '+';

/** No d-edit path reaches a diagonal: the value an empty row slot holds. */
const ZHABDRA_NONE = -1;

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function zhaldraWritten(op, line) {
  return line.endsWith('\n') ? op + line : op + line + '\n%\n';
}

/** The line at index i of a split text: parts[i] with its "\n" while i is before the last part. */
function zhaldraLine(parts, last, i) {
  return i < last ? parts[i] + '\n' : parts[i];
}

/** How many lines a split text holds: the last part counts only when it is not empty. */
function zhaldraLineCount(parts) {
  const last = parts.length - 1;
  return parts[last] === '' ? last : parts.length;
}

/** The furthest a snake on diagonal k can run: the nearer of the two texts' ends on that diagonal. */
function zhaldraLimit(n, m, k) {
  const byNew = m + k;
  return n < byNew ? n : byNew;
}

/**
 * The runs of the edit script of the interned middle slices ai[a0..a1) into
 * bi[b0..b1): [{ kind, count }], in order. This is the reference's editRuns
 * with the same rule, stored as flat diagonal rows instead of path objects.
 *
 * A row d holds, for each diagonal k from -d to d in steps of 2, the furthest
 * old-line count reached on k after d edits and its snake, or ZHABDRA_NONE
 * when no d-edit path reaches k. Row d starts at flat index d*(d+2) and its
 * slot for k sits at d*(d+2) + (k + d + 1); the two edge cells of a row are
 * handled apart from the interior loop, whose three indices step by two.
 */
function zhaldraRuns(ai, bi, a0, a1, b0, b1, store) {
  const n = a1 - a0;
  const m = b1 - b0;
  if (n === 0) {
    if (m === 0) return [];
    return [{ kind: INSERT, count: m }];
  }
  if (m === 0) return [{ kind: DELETE, count: n }];

  let buf = store.buf;
  // The opening snake at distance 0, exactly the reference's first extractCommon.
  let x = 0;
  const lim0 = zhaldraLimit(n, m, 0);
  while (x < lim0 && ai[a0 + x] === bi[b0 + x]) x++;
  buf[1] = x;
  if (x >= n && x >= m) return [{ kind: KEEP, count: x }];

  let foundD = -1;
  let foundK = 0;
  let foundX = 0;
  for (let d = 1; d <= n + m; d++) {
    store.ensure(d);
    buf = store.buf;
    const base = d * (d + 2);
    const prev = (d - 1) * (d + 1);
    // Edge cell k = -d: only the insertion from (d-1, -d+1) can reach it.
    let slot = base + 1;
    const insVal = buf[prev + 1];
    const insY = insVal - (-d + 1);
    let cx = ZHABDRA_NONE;
    if (insVal !== ZHABDRA_NONE && insY < m) {
      cx = insVal;
      const lim = zhaldraLimit(n, m, -d);
      while (cx < lim && ai[a0 + cx] === bi[b0 + cx + d]) cx++;
      buf[slot] = cx;
      if (cx >= n && cx + d >= m) {
        foundD = d;
        foundK = -d;
        foundX = cx;
        break;
      }
    }
    if (cx === ZHABDRA_NONE) buf[slot] = ZHABDRA_NONE;
    // Interior cells: both predecessors sit inside row d-1, so no range
    // test is needed; a ZHABDRA_NONE predecessor simply offers nothing.
    let delIdx = prev + 1;
    let insIdx = prev + 3;
    slot = base + 3;
    for (let k = -d + 2; k <= d - 2; k += 2) {
      const delVal = buf[delIdx];
      const insV = buf[insIdx];
      const delOk = delVal !== ZHABDRA_NONE && delVal < n;
      const insOk = insV !== ZHABDRA_NONE && insV - (k + 1) < m;
      let nx = ZHABDRA_NONE;
      if (delOk || insOk) {
        nx = insV;
        if (delOk && (!insOk || delVal + 1 >= insV)) nx = delVal + 1;
        const lim = zhaldraLimit(n, m, k);
        while (nx < lim && ai[a0 + nx] === bi[b0 + nx - k]) nx++;
        buf[slot] = nx;
        if (nx >= n && nx - k >= m) {
          foundD = d;
          foundK = k;
          foundX = nx;
          break;
        }
      }
      if (nx === ZHABDRA_NONE) buf[slot] = ZHABDRA_NONE;
      delIdx += 2;
      insIdx += 2;
      slot += 2;
    }
    if (foundD >= 0) break;
    // Edge cell k = d: only the deletion from (d-1, d-1) can reach it.
    slot = base + 2 * d + 1;
    const delVal = buf[prev + 2 * d - 1];
    if (delVal !== ZHABDRA_NONE && delVal < n) {
      cx = delVal + 1;
      const lim = zhaldraLimit(n, m, d);
      while (cx < lim && ai[a0 + cx] === bi[b0 + cx - d]) cx++;
      buf[slot] = cx;
      if (cx >= n && cx - d >= m) {
        foundD = d;
        foundK = d;
        foundX = cx;
        break;
      }
    }
    if (delVal === ZHABDRA_NONE || delVal >= n) buf[slot] = ZHABDRA_NONE;
  }
  if (foundD < 0) throw new Error('zhaldra-diff: the search ended without reaching both ends');

  // Walk the rows backwards. At each step the choice is recomputed from the
  // same rule the forward search used, so the rebuilt script is its own.
  const rev = [];
  let cd = foundD;
  let ck = foundK;
  let cx = foundX;
  while (cd > 0) {
    const prev = (cd - 1) * (cd + 1);
    let delVal = ZHABDRA_NONE;
    let insVal = ZHABDRA_NONE;
    if (ck - 1 >= -(cd - 1)) delVal = buf[prev + (ck - 1 + cd - 1 + 1)];
    if (ck + 1 <= cd - 1) insVal = buf[prev + (ck + 1 + cd - 1 + 1)];
    const delOk = delVal !== ZHABDRA_NONE && delVal < n;
    const insOk = insVal !== ZHABDRA_NONE && insVal - (ck + 1) < m;
    const takeDel = delOk && (!insOk || delVal + 1 >= insVal);
    const preX = takeDel ? delVal + 1 : insVal;
    const snake = cx - preX;
    if (snake > 0) rev.push({ kind: KEEP, count: snake });
    rev.push({ kind: takeDel ? DELETE : INSERT, count: 1 });
    if (takeDel) {
      ck = ck - 1;
      cx = delVal;
    }
    if (!takeDel) {
      ck = ck + 1;
      cx = insVal;
    }
    cd--;
  }
  if (cx > 0) rev.push({ kind: KEEP, count: cx });
  rev.reverse();
  // Coalesce neighbouring runs of one kind into single runs.
  const runs = [];
  for (const r of rev) {
    const tail = runs[runs.length - 1];
    const merged = tail !== undefined && tail.kind === r.kind;
    if (merged) tail.count += r.count;
    if (!merged) runs.push({ kind: r.kind, count: r.count });
  }
  return runs;
}

/** Growing flat storage for the diagonal rows, shared across one run() call. */
function zhaldraRowStore() {
  const store = { buf: new Int32Array(18000000), cap: 18000000 };
  store.ensure = function (d) {
    const need = d * (d + 2) + 2 * d + 3;
    if (need <= store.cap) return;
    let cap = store.cap;
    while (cap < need) cap *= 2;
    const grown = new Int32Array(cap);
    grown.set(store.buf);
    store.buf = grown;
    store.cap = cap;
  };
  return store;
}

/** makefun-diff 1.0.0's answer for one case's input, computed faster. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('zhaldra-diff: the input is { old, new }, two strings');
  }
  const aParts = input.old.split('\n');
  const bParts = input.new.split('\n');
  const aLast = aParts.length - 1;
  const bLast = bParts.length - 1;
  const n = zhaldraLineCount(aParts);
  const m = zhaldraLineCount(bParts);

  // Intern every line to a small integer through one shared Map, so equal
  // lines in the two texts share one id and the search compares integers.
  // The low bit carries the trailing-newline flag, so a bare last line never
  // collides with the same text followed by a newline.
  const ids = new Map();
  const ai = new Int32Array(n);
  const bi = new Int32Array(m);
  let nextId = 0;
  for (let i = 0; i < n; i++) {
    let pid = ids.get(aParts[i]);
    if (pid === undefined) {
      pid = nextId;
      nextId++;
      ids.set(aParts[i], pid);
    }
    ai[i] = pid * 2 + (i < aLast ? 1 : 0);
  }
  for (let j = 0; j < m; j++) {
    let pid = ids.get(bParts[j]);
    if (pid === undefined) {
      pid = nextId;
      nextId++;
      ids.set(bParts[j], pid);
    }
    bi[j] = pid * 2 + (j < bLast ? 1 : 0);
  }

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && ai[prefix] === bi[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && ai[n - 1 - suffix] === bi[m - 1 - suffix]) suffix++;

  const rows = zhaldraRowStore();
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  const middle = zhaldraRuns(ai, bi, prefix, n - suffix, prefix, m - suffix, rows);
  for (const r of middle) runs.push(r);
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    }
    if (r.kind === INSERT) {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h === undefined ? undefined : h[h.length - 1];
    const joins = prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT;
    if (joins) h.push(c);
    if (!joins) hunks.push([c]);
  }
  const out = [FORMAT + ' old=' + n + ' new=' + m + ' hunks=' + hunks.length + ' deleted=' + deleted + ' inserted=' + inserted + '\n'];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push('@ ' + (oldStart + 1) + ' ' + (oldEnd - oldStart) + ' ' + (newStart + 1) + ' ' + (newEnd - newStart) + '\n');
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(zhaldraWritten(KEEP, zhaldraLine(aParts, aLast, at)));
      for (let i = 0; i < c.dels; i++) out.push(zhaldraWritten(DELETE, zhaldraLine(aParts, aLast, c.o + i)));
      for (let i = 0; i < c.ins; i++) out.push(zhaldraWritten(INSERT, zhaldraLine(bParts, bLast, c.p + i)));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(zhaldraWritten(KEEP, zhaldraLine(aParts, aLast, at)));
  }
  return out.join('');
}
