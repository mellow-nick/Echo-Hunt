<img width="1920" height="992" alt="image" src="https://github.com/user-attachments/assets/2ac17df2-d959-4c37-a27a-af23007d7084" /># Echo Hunt

https://github.com/user-attachments/assets/78bf61b8-4d2e-4c07-aeeb-3afcf485f7da

**Lab 4: In-Browser Graphics & Multiplayer Loop**

A hide-and-hunt game for 2 to 8 players, played in a pitch-black maze. Sound is the only way to see: send out an echo and a ring of light spreads through the maze, but everyone sees where it came from.

![Echo Hunt gameplay](docs/gameplay.jpg)

![Lobby with characters and map voting](docs/lobby.jpg)

![The Hunter's screen with the Dash skill](docs/hunter.jpg)

![A Runner's screen with a power-up ready](docs/runner.jpg)

![Final scores and awards at the end of a match](docs/results.jpg)

- **Play online:** ADD YOUR RENDER LINK
- **Demo video:** ADD YOUR VIDEO LINK

## Members

| Name | GitHub | Contribution |
|---|---|---|
| Mellow Nick E. Abalde | [@mellow-nick](https://github.com/mellow-nick) | Original game: project structure, multiplayer server, WebGL2 graphics and shaders, maze generator, characters, maps and power-ups |
| Lover Theo C. Tayco | [@LoverTheo](https://github.com/LoverTheo) | Version 2 features: room creation and room list, mid-match joining, skill icons with cooldowns, chat and settings redesign, Hunter dash and speed boost, testing |
| Jethro M. Marata | [@jethromarata](https://github.com/jethromarata) | Documentation management and game testing, captured and edited new gameplay footage, skills, characters, maps and power-ups, and tested the game to verify the documentation matched actual gameplay |
| Israel H. Tan | [@BeTan-17548](https://github.com/BeTan-17548) | Handled project documentation and README development, including organizing project information, writing descriptions of game features, and documenting setup instructions and technical details to help users understand, install, and run Echo Hunt |


## Joining a game

Type your name, then **create a room** or **join a room**. The list shows each room's name, who is inside, how full it is (up to 8 players) and which round it is on. You can also send friends the invite link from the lobby.

If a match has already started, you can still join and play as a Runner from the next round. You get your turn as Hunter in the match after that. Nobody new can join during the last round, but a player who lost connection can come back.

## How to play

One player is the **Hunter** and everyone else is a **Runner**. Each round lasts 90 seconds, and the match ends when every player has had one turn as Hunter. The highest score wins.

| Action | Points |
|---|---|
| Hunter tags a Runner | 2 |
| Runner collects a crystal (up to 3) | 1 |
| Runner survives until time runs out | 3 |

| Key | Action |
|---|---|
| WASD or arrow keys | Move |
| Space | Send an echo (3 second wait) |
| Shift or E (hold) | Run. The stamina bar empties, then loads again. Running leaves small echoes behind you. |
| Q | Runner: use the power-up you are holding. Hunter: dash. |
| M, then 1 to 6 | Quick chat |
| G, or the gear at the top | Settings: volume, graphics quality and each graphics effect |

On a phone, turn it sideways. Drag on the left side to move, and use the buttons on the right.

**Final 20 seconds:** Runners give off small echoes, so nobody can win by hiding in a corner.

### The Hunter

The Hunter can't take power-ups, but has two strengths:

- **Dash (Q):** shoots 5 blocks ahead and stops at walls. 15 second wait. Like running, it makes a small echo.
- **Speed:** 5% faster for each Runner caught, until the round ends.

### Characters

| Character | Perk |
|---|---|
| Wisp | Stamina loads 30% faster |
| Bolt | 5% faster, 20% less stamina |
| Bat | Echoes reach 20% farther |
| Moth | Running trail is half as big |
| Owl | Glow is 20% bigger |
| Golem | 40% more stamina, 3% slower |

### Maps

Players vote in the lobby. A tie is settled at random. Every round builds a new maze.

| Map | What's different |
|---|---|
| Old Ruins | Classic maze |
| Ice Cavern | Open halls, and echoes go 20% farther |
| Moss Temple | Hidden rooms, and echoes are 15% shorter |
| Night Lab | Left and right halves mirror each other, with up to 5 power-ups instead of 3 |

### Power-ups

For Runners only. Touch a white gem to pick one up. You can hold one at a time.

| Power-up | What it does |
|---|---|
| Silent run | No trail while running, for 8 seconds |
| Decoy | Sends a fake echo from a spot far away from you |
| Ghost | Echoes and glows can't show you, for 4 seconds |

## Run it on your computer

You need [Node.js](https://nodejs.org) 18 or newer.

```bash
npm install
npm start
```

Open http://localhost:3000. To try it alone, create a room, then open a second terminal and add practice bots. They join the newest room:

```bash
npm run bots 3
```

Run the tests with `npm test`.

## How it meets the lab requirements

| Requirement | Where |
|---|---|
| Uses WebGL or WebGL2 | Three.js draws the game with WebGL2 (`public/js/view.js`). The light and effects are custom GLSL shaders (`public/js/shaders.js`). The version in use is shown at the bottom left during a match. |
| Accepts multiplayer connections | WebSocket server with rooms of up to 8 players (`server/index.js`) |
| Multiplayer loop | The server runs the game 30 times a second (`server/room.js`) |

## How it works

### The echo light

There are no normal lamps in the scene. The browser sends each echo to the graphics card as a position, age, radius and colour. For every pixel, the shader works out how far the ring has travelled:

```
distance since the ring passed = age x speed - distance to the echo
```

At zero, the pixel is on the edge of the ring and is brightest. Above zero, the ring has passed and the light fades. Below zero, the ring hasn't arrived, so the pixel stays black.

### The 12 graphics techniques

Press **G** in the game and open **Graphics effects** to switch each one on and off.

| All off | All on |
|---|---|
| ![Effects off](docs/effects-off.jpg) | ![Effects on](docs/effects-on.jpg) |

| # | Technique | What it does here | How it works |
|---|---|---|---|
| 1 | Procedural noise | Plain floor becomes stone with cracks and puddles | Layers of random noise painted by the graphics card at start-up. No image files. |
| 2 | Normal map | Cracks look carved in | Compares neighbouring heights to find which way each pixel faces |
| 3 | Roughness map | Puddles shine, dry stone stays dull | Each pixel stores how rough it is, which controls highlights and reflections |
| 4 | Ambient occlusion | Floor gets darker near walls | A blurred map of the walls shows how enclosed each spot is |
| 5 | HDR sky | Moon and aurora appear in the puddles | A generated night sky with brightness values above 1, looked up by reflection direction |
| 6 | Soft shadows | Walls block your glow with soft edges | Steps from the pixel to the light through a map of wall distances |
| 7 | Planar reflection | Wet floor mirrors players and walls | Draws the world upside down into a second picture, then shows it on the floor |
| 8 | Subsurface scattering | Light glows through crystals, players and wall edges | An approximation: thin parts let more light through |
| 9 | Particles | Dust floats in the air | 700 points that only show up when light touches them |
| 10 | Volumetric light | Light shows up in the mist | Adds up the light at several steps along each line of sight |
| 11 | Motion blur | Running feels fast | Smears the picture along the path of a running player |
| 12 | Colour grade | Film-like contrast and colour | A final pass over the whole picture |

The game starts on High quality. If it runs below 40 frames a second for 3 seconds, it drops to Medium, then Low. Low turns off effects 7, 10 and 11.

All the walls are drawn in one go using instancing, which keeps it fast.

### The multiplayer loop

```
Browser                                   Server (30 ticks a second)
  key presses, 30 times a second  ----->    move players, check walls
                                            spread echoes, check tags and crystals
  draw the frame                  <-----    send each player their own update (20 a second)
```

1. **The server decides everything.** Browsers only send key presses, so nobody can fake a position or a score.
2. **You move instantly.** Your browser runs the same movement code as the server (`shared/movement.js`), then corrects itself when the server replies.
3. **Other players move smoothly.** They are drawn 0.1 seconds in the past, blending between two updates.
4. **Hidden players stay hidden.** While the hunt is on, the server leaves a player's position out of your update unless they are in your glow or lit by an echo. Ghost hides them from both. Reading the network traffic won't reveal them. Everyone can see everyone during the countdown, and caught players can watch the rest of the round.

5. **Lost connections are forgiven.** If a player drops out during a match, the server keeps their place and score for 45 seconds. The browser reconnects by itself and proves who it is with a secret only that player was given.

## Project structure

```
public/          the web page
  js/main.js       connection, controls, movement prediction, text on screen
  js/view.js       Three.js scene, camera, players, reflection, mist
  js/shaders.js    GLSL shaders for the light and all 12 techniques
  js/effects.js    the list of techniques
  js/models.js     characters and the look of each map
  js/icons.js      skill pictures
  js/sound.js      sounds made with the Web Audio API
server/
  index.js         web server, room list, WebSocket connections, game loop
  room.js          the game rules
shared/          used by both the browser and the server
  config.js        speeds, times, points and colours
  content.js       characters, maps, power-ups and quick chat phrases
  maze.js          maze generator
  movement.js      movement, dash and wall collisions
test/            automatic tests
tools/bots.js    practice players
```

## Built with

[Three.js](https://threejs.org), [ws](https://github.com/websockets/ws), [Express](https://expressjs.com) and Node.js. Fonts: Michroma and Barlow (SIL Open Font License). Code licence: MIT.
