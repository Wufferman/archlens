/** QR codes (ISO/IEC 18004), as far as we need them: any text as bytes, in the smallest size it fits. */

export type QrLevel = 'M' | 'H';

/** For sizes 1 to 40: error correction bytes per block, and the number of blocks. */
const TABLES: Record<QrLevel, { bits: number; correction: number[]; blocks: number[] }> = {
  // About 15 % of the code may be unreadable.
  M: {
    bits: 0,
    correction: [
      10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28,
      28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28,
    ],
    blocks: [
      1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25,
      26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49,
    ],
  },
  // About 30 %, enough for a picture in the middle.
  H: {
    bits: 2,
    correction: [
      17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30,
      30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
    ],
    blocks: [
      1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37,
      40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81,
    ],
  },
};

/** Whether each of the eight masks turns a module over. */
const MASKS: ((r: number, c: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

/** Modules of a size that hold data or error correction. */
function rawModules(version: number): number {
  let n = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const align = Math.floor(version / 7) + 2;
    n -= (25 * align - 10) * align - 55;
    if (version >= 7) n -= 36;
  }
  return n;
}

const dataBytes = (version: number, level: QrLevel) =>
  Math.floor(rawModules(version) / 8) -
  TABLES[level].correction[version - 1]! * TABLES[level].blocks[version - 1]!;

/** Multiplies in the field of 256 elements that the error correction works in. */
function times(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}

/** The error correction bytes of a block (Reed-Solomon). */
function correction(block: number[], length: number): number[] {
  const divisor = Array<number>(length).fill(0);
  divisor[length - 1] = 1;
  for (let i = 0, root = 1; i < length; i++, root = times(root, 2))
    for (let j = 0; j < length; j++)
      divisor[j] = times(divisor[j]!, root) ^ (j + 1 < length ? divisor[j + 1]! : 0);
  const rest = Array<number>(length).fill(0);
  for (const byte of block) {
    const factor = byte ^ rest.shift()!;
    rest.push(0);
    for (let i = 0; i < length; i++) rest[i]! ^= times(divisor[i]!, factor);
  }
  return rest;
}

/** The bytes in the code: length and text, filled up, in blocks that are woven together with their correction. */
function codewords(text: Uint8Array, version: number, level: QrLevel): number[] {
  const bits: number[] = [];
  const put = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  const capacity = dataBytes(version, level) * 8;
  put(4, 4);
  put(text.length, version < 10 ? 8 : 16);
  for (const b of text) put(b, 8);
  put(0, Math.min(4, capacity - bits.length));
  put(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < capacity; pad ^= 0xec ^ 0x11) put(pad, 8);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8)
    data.push(bits.slice(i, i + 8).reduce((byte, bit) => (byte << 1) | bit, 0));

  const count = TABLES[level].blocks[version - 1]!;
  const extra = TABLES[level].correction[version - 1]!;
  const total = Math.floor(rawModules(version) / 8);
  const short = count - (total % count);
  const shortLength = Math.floor(total / count) - extra;
  const blocks: { data: number[]; correction: number[] }[] = [];
  for (let i = 0, at = 0; i < count; i++) {
    const length = shortLength + (i < short ? 0 : 1);
    const block = data.slice(at, at + length);
    at += length;
    blocks.push({ data: block, correction: correction(block, extra) });
  }
  const out: number[] = [];
  for (let i = 0; i <= shortLength; i++)
    for (const b of blocks) if (i < b.data.length) out.push(b.data[i]!);
  for (let i = 0; i < extra; i++) for (const b of blocks) out.push(b.correction[i]!);
  return out;
}

/** How hard a pattern is to read: long runs, blocks, things like a finder, and an uneven share of dark. */
function penalty(m: boolean[][]): number {
  const n = m.length;
  let score = 0;
  let dark = 0;
  const lines = [...m, ...m.map((_, c) => m.map((row) => row[c]!))];
  for (const line of lines) {
    let run = 0;
    for (let i = 0; i < n; i++) {
      run = i && line[i] === line[i - 1] ? run + 1 : 1;
      if (run === 5) score += 3;
      else if (run > 5) score++;
    }
    const s = line.map((d) => (d ? '1' : '0')).join('');
    for (const like of ['10111010000', '00001011101'])
      for (let at = s.indexOf(like); at >= 0; at = s.indexOf(like, at + 1)) score += 40;
  }
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++) {
      const v = m[r]![c]!;
      if (v) dark++;
      if (r && c && v === m[r - 1]![c] && v === m[r]![c - 1] && v === m[r - 1]![c - 1]) score += 3;
    }
  return score + 10 * Math.floor(Math.abs((dark * 20) / (n * n) - 10));
}

