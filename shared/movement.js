import {
  CELL, DT, ECHO_COOLDOWN, PLAYER_RADIUS, SPRINT_MULTIPLIER, STAMINA_RESTART,
} from './config.js';
import { cellToWorld, isWall, worldToCell } from './maze.js';

// The browser and the server run this SAME function. The browser uses it to move
// you instantly, and the server uses it to decide where you really are.

// stamina goes from 1 (full) to 0 (empty). "tired" means it ran out and is loading again.
export const newBody = (x = 0, z = 0) => ({
  x, z, faceX: 0, faceZ: 1, stamina: 1, tired: false, echoWait: 0,
});

function pushOutOfWalls(body, maze) {
  const { col, row } = worldToCell(body.x, body.z);
  const half = CELL / 2;
  // Check the four direct neighbours before the corners so sliding feels smooth.
  const near = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  for (const [dc, dr] of near) {
    if (!isWall(maze, col + dc, row + dr)) continue;
    const wall = cellToWorld(col + dc, row + dr);
    const px = Math.max(wall.x - half, Math.min(body.x, wall.x + half));
    const pz = Math.max(wall.z - half, Math.min(body.z, wall.z + half));
    const dx = body.x - px, dz = body.z - pz;
    const dist = Math.hypot(dx, dz);
    if (dist > 0 && dist < PLAYER_RADIUS) {
      body.x = px + (dx / dist) * PLAYER_RADIUS;
      body.z = pz + (dz / dist) * PLAYER_RADIUS;
    }
  }
}

// input = { x, z, run, echo }, kit = { speed, tank, refill } (see content.js).
// Moves the body one tick forward and says which actions actually happened.
export function stepBody(body, input, kit, maze) {
  const did = { run: false, echo: false };
  body.echoWait = Math.max(0, body.echoWait - DT);
  if (input.echo && body.echoWait === 0) {
    body.echoWait = ECHO_COOLDOWN;
    did.echo = true;
  }

  let { x, z } = input;
  const length = Math.hypot(x, z);
  did.run = !!input.run && length > 0 && !body.tired;
  if (did.run) {
    body.stamina -= DT / kit.tank;
    if (body.stamina <= 0) { body.stamina = 0; body.tired = true; }
  } else {
    body.stamina = Math.min(1, body.stamina + DT / kit.refill);
    if (body.stamina >= STAMINA_RESTART) body.tired = false;
  }
  if (length === 0) return did;

  x /= length; z /= length;
  body.faceX = x; body.faceZ = z;
  const speed = kit.speed * (did.run ? SPRINT_MULTIPLIER : 1);
  body.x += x * speed * DT;
  body.z += z * speed * DT;
  pushOutOfWalls(body, maze);
  return did;
}
