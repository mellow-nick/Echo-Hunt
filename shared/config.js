// Game settings used by BOTH the server and the browser.
// Change a number here and both sides stay in step.

export const TICK_RATE = 30;          // how many times a second the server runs the game
export const SNAPSHOT_RATE = 20;      // how many times a second it sends updates
export const DT = 1 / TICK_RATE;      // length of one tick in seconds

export const MAX_PLAYERS = 8;
export const MIN_PLAYERS = 2;

export const CELL = 2;                // size of one maze cell in world units
export const COLS = 27;               // both must be odd numbers
export const ROWS = 15;

export const PLAYER_RADIUS = 0.55;
export const RUNNER_SPEED = 5.6;
export const HUNTER_SPEED = 6.3;

// Sprint: hold Shift to run. The stamina bar empties, then loads again.
export const SPRINT_MULTIPLIER = 1.55;
export const STAMINA_TIME = 2.2;      // seconds of running on a full bar
export const STAMINA_REFILL = 4.5;    // seconds to fill an empty bar
export const STAMINA_RESTART = 0.35;  // after running out, wait until the bar is this full
export const TRAIL_RADIUS = 4;        // running leaves a trail of small echoes
export const TRAIL_GAP = 0.4;

// The Hunter's dash (Q). It stops at walls.
export const DASH_BLOCKS = 5;
export const DASH_SPEED = 24;         // world units a second
export const DASH_COOLDOWN = 15;
export const CATCH_BOOST = 0.05;      // the Hunter gets 5% faster for each Runner caught this round

export const ECHO_SPEED = 15;         // how fast the ring spreads
export const ECHO_RADIUS = 17;        // how far it reaches
export const ECHO_COOLDOWN = 3;
export const REVEAL_TIME = 1.2;       // how long a player stays lit after a ring hits them

export const GLOW_RUNNER = 4.6;       // the small glow around you
export const GLOW_HUNTER = 5.2;
export const TAG_DISTANCE = 1.25;
export const PICKUP_DISTANCE = 1.1;
export const DANGER_DISTANCE = 11;    // Runners feel a heartbeat inside this range

export const CRYSTALS_PER_RUNNER = 3;
export const POINTS_TAG = 2;
export const POINTS_CRYSTAL = 1;
export const POINTS_SURVIVE = 3;

// The end of a round: Runners can no longer hide in silence.
export const FINAL_TIME = 20;
export const FINAL_PULSE_GAP = 4;
export const FINAL_PULSE_RADIUS = 6;

export const POWER_RESPAWN = 12;      // seconds before a new power-up appears
export const SILENT_TIME = 8;
export const GHOST_TIME = 4;

export const AWAY_TIME = 45;          // how long a disconnected player's place is kept
export const AWAY_HUNTER_TIME = 10;   // the round can't wait that long for the Hunter

export const COUNTDOWN_TIME = 4;
export const ROUND_TIME = 90;
export const RESULTS_TIME = 6;

// Runner colours. Red is kept for the Hunter and gold for crystals.
export const COLORS = [
  '#5ee7df', '#7aa8ff', '#ff8ad1', '#a6e85c',
  '#b890ff', '#cdd8dd', '#35c98e', '#ff9fb2',
];
export const HUNTER_COLOR = '#ff4a2e';
export const CRYSTAL_COLOR = '#ffc24d';
