import {
  CELL, DASH_COOLDOWN, DASH_MULTIPLIER, DASH_TIME, DT, ECHO_COOLDOWN, PLAYER_RADIUS,
} from './config.js';
import { cellToWorld, isWall, worldToCell } from './maze.js';

// The browser and the server run this SAME function. The browser uses it to move
// you instantly, and the server uses it to decide where you really are.

export const newBody = (x = 0, z = 0) => ({
  x, z, faceX: 0, faceZ: 1, dash: 0, dashWait: 0, echoWait: 0,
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

// input = { x, z, dash, echo }. Moves the body one tick forward and
// says which actions actually happened (cooldowns can block them).
export function stepBody(body, input, speed, maze) {
  const did = { dash: false, echo: false };
  body.dash = Math.max(0, body.dash - DT);
  body.dashWait = Math.max(0, body.dashWait - DT);
  body.echoWait = Math.max(0, body.echoWait - DT);

  let { x, z } = input;
  const length = Math.hypot(x, z);
  if (length > 0) {
    x /= length; z /= length;
    body.faceX = x; body.faceZ = z;
  }
  if (input.dash && body.dashWait === 0) {
    body.dash = DASH_TIME;
    body.dashWait = DASH_COOLDOWN;
    did.dash = true;
  }
  if (input.echo && body.echoWait === 0) {
    body.echoWait = ECHO_COOLDOWN;
    did.echo = true;
  }
  if (body.dash > 0) {
    if (length === 0) { x = body.faceX; z = body.faceZ; }
    speed *= DASH_MULTIPLIER;
  } else if (length === 0) {
    return did;
  }
  body.x += x * speed * DT;
  body.z += z * speed * DT;
  pushOutOfWalls(body, maze);
  return did;
}
