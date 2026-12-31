import { randomUUID } from 'node:crypto';
import * as C from '../shared/config.js';
import { CHARACTERS, MAPS, PHRASES, POWERS, kitFor } from '../shared/content.js';
import { generateMaze, hasLineOfSight, openCells } from '../shared/maze.js';
import { newBody, stepBody } from '../shared/movement.js';

// One Room = one match. The server owns everything that matters here:
// positions, echoes, tags, crystals, power-ups, the clock and the scores.
//
// Phases:  lobby -> countdown -> hunt -> results -> (next round) ... -> final

const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const round2 = (n) => Math.round(n * 100) / 100;
const nobody = () => {};
const isIn = (list, i) => Number.isInteger(i) && i >= 0 && i < list.length;
const [SILENT, DECOY, GHOST] = [0, 1, 2];
const newStats = () => ({ tags: 0, crystals: 0, survived: 0, echoes: 0, powers: 0 });

// Removes control characters and trims.
export const cleanText = (raw, length) =>
  String(raw ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, length);

// How close the point p is to the straight line from a to b.
const distanceToPath = (p, a, b) => {
  const dx = b.x - a.x, dz = b.z - a.z, long = dx * dx + dz * dz;
  const k = long ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / long)) : 0;
  return Math.hypot(p.x - a.x - dx * k, p.z - a.z - dz * k);
};

export class Room {
  constructor(code, random = Math.random, name = code) {
    this.code = code;
    this.name = name;
    this.emptyFor = 0;     // seconds since the last player left
    this.random = random;
    this.players = new Map();
    this.nextId = 1;
    this.phase = 'lobby';
    this.timeLeft = 0;
    this.round = 0;
    this.time = 0;
    this.map = 0;
    this.echoes = [];
    this.crystals = [];
    this.powers = [];
    this.powerTimer = 0;
    this.maze = '';
    this.hunterId = 0;
    this.snapshotTimer = 0;
  }

  // ---------- joining and leaving ----------

  // token is a secret the server gave this player earlier. Sending it back
  // returns them to their old place with their score.
  join(name, send, token) {
    const old = token && [...this.players.values()].find((p) => p.token === token);
    if (old && (!old.online || this.time - old.heard > 6)) return this.welcomeBack(old, send);
    if (this.closedBecause()) return null;

    // Someone who joins during a match plays as a Runner from the next round.
    // They don't get a turn as Hunter, so the number of rounds stays the same.
    const late = this.phase !== 'lobby' && this.phase !== 'final';
    const used = new Set([...this.players.values()].map((p) => p.color));
    const player = {
      id: this.nextId++,
      token: randomUUID(),
      name: this.uniqueName(name),
      color: C.COLORS.findIndex((_, i) => !used.has(i)),
      character: 0,
      vote: null,
      send,
      online: true,
      awayAt: 0,
      heard: this.time,
      saidAt: -9,
      score: 0,
      stats: newStats(),
      hunted: late,        // true = no turn as Hunter (left) in this match
      role: 'watching',    // hunter | runner | watching
      alive: false,
      carried: 0,
      roundPoints: 0,
      body: newBody(),
      path: [],            // where the player went during this tick
      kit: kitFor('runner', 0),
      inputs: [],
      credit: 0,
      ack: 0,
      litUntil: 0,
      trail: 0,
      pulse: 0,
      power: null,
      silentUntil: 0,
      ghostUntil: 0,
    };
    this.players.set(player.id, player);
    this.greet(player);
    return player;
  }

  welcomeBack(player, send) {
    Object.assign(player, { send, online: true, heard: this.time, inputs: [], credit: 0 });
    this.greet(player);
    this.broadcast({ t: 'event', kind: 'back', name: player.name });
    return player;
  }

  greet(player) {
    player.send({ t: 'welcome', id: player.id, room: this.code, name: this.name, token: player.token, ack: player.ack });
    if (this.maze && this.phase !== 'lobby') player.send(this.roundMessage());
    this.sendRoster();
  }

