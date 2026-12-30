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

export function generateMaze(random = Math.random) {
  const g = Array.from({ length: ROWS }, () => Array(COLS).fill(1));

  // 1. Carve a perfect maze (depth-first search).
  const stack = [[1, 1]];
  g[1][1] = 0;
  while (stack.length) {
    const [c, r] = stack[stack.length - 1];
    const next = shuffled(DIRS, random).find(([dc, dr]) => {
      const nc = c + dc * 2, nr = r + dr * 2;
      return nc > 0 && nr > 0 && nc < COLS - 1 && nr < ROWS - 1 && g[nr][nc] === 1;
    });
    if (!next) { stack.pop(); continue; }
    const [dc, dr] = next;
    g[r + dr][c + dc] = 0;
    g[r + dr * 2][c + dc * 2] = 0;
    stack.push([c + dc * 2, r + dr * 2]);
  }

  // 2. Open every dead end so nobody can be trapped with no way out.
  for (let r = 1; r < ROWS - 1; r += 2) {
    for (let c = 1; c < COLS - 1; c += 2) {
      const walls = DIRS.filter(([dc, dr]) => g[r + dr][c + dc] === 1);
      if (walls.length < 3) continue;
      const inside = shuffled(walls, random).find(([dc, dr]) =>
        c + dc > 0 && r + dr > 0 && c + dc < COLS - 1 && r + dr < ROWS - 1);
      if (inside) g[r + inside[1]][c + inside[0]] = 0;
    }
  }

  // 3. Knock out a few more walls to make extra loops.
  for (let r = 1; r < ROWS - 1; r++) {
    for (let c = 1; c < COLS - 1; c++) {
      if (g[r][c] === 1 && (r + c) % 2 === 1 && random() < 0.12) g[r][c] = 0;
    }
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
