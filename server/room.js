import * as C from '../shared/config.js';
import { generateMaze, hasLineOfSight, openCells } from '../shared/maze.js';
import { newBody, stepBody } from '../shared/movement.js';

// One Room = one match. The server owns everything that matters here:
// positions, echoes, tags, crystals, the clock and the scores.
//
// Phases:  lobby -> countdown -> hunt -> results -> (next round) ... -> final

const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const round2 = (n) => Math.round(n * 100) / 100;

export class Room {
  constructor(code, random = Math.random) {
    this.code = code;
    this.random = random;
    this.players = new Map();
    this.nextId = 1;
    this.phase = 'lobby';
    this.timeLeft = 0;
    this.round = 0;
    this.time = 0;
    this.echoes = [];
    this.crystals = [];
    this.maze = '';
    this.hunterId = 0;
    this.snapshotTimer = 0;
  }

  // ---------- joining and leaving ----------

  add(name, send) {
    if (this.players.size >= C.MAX_PLAYERS) return null;
    const used = new Set([...this.players.values()].map((p) => p.color));
    const player = {
      id: this.nextId++,
      name: this.uniqueName(name),
      color: C.COLORS.findIndex((_, i) => !used.has(i)),
      send,
      score: 0,
      hunted: false,       // has this player already been the Hunter?
      role: 'watching',    // hunter | runner | watching
      alive: false,
      carried: 0,
      roundPoints: 0,
      body: newBody(),
      inputs: [],
      credit: 0,
      ack: 0,
      litUntil: 0,
      trail: 0,
    };
    this.players.set(player.id, player);
    send({ t: 'welcome', id: player.id, room: this.code });
    if (this.maze && this.phase !== 'lobby') send(this.roundMessage());
    this.sendRoster();
    return player;
  }