/** The code as rows of modules, true for dark. Without the light margin that belongs around it. */
export function qrModules(content: string, level: QrLevel = 'M', useMask?: number): boolean[][] {
  const text = new TextEncoder().encode(content);
  let version = 1;
  while (
    version <= 40 &&
    4 + (version < 10 ? 8 : 16) + text.length * 8 > dataBytes(version, level) * 8
  )
    version++;
  if (version > 40) throw new Error('This text is too long for a QR code');

  const n = version * 4 + 17;
  const modules = Array.from({ length: n }, () => Array<boolean>(n).fill(false));
  const fixed = Array.from({ length: n }, () => Array<boolean>(n).fill(false));
  const set = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= n || c >= n) return;
    modules[r]![c] = dark;
    fixed[r]![c] = true;
  };
  for (let i = 0; i < n; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  for (const [row, col] of [
    [3, 3],
    [3, n - 4],
    [n - 4, 3],
  ] as const)
    for (let r = -4; r <= 4; r++)
      for (let c = -4; c <= 4; c++) {
        const ring = Math.max(Math.abs(r), Math.abs(c));
        set(row + r, col + c, ring !== 2 && ring !== 4);
      }
  if (version >= 2) {
    const align = Math.floor(version / 7) + 2;
    const step = Math.floor((version * 8 + align * 3 + 5) / (align * 4 - 4)) * 2;
    const at = [6, ...Array.from({ length: align - 1 }, (_, i) => n - 7 - (align - 2 - i) * step)];
    for (const [i, row] of at.entries())
      for (const [j, col] of at.entries()) {
        // Not where the three finders are.
        if ((!i && !j) || (!i && j === align - 1) || (i === align - 1 && !j)) continue;
        for (let r = -2; r <= 2; r++)
          for (let c = -2; c <= 2; c++)
            set(row + r, col + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);
      }
  }
  if (version >= 7) {
    let rest = version;
    for (let i = 0; i < 12; i++) rest = (rest << 1) ^ ((rest >>> 11) * 0x1f25);
    const bits = (version << 12) | rest;
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >>> i) & 1) === 1;
      set(n - 11 + (i % 3), Math.floor(i / 3), dark);
      set(Math.floor(i / 3), n - 11 + (i % 3), dark);
    }
  }
  const format = (mask: number) => {
    const data = (TABLES[level].bits << 3) | mask;
    let rest = data;
    for (let i = 0; i < 10; i++) rest = (rest << 1) ^ ((rest >>> 9) * 0x537);
    const bits = ((data << 10) | rest) ^ 0x5412;
    const bit = (i: number) => ((bits >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) set(i, 8, bit(i));
    set(7, 8, bit(6));
    set(8, 8, bit(7));
    set(8, 7, bit(8));
    for (let i = 9; i < 15; i++) set(8, 14 - i, bit(i));
    for (let i = 0; i < 8; i++) set(8, n - 1 - i, bit(i));
    for (let i = 8; i < 15; i++) set(n - 15 + i, 8, bit(i));
    set(n - 8, 8, true);
  };
  format(0);

  // The data goes up and down in columns of two, from the right.
  const bytes = codewords(text, version, level);
  let i = 0;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let v = 0; v < n; v++)
      for (const c of [right, right - 1]) {
        const r = ((right + 1) & 2) === 0 ? n - 1 - v : v;
        if (fixed[r]![c]) continue;
        modules[r]![c] = i < bytes.length * 8 && ((bytes[i >>> 3]! >>> (7 - (i & 7))) & 1) === 1;
        i++;
      }
  }
  const turn = (mask: number) => {
    for (let r = 0; r < n; r++)
      for (let c = 0; c < n; c++)
        if (!fixed[r]![c] && MASKS[mask]!(r, c)) modules[r]![c] = !modules[r]![c];
  };
  let best = useMask ?? 0;
  if (useMask === undefined) {
    let lowest = Infinity;
    for (let mask = 0; mask < 8; mask++) {
      turn(mask);
      format(mask);
      const score = penalty(modules);
      if (score < lowest) [lowest, best] = [score, mask];
      turn(mask);
    }
  }
  turn(best);
  format(best);
  return modules;
}
