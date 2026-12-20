<p align="center"><a href="https://davidvoitenko.github.io/cuefall/"><img src="docs/hero.gif" width="880" alt="Stone slabs, a safe and an alarm clock break exactly when the cue marker blinks"></a></p>

# cuefall

2D physics for video that lands on the beat. You name the frame, the crash happens there.

**[Drag the cue in the playground](https://davidvoitenko.github.io/cuefall/)** · [Watch the trailer with sound](https://github.com/DavidVoitenko/cuefall/blob/main/docs/reel.mp4) (21 s)

In an ordinary physics engine you press play and the weight hits the slab whenever it hits. In an edit the hit has to land on a word or a drum. So you nudge the start height, re-render, and nudge again. cuefall works backwards: it searches for starting conditions that put the impact on your frame.

```ts
import { solve, wreckingBall } from 'cuefall';

const sim = solve({
  rig: wreckingBall(),
  cues: { hit: 48 }, // the frame where the narrator says "broke"
  duration: 120,
});

sim.landed.hit; // within half a frame of 48
sim.at(60); // where every shard is on frame 60
sim.hits; // contacts with frame and impulse, for sound effects and camera shake
```

Move the cue to 71 and the shot still works.

## Install

```bash
npm install cuefall
```

The core has no dependencies. React and Remotion are only needed for `cuefall/remotion`.

## Rigs

Each rig is a small machine with named cues.

| Rig | What happens | Cues |
| --- | --- | --- |
| `wreckingBall` | a weight on a chain breaks a slab into shards | `hit` |
| `avalanche` | coins pour over something until it is buried | `first`, `buried` |
| `dominoes` | a row of unrelated objects knocks itself over | `push`, `last` |
| `seesaw` | something heavy lands, something light flies and comes down on its mark | `launch`, `land` |
| `counterweight` | two things share one rope over a pulley | `release`, `impact` (optional `lighten`) |
| `chainSnap` | one link gives up | `snap`, `impact` |
| `tower` | a block is pulled out and the stack goes | `pull`, `collapse` |
| `cradle` | Newton's cradle | `hit`, `rebound` |
| `drop` | one thing falls, and shatters if you ask | `impact` |
| `chainReaction` | several rigs in one world, each setting off the next | `<stepId>.<cue>` (e.g. `0.impact`, `1.impact`) |

Cloth, water and loose paper live next to them: `simulateCloth`, `simulateWater`, `simulateSheets`.

## Draw it

`createPainter` draws a simulation on any 2D canvas, with contact shadows, motion blur, broken edges and camera shake.

```ts
import { createPainter } from 'cuefall';

const painter = createPainter({ sprites, floor: 946 });
painter.draw(ctx, sim, frame);
```

In Remotion:

```tsx
import { wreckingBall } from 'cuefall';
import { CueStage } from 'cuefall/remotion';

<CueStage
  rig={wreckingBall()}
  cues={{ hit: 48 }}
  sprites={{ slab: 'slab.png', 'wrecking-ball': 'ball.png', chain: 'chain.png' }}
/>;
```

## Use your own pictures

Any PNG with transparency can become a body. `outlineFromAlpha` finds its shape. `normalsFromAlpha` guesses its relief, so the light stays in place while the object turns. The result is an estimate. A hand-made normal map looks better.

## The same on every machine

Frame 60 is identical whether you render it first, last or in parallel, in Node or in Chrome. The simulation uses its own trigonometry because `Math.sin` is allowed to differ in the last digit between engines, and a pile of 150 coins amplifies that digit into a different pile.

## Limits

- A cue can be out of reach. A tower needs time to fall. `solve` then throws an error with the range of frames it can reach.
- With two or more cues the time between them may be stretched (up to 2.3x by default, configurable via `maxStretch`). `sim.stretch` tells you how much. It never changes across an impact.
- Bodies are convex. A ring collides as a disc.

## License

Apache-2.0. The prop pictures in the playground were made with an image generator for this project. Use them freely. Remotion has [its own license](https://www.remotion.dev/docs/license), free for individuals and companies of up to three people.