  uniqueName(raw) {
    const base = cleanText(raw, 16) || 'Player';
    const taken = new Set([...this.players.values()].map((p) => p.name.toLowerCase()));
    let name = base;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base.slice(0, 13)} ${n}`;
    return name;
  }

  // The connection closed. During a match the place is kept for a while.
  // `send` tells an old connection apart from the one that replaced it.
  drop(id, send) {
    const player = this.players.get(id);
    if (!player || player.send !== send) return;
    if (this.phase === 'lobby' || this.phase === 'final') { this.remove(id); return; }
    Object.assign(player, { online: false, awayAt: this.time, send: nobody, inputs: [] });
    this.broadcast({ t: 'event', kind: 'away', name: player.name });
    this.sendRoster();
  }

  remove(id) {
    const player = this.players.get(id);
    if (!player) return;
    this.players.delete(id);
    this.broadcast({ t: 'event', kind: 'left', name: player.name });
    const playing = this.phase === 'countdown' || this.phase === 'hunt';
    if (!this.players.size) this.toLobby();
    if (this.players.size < C.MIN_PLAYERS && this.phase !== 'lobby' && this.phase !== 'final') {
      this.toLobby();
    } else if (playing && player.role === 'hunter') {
      this.endRound('The Hunter left the game');
    } else if (playing && !this.runnersLeft().length) {
      this.endRound('No Runners left');
    }
    this.sendRoster();
  }

  checkAway() {
    for (const p of [...this.players.values()]) {
      if (p.online) continue;
      const gone = this.time - p.awayAt;
      if (gone > C.AWAY_TIME) this.remove(p.id);
      else if (gone > C.AWAY_HUNTER_TIME && p.role === 'hunter' && (this.phase === 'hunt' || this.phase === 'countdown')) {
        this.endRound('The Hunter lost connection');
      }
    }
  }

  // ---------- what the room list shows ----------

  get rounds() {
    return this.round + [...this.players.values()].filter((p) => !p.hunted && p.online).length;
  }

  // Why a new player can't come in: 'full', 'last' (last round) or '' if they can.
  closedBecause() {
    if (this.players.size >= C.MAX_PLAYERS) return 'full';
    const playing = this.phase !== 'lobby' && this.phase !== 'final';
    return playing && this.round >= this.rounds ? 'last' : '';
  }

  info() {
    const playing = this.phase !== 'lobby' && this.phase !== 'final';
    return {
      code: this.code,
      name: this.name,
      phase: this.phase,
      closed: this.closedBecause(),
      round: playing ? this.round : 0,
      rounds: playing ? this.rounds : 0,
      map: playing ? this.map : null,
      max: C.MAX_PLAYERS,
      host: this.hostId,
      players: [...this.players.values()].map((p) => ({ id: p.id, name: p.name, color: p.color })),
    };
  }

  onlinePlayers() { return [...this.players.values()].filter((p) => p.online); }

  get hostId() { return this.onlinePlayers()[0]?.id ?? 0; }

  // ---------- messages from players ----------

  handle(id, msg) {
    const player = this.players.get(id);
    if (!player || !msg || typeof msg !== 'object') return;
    player.heard = this.time;
    if (msg.t === 'start') {
      if (id === this.hostId) this.startMatch();
    } else if (msg.t === 'in') {
      const n = (v) => (Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0);
      if (!Number.isSafeInteger(msg.s)) return;
      if (player.inputs.length < 12) {
        player.inputs.push({ seq: msg.s, x: n(msg.x), z: n(msg.z), run: !!msg.r, echo: !!msg.e, power: !!msg.p });
      }
    } else if (msg.t === 'pick') {
      if (this.phase !== 'lobby' && this.phase !== 'final') return;
      if (isIn(CHARACTERS, msg.character)) player.character = msg.character;
      if (isIn(MAPS, msg.map)) player.vote = msg.map;
      this.sendRoster();
    } else if (msg.t === 'say') {
      if (!isIn(PHRASES, msg.i) || this.time - player.saidAt < 1.2) return;
      player.saidAt = this.time;
      this.broadcast({ t: 'say', id, i: msg.i });
    } else if (msg.t === 'ping') {
      player.send({ t: 'pong', c: msg.c });
    }
  }

  // ---------- match flow ----------

  startMatch() {
    if (this.phase !== 'lobby' && this.phase !== 'final') return;
    if (this.onlinePlayers().length < C.MIN_PLAYERS) return;
    this.round = 0;
    this.map = this.countVotes();
    for (const p of this.players.values()) Object.assign(p, { score: 0, hunted: false, stats: newStats() });
    this.startRound();
  }

  // Most votes wins. A tie, or no votes at all, is settled at random.
  countVotes() {
    const votes = MAPS.map((_, i) => [...this.players.values()].filter((p) => p.vote === i).length);
    const best = votes.flatMap((v, i) => (v === Math.max(...votes) ? [i] : []));
    return best[Math.floor(this.random() * best.length)];
  }

  startRound() {
    const everyone = this.onlinePlayers();
    const hunter = everyone.find((p) => !p.hunted);
    if (!hunter || everyone.length < C.MIN_PLAYERS) { this.finishMatch(); return; }

    hunter.hunted = true;
    this.hunterId = hunter.id;
    this.round++;
    this.maze = generateMaze(this.random, MAPS[this.map].layout);
    this.echoes = [];
    this.phase = 'countdown';
    this.timeLeft = C.COUNTDOWN_TIME;
    this.finalStarted = false;

    // Hunter starts near the middle. Runners start far away and apart.
    const cells = this.cells = openCells(this.maze);
    const start = cells.reduce((a, b) => (Math.hypot(b.x, b.z) < Math.hypot(a.x, a.z) ? b : a));
    const taken = [start];
    for (const p of this.players.values()) {
      if (!p.online) { Object.assign(p, { role: 'watching', alive: false }); continue; }
      const spot = p === hunter ? start : this.farSpot(cells, taken);
      if (p !== hunter) taken.push(spot);
      const role = p === hunter ? 'hunter' : 'runner';
      Object.assign(p, {
        role, alive: true, carried: 0, roundPoints: 0,
        body: newBody(spot.x, spot.z), path: [], kit: kitFor(role, p.character),
        inputs: [], credit: 0, litUntil: 0, trail: 0,
        power: null, silentUntil: 0, ghostUntil: 0,
        pulse: this.random() * C.FINAL_PULSE_GAP * 0.5,
      });
    }

    const used = [...taken];
    const spread = (count) => Array.from({ length: count }, () => {
      const spot = this.farSpot(cells, used);
      used.push(spot);
      return { x: spot.x, z: spot.z };
    });
    this.crystals = spread((everyone.length - 1) * C.CRYSTALS_PER_RUNNER).map((c) => ({ ...c, taken: false }));
    this.powers = spread(MAPS[this.map].powers);
    this.powerTimer = C.POWER_RESPAWN;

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
    for (const p of this.players.values()) { p.role = 'watching'; p.alive = false; }
    this.awards = this.makeAwards();
    this.sendRoster();
  }

  makeAwards() {
    const award = (title, stat, unit) => {
      const value = (p) => Math.round(p.stats[stat]);
      const best = Math.max(0, ...[...this.players.values()].map(value));
      if (!best) return [];
      const winners = [...this.players.values()].filter((p) => value(p) === best);
      return [{ title, who: winners.map((p) => p.name), detail: `${best} ${unit}${best === 1 ? '' : 's'}` }];
    };
    return [
      ...award('Top Hunter', 'tags', 'tag'),
      ...award('Crystal Collector', 'crystals', 'crystal'),
      ...award('Best Survivor', 'survived', 'second'),
      ...award('Loudest Player', 'echoes', 'echo').map((a) => ({ ...a, detail: a.detail.replace('echos', 'echoes') })),
      ...award('Trickster', 'powers', 'power-up'),
    ];
  }

  toLobby() {
    this.phase = 'lobby';
    this.timeLeft = 0;
    this.maze = '';
    for (const p of [...this.players.values()]) {
      if (!p.online) { this.players.delete(p.id); continue; }
      Object.assign(p, { role: 'watching', alive: false, score: 0 });
    }
  }

  score(player, points) {
    player.score += points;
    player.roundPoints += points;
  }

  // ---------- one tick of the game (30 times a second) ----------

  tick() {
    this.time += C.DT;
    this.checkAway();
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
      for (const p of this.runnersLeft()) p.stats.survived += C.DT;
      if (this.timeLeft <= C.FINAL_TIME) this.finalSeconds();
      this.spreadEchoes();
      this.checkCrystals();
      this.checkPowers();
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
    p.path = [{ x: p.body.x, z: p.body.z }];
    for (let i = 0; i < 3 && p.credit >= 1 && p.inputs.length; i++) {
      p.credit--;
      const input = p.inputs.shift();
      p.ack = input.seq;
      const did = stepBody(p.body, input, p.kit, this.maze);
      p.path.push({ x: p.body.x, z: p.body.z });
      if (did.echo) {
        p.stats.echoes++;
        this.addEcho(p, this.echoReach(p));
      }
      p.trail = Math.max(0, p.trail - C.DT);
      // Running and dashing are loud: both leave small echoes behind.
      if ((did.run || did.dash) && (did.dash || p.trail === 0)) {
        p.trail = C.TRAIL_GAP;
        if (p.silentUntil <= this.time) this.addEcho(p, C.TRAIL_RADIUS * p.kit.trail, true);
      }
      if (input.power && p.power !== null) this.usePower(p);
    }
  }

  echoReach(p) { return C.ECHO_RADIUS * p.kit.echo * MAPS[this.map].echo; }

  // small echoes (trails and the final pulses) light up the player who made them
  addEcho(p, radius, small = false, at = p.body) {
    this.echoes.push({ x: at.x, z: at.z, radius, small, from: p.id, born: this.time, hit: new Set() });
    this.broadcast({ t: 'echo', x: round2(at.x), z: round2(at.z), r: round2(radius), id: p.id, s: small ? 1 : 0 });
  }

  // A player lights up when the edge of a ring passes over them.
  spreadEchoes() {
    for (const e of this.echoes) {
      const reach = Math.min((this.time - e.born) * C.ECHO_SPEED, e.radius);
      for (const p of this.players.values()) {
        const own = p.id === e.from && !e.small;
        if (!p.alive || own || e.hit.has(p.id) || distance(p.body, e) > reach) continue;
        e.hit.add(p.id);
        p.litUntil = this.time + C.REVEAL_TIME;
      }
    }
    this.echoes = this.echoes.filter((e) => (this.time - e.born) * C.ECHO_SPEED < e.radius + 1);
  }

  // In the last seconds every Runner gives off small echoes.
  finalSeconds() {
    if (!this.finalStarted) {
      this.finalStarted = true;
      this.broadcast({ t: 'event', kind: 'final' });
    }
    for (const p of this.runnersLeft()) {
      p.pulse -= C.DT;
      if (p.pulse > 0) continue;
      p.pulse = C.FINAL_PULSE_GAP;
      this.addEcho(p, C.FINAL_PULSE_RADIUS, true);
    }
  }

  checkCrystals() {
    for (const p of this.runnersLeft()) {
      this.crystals.forEach((c) => {
        if (c.taken || p.carried >= C.CRYSTALS_PER_RUNNER || distance(p.body, c) > C.PICKUP_DISTANCE) return;
        c.taken = true;
        p.carried++;
        p.stats.crystals++;
        this.score(p, C.POINTS_CRYSTAL);
        p.send({ t: 'event', kind: 'crystal', x: c.x, z: c.z });
        this.sendRoster();
      });
    }
  }

  // ---------- power-ups ----------

  checkPowers() {
    let changed = false;
    for (const p of this.players.values()) {
      if (!p.alive || p.role !== 'runner' || p.power !== null) continue;   // Runners only, one at a time
      const i = this.powers.findIndex((u) => distance(p.body, u) <= C.PICKUP_DISTANCE);
      if (i < 0) continue;
      const [spot] = this.powers.splice(i, 1);
      p.power = Math.floor(this.random() * POWERS.length);
      p.send({ t: 'event', kind: 'power', x: spot.x, z: spot.z, power: p.power });
      changed = true;
    }
    this.powerTimer -= C.DT;
    if (this.powerTimer <= 0) {
      this.powerTimer = C.POWER_RESPAWN;
      if (this.powers.length < MAPS[this.map].powers) {
        const spot = this.farSpot(this.cells, [...this.powers, ...[...this.players.values()].filter((p) => p.alive).map((p) => p.body)]);
        this.powers.push({ x: spot.x, z: spot.z });
        changed = true;
      }
    }
    if (changed) this.broadcast(this.powersMessage());
  }

  usePower(p) {
    const kind = p.power;
    p.power = null;
    p.stats.powers++;
    if (kind === SILENT) p.silentUntil = this.time + C.SILENT_TIME;
    if (kind === GHOST) p.ghostUntil = this.time + C.GHOST_TIME;
    if (kind === DECOY) {
      // To everyone else this looks exactly like a real echo.
      const away = this.cells.filter((c) => distance(c, p.body) > 10 && distance(c, p.body) < 20);
      const spot = away[Math.floor(this.random() * away.length)] ?? this.farSpot(this.cells, [p.body]);
      this.addEcho(p, this.echoReach(p), false, spot);
    }
    p.send({ t: 'event', kind: 'used', power: kind });
  }

  checkTags() {
    const hunter = this.players.get(this.hunterId);
    if (!hunter) return;
    // Check the whole path of this tick, so a fast dash can't skip over a Runner.
    const path = [...(hunter.path ?? []), hunter.body];
    for (const p of this.runnersLeft()) {
      if (!path.some((at, i) => distanceToPath(p.body, path[Math.max(0, i - 1)], at) <= C.TAG_DISTANCE)) continue;
      p.alive = false;
      hunter.stats.tags++;
      hunter.body.boost += C.CATCH_BOOST;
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
    if (other.ghostUntil > this.time) return false;
    if (other.litUntil > this.time) return true;
    return distance(viewer.body, other.body) <= viewer.kit.glow
      && hasLineOfSight(this.maze, viewer.body.x, viewer.body.z, other.body.x, other.body.z);
  }

  snapshotFor(viewer) {
    const seen = [];
    for (const p of this.players.values()) {
      if (p !== viewer && p.alive && this.canSee(viewer, p)) {
        seen.push([p.id, round2(p.body.x), round2(p.body.z)]);
      }
    }
    const hunter = this.players.get(this.hunterId);
    const danger = viewer.role === 'runner' && viewer.alive && hunter && this.phase === 'hunt'
      ? Math.max(0, 1 - distance(viewer.body, hunter.body) / C.DANGER_DISTANCE) : 0;
    const left = (until) => round2(Math.max(0, until - this.time));
    return {
      t: 's',
      time: round2(this.time),
      left: round2(Math.max(0, this.timeLeft)),
      me: viewer.alive ? { ...viewer.body, ack: viewer.ack } : null,
      power: [viewer.power, left(viewer.silentUntil), left(viewer.ghostUntil)],
      p: seen,
      c: this.crystals.reduce((bits, c, i) => (c.taken ? bits : bits | (1 << i)), 0),
      danger: round2(danger),
    };
  }

  sendSnapshots() {
    if (this.phase === 'lobby' || this.phase === 'final') return;
    for (const p of this.players.values()) if (p.online) p.send(this.snapshotFor(p));
  }

  roundMessage() {
    return {
      t: 'round',
      map: this.map,
      maze: this.maze,
      crystals: this.crystals.map((c) => [c.x, c.z]),
      powers: this.powersMessage().list,
      hunter: this.hunterId,
      round: this.round,
    };
  }

  powersMessage() { return { t: 'powers', list: this.powers.map((u) => [u.x, u.z]) }; }

  sendRoster() {
    const list = [...this.players.values()];
    this.broadcast({
      t: 'roster',
      phase: this.phase,
      host: this.hostId,
      round: this.round,
      rounds: this.rounds,
      awards: this.phase === 'final' ? this.awards : [],
      players: list.map((p) => ({
        id: p.id, name: p.name, color: p.color, character: p.character, vote: p.vote, online: p.online,
        score: p.score, role: p.role, alive: p.alive, carried: p.carried,
      })),
    });
  }

  broadcast(msg) {
    for (const p of this.players.values()) p.send(msg);
  }
}
