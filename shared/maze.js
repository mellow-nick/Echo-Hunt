import { CELL, COLS, ROWS } from './config.js';

// The maze is a string of 0s (open) and 1s (wall), read row by row.
// World position (0, 0) is the middle of the arena.

export const cellToWorld = (col, row) => ({
  x: (col - (COLS - 1) / 2) * CELL,
  z: (row - (ROWS - 1) / 2) * CELL,
});

export const worldToCell = (x, z) => ({
  col: Math.round(x / CELL + (COLS - 1) / 2),
  row: Math.round(z / CELL + (ROWS - 1) / 2),
});

export const isWall = (maze, col, row) =>
  col < 0 || row < 0 || col >= COLS || row >= ROWS || maze[row * COLS + col] === '1';

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

const shuffled = (list, random) => {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

// layout: 'maze' (classic), 'halls' (open), 'rooms' (maze with rooms) or
// 'mirror' (the left half copied to the right).
export function generateMaze(random = Math.random, layout = 'maze') {
  const g = Array.from({ length: ROWS }, () => Array(COLS).fill(1));
  const lastCol = layout === 'mirror' ? (COLS - 1) / 2 : COLS - 2;
  const inside = (c, r) => c > 0 && r > 0 && c <= lastCol && r < ROWS - 1;

  // 1. Carve a perfect maze (depth-first search).
  const stack = [[1, 1]];
  g[1][1] = 0;
  while (stack.length) {
    const [c, r] = stack[stack.length - 1];
    const next = shuffled(DIRS, random).find(([dc, dr]) =>
      inside(c + dc * 2, r + dr * 2) && g[r + dr * 2][c + dc * 2] === 1);
    if (!next) { stack.pop(); continue; }
    const [dc, dr] = next;
    g[r + dr][c + dc] = 0;
    g[r + dr * 2][c + dc * 2] = 0;
    stack.push([c + dc * 2, r + dr * 2]);
  }

  // 2. Open every dead end so nobody can be trapped with no way out.
  for (let r = 1; r < ROWS - 1; r += 2) {
    for (let c = 1; c <= lastCol; c += 2) {
      const walls = DIRS.filter(([dc, dr]) => g[r + dr][c + dc] === 1);
      if (walls.length < 3) continue;
      const pick = shuffled(walls, random).find(([dc, dr]) => inside(c + dc, r + dr));
      if (pick) g[r + pick[1]][c + pick[0]] = 0;
    }
  }

  // 3. Knock out more walls to make extra loops. Halls lose the most.
  const chance = layout === 'halls' ? 0.5 : layout === 'mirror' ? 0.16 : 0.12;
  for (let r = 1; r < ROWS - 1; r++) {
    for (let c = 1; c <= lastCol; c++) {
      if (g[r][c] === 1 && (r + c) % 2 === 1 && random() < chance) g[r][c] = 0;
    }
  }
  if (layout === 'halls') {
    for (let r = 2; r < ROWS - 1; r += 2) {
      for (let c = 2; c < COLS - 1; c += 2) {
        const alone = DIRS.every(([dc, dr]) => g[r + dr][c + dc] === 0);
        if (alone && random() < 0.6) g[r][c] = 0;
      }
    }
  }
  if (layout === 'rooms') {
    for (const [c, r] of shuffled([[3, 3], [11, 3], [19, 3], [3, 9], [11, 9], [19, 9]], random).slice(0, 4)) {
      for (let y = r; y < r + 3; y++) for (let x = c; x < c + 5; x++) g[y][x] = 0;
      g[r + 1][c + 2] = 1;   // a pillar to run around
    }
  }
  if (layout === 'mirror') {
    for (const row of g) for (let c = 0; c < lastCol; c++) row[COLS - 1 - c] = row[c];
  }
  return g.map((row) => row.join('')).join('');
}

export function openCells(maze) {
  const cells = [];
  for (let row = 0; row < ROWS; row++) {
    for (let col = 0; col < COLS; col++) {
      if (!isWall(maze, col, row)) cells.push({ col, row, ...cellToWorld(col, row) });
    }
  }
  return cells;
}

// True when no wall sits between two points.
export function hasLineOfSight(maze, ax, az, bx, bz) {
  const steps = Math.ceil(Math.hypot(bx - ax, bz - az) / 0.25);
  for (let i = 1; i < steps; i++) {
    const { col, row } = worldToCell(ax + ((bx - ax) * i) / steps, az + ((bz - az) * i) / steps);
    if (isWall(maze, col, row)) return false;
  }
  return true;
}