  uniqueName(raw) {
    const base = String(raw ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 16) || 'Player';
    const taken = new Set([...this.players.values()].map((p) => p.name.toLowerCase()));
    let name = base;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base.slice(0, 13)} ${n}`;
    return name;
  }

  remove(id) {
    const player = this.players.get(id);
    if (!player) return;
    this.players.delete(id);
    this.broadcast({ t: 'event', kind: 'left', name: player.name });
    const playing = this.phase === 'countdown' || this.phase === 'hunt';
    if (this.players.size < C.MIN_PLAYERS && this.phase !== 'lobby' && this.phase !== 'final') {
      this.toLobby();
    } else if (playing && player.role === 'hunter') {
      this.endRound('The Hunter left the game');
    } else if (playing && !this.runnersLeft().length) {
      this.endRound('No Runners left');
    }
    this.sendRoster();
  }

  get hostId() { return this.players.keys().next().value; }

  // ---------- messages from players ----------

  handle(id, msg) {
    const player = this.players.get(id);
    if (!player || !msg || typeof msg !== 'object') return;
    if (msg.t === 'start') {
      if (id === this.hostId) this.startMatch();
    } else if (msg.t === 'in') {
      const n = (v) => (Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0);
      if (!Number.isSafeInteger(msg.s)) return;
      if (player.inputs.length < 12) {
        player.inputs.push({ seq: msg.s, x: n(msg.x), z: n(msg.z), dash: !!msg.d, echo: !!msg.e });
      }
    } else if (msg.t === 'ping') {
      player.send({ t: 'pong', c: msg.c });
    }
  }

  // ---------- match flow ----------

  startMatch() {
    if (this.phase !== 'lobby' && this.phase !== 'final') return;
    if (this.players.size < C.MIN_PLAYERS) return;
    this.round = 0;
    for (const p of this.players.values()) { p.score = 0; p.hunted = false; }
    this.startRound();
  }

  startRound() {
    const everyone = [...this.players.values()];
    const hunter = everyone.find((p) => !p.hunted);
    if (!hunter) { this.finishMatch(); return; }

    hunter.hunted = true;
    this.hunterId = hunter.id;
    this.round++;
    this.maze = generateMaze(this.random);
    this.echoes = [];
    this.phase = 'countdown';
    this.timeLeft = C.COUNTDOWN_TIME;

    // Hunter starts near the middle. Runners start far away and apart.
    const cells = openCells(this.maze);
    const start = cells.reduce((a, b) => (Math.hypot(b.x, b.z) < Math.hypot(a.x, a.z) ? b : a));
    const taken = [start];
    for (const p of everyone) {
      const spot = p === hunter ? start : this.farSpot(cells, taken);
      if (p !== hunter) taken.push(spot);
      Object.assign(p, {
        role: p === hunter ? 'hunter' : 'runner',
        alive: true, carried: 0, roundPoints: 0,
        body: newBody(spot.x, spot.z),
        inputs: [], credit: 0, litUntil: 0, trail: 0,
      });
    }

    const crystalSpots = [...taken];
    this.crystals = [];
    for (let i = 0; i < (everyone.length - 1) * C.CRYSTALS_PER_RUNNER; i++) {
      const spot = this.farSpot(cells, crystalSpots);
      crystalSpots.push(spot);
      this.crystals.push({ x: spot.x, z: spot.z, taken: false });
    }

    this.broadcast(this.roundMessage());
    this.sendRoster();
  }

  // Try a few random cells and keep the one furthest from everything in the list.
  farSpot(cells, avoid) {
    let best = cells[0], bestScore = -1;
    for (let i = 0; i < 14; i++) {
      const cell = cells[Math.floor(this.random() * cells.length)];
      const score = Math.min(...avoid.map((a) => distance(a, cell)));
      if (score > bestScore) { best = cell; bestScore = score; }
    }
    return best;
  }

  runnersLeft() {
    return [...this.players.values()].filter((p) => p.role === 'runner' && p.alive);
  }

  endRound(reason) {
    if (this.phase === 'hunt' && this.timeLeft <= 0) {
      for (const p of this.runnersLeft()) this.score(p, C.POINTS_SURVIVE);
    }
    this.phase = 'results';
    this.timeLeft = C.RESULTS_TIME;
    this.broadcast({
      t: 'results',
      reason,
      round: this.round,
      rows: [...this.players.values()].map((p) => ({
        id: p.id, role: p.role, alive: p.alive, carried: p.carried, points: p.roundPoints, score: p.score,
      })),
    });
    this.sendRoster();
  }

  finishMatch() {
    this.phase = 'final';
    this.timeLeft = 0;
    for (const p of this.players.values()) p.role = 'watching';
    this.sendRoster();
  }

  toLobby() {
    this.phase = 'lobby';
    this.timeLeft = 0;
    this.maze = '';
    for (const p of this.players.values()) { p.role = 'watching'; p.alive = false; p.score = 0; }
  }

  score(player, points) {
    player.score += points;
    player.roundPoints += points;
  }

  // ---------- one tick of the game (30 times a second) ----------

  tick() {
    this.time += C.DT;
    if (this.phase === 'countdown' || this.phase === 'hunt' || this.phase === 'results') {
      this.timeLeft -= C.DT;
    }
    if (this.phase === 'countdown' && this.timeLeft <= 0) {
      this.phase = 'hunt';
      this.timeLeft = C.ROUND_TIME;
      for (const p of this.players.values()) p.inputs = [];
      this.sendRoster();
    } else if (this.phase === 'hunt') {
      for (const p of this.players.values()) if (p.alive) this.movePlayer(p);
      this.spreadEchoes();
      this.checkCrystals();
      this.checkTags();
      if (this.phase === 'hunt' && this.timeLeft <= 0) this.endRound('Time is up');
    } else if (this.phase === 'results' && this.timeLeft <= 0) {
      this.startRound();
    }

    this.snapshotTimer += C.SNAPSHOT_RATE;
    if (this.snapshotTimer >= C.TICK_RATE) {
      this.snapshotTimer -= C.TICK_RATE;
      this.sendSnapshots();
    }
  }

  movePlayer(p) {
    // Each input is worth one tick of movement and a player earns one tick of
    // credit per server tick, so flooding the server doesn't make anyone faster.
    p.credit = Math.min(p.credit + 1, 6);
    const speed = p.role === 'hunter' ? C.HUNTER_SPEED : C.RUNNER_SPEED;
    for (let i = 0; i < 3 && p.credit >= 1 && p.inputs.length; i++) {
      p.credit--;
      const input = p.inputs.shift();
      p.ack = input.seq;
      const did = stepBody(p.body, input, speed, this.maze);
      if (did.echo) this.addEcho(p, C.ECHO_RADIUS);
      if (did.dash) { p.trail = 0; }
      if (p.body.dash > 0) {
        if (p.trail <= 0) { this.addEcho(p, C.DASH_ECHO_RADIUS); p.trail = 0.12; }
        p.trail -= C.DT;
      }
    }
  }

  addEcho(p, radius) {
    this.echoes.push({ x: p.body.x, z: p.body.z, radius, from: p.id, born: this.time, hit: new Set() });
    this.broadcast({ t: 'echo', x: round2(p.body.x), z: round2(p.body.z), r: radius, id: p.id });
  }

  // A player lights up when the edge of a ring passes over them.
  spreadEchoes() {
    for (const e of this.echoes) {
      const reach = Math.min((this.time - e.born) * C.ECHO_SPEED, e.radius);
      for (const p of this.players.values()) {
        const own = p.id === e.from && e.radius === C.ECHO_RADIUS;
        if (!p.alive || own || e.hit.has(p.id) || distance(p.body, e) > reach) continue;
        e.hit.add(p.id);
        p.litUntil = this.time + C.REVEAL_TIME;
      }
    }
    this.echoes = this.echoes.filter((e) => (this.time - e.born) * C.ECHO_SPEED < e.radius + 1);
  }

  checkCrystals() {
    for (const p of this.runnersLeft()) {
      this.crystals.forEach((c, i) => {
        if (c.taken || p.carried >= C.CRYSTALS_PER_RUNNER || distance(p.body, c) > C.PICKUP_DISTANCE) return;
        c.taken = true;
        p.carried++;
        this.score(p, C.POINTS_CRYSTAL);
        p.send({ t: 'event', kind: 'crystal', x: c.x, z: c.z, i });
        this.sendRoster();
      });
    }
  }

  checkTags() {
    const hunter = this.players.get(this.hunterId);
    if (!hunter) return;
    for (const p of this.runnersLeft()) {
      if (distance(p.body, hunter.body) > C.TAG_DISTANCE) continue;
      p.alive = false;
      this.score(hunter, C.POINTS_TAG);
      this.broadcast({ t: 'event', kind: 'tag', id: p.id, x: round2(p.body.x), z: round2(p.body.z) });
      this.sendRoster();
    }
    if (!this.runnersLeft().length) this.endRound('Every Runner was caught');
  }

  // ---------- messages to players ----------

  // Decides whether `viewer` is allowed to know where `other` is.
  canSee(viewer, other) {
    if (!viewer.alive || this.phase !== 'hunt') return true;
    if (other.litUntil > this.time) return true;
    const glow = viewer.role === 'hunter' ? C.GLOW_HUNTER : C.GLOW_RUNNER;
    return distance(viewer.body, other.body) <= glow
      && hasLineOfSight(this.maze, viewer.body.x, viewer.body.z, other.body.x, other.body.z);
  }

  snapshotFor(viewer) {
    const seen = [];
    for (const p of this.players.values()) {
      if (p !== viewer && p.alive && this.canSee(viewer, p)) {
        seen.push([p.id, round2(p.body.x), round2(p.body.z), p.body.dash > 0 ? 1 : 0]);
      }
    }
    const hunter = this.players.get(this.hunterId);
    const danger = viewer.role === 'runner' && viewer.alive && hunter && this.phase === 'hunt'
      ? Math.max(0, 1 - distance(viewer.body, hunter.body) / C.DANGER_DISTANCE) : 0;
    return {
      t: 's',
      time: round2(this.time),
      left: round2(Math.max(0, this.timeLeft)),
      me: viewer.alive ? { ...viewer.body, ack: viewer.ack } : null,
      p: seen,
      c: this.crystals.reduce((bits, c, i) => (c.taken ? bits : bits | (1 << i)), 0),
      danger: round2(danger),
    };
  }

  sendSnapshots() {
    if (this.phase === 'lobby' || this.phase === 'final') return;
    for (const p of this.players.values()) p.send(this.snapshotFor(p));
  }

  roundMessage() {
    return {
      t: 'round',
      maze: this.maze,
      crystals: this.crystals.map((c) => [c.x, c.z]),
      hunter: this.hunterId,
      round: this.round,
    };
  }

  sendRoster() {
    const list = [...this.players.values()];
    this.broadcast({
      t: 'roster',
      phase: this.phase,
      host: this.hostId,
      round: this.round,
      rounds: this.round + list.filter((p) => !p.hunted).length,
      players: list.map((p) => ({
        id: p.id, name: p.name, color: p.color, score: p.score, role: p.role, alive: p.alive, carried: p.carried,
      })),
    });
  }

  broadcast(msg) {
    for (const p of this.players.values()) p.send(msg);
  }
}
