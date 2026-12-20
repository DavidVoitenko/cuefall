import type { Body, Cues, Rig, RigContext, Stage, World } from '../core';

export interface ChainStep {
  /** Namespace prefix for this step's events (defaults to its 0-based index). */
  id?: string;
  rig: Rig;
  /**
   * Earlier event name (e.g. `'0.impact'` or `'pulley.impact'`) that holds this step
   * dormant until fired. Omit when steps trigger one another by direct collision.
   */
  waitFor?: string;
}

export interface ChainReactionOptions {
  steps: (Rig | ChainStep)[];
  name?: string;
}

interface FrozenBody {
  body: Body;
  invMass: number;
  invInertia: number;
}

const MAX_CHAIN_COMBOS = 24;

function normalizeSteps(input: (Rig | ChainStep)[] | ChainReactionOptions): {
  name: string;
  steps: ChainStep[];
} {
  const list = Array.isArray(input) ? input : input.steps;
  const name = Array.isArray(input) ? 'chain-reaction' : (input.name ?? 'chain-reaction');
  const steps = list.map((entry, i): ChainStep =>
    'rig' in entry ? { ...entry, id: entry.id ?? String(i) } : { id: String(i), rig: entry },
  );
  return { name, steps };
}

function stepContext(ctx: RigContext, prefix: string): RigContext {
  const cues: Cues = {};
  const head = `${prefix}.`;
  for (const [key, frame] of Object.entries(ctx.cues)) {
    if (key.startsWith(head)) cues[key.slice(head.length)] = frame;
  }
  return { ...ctx, cues };
}

/** Enumerates multi-rig variant index tuples in increasing index-sum order up to `cap`. */
function buildCombos(lengths: readonly number[], cap = MAX_CHAIN_COMBOS): number[][] {
  const combos: number[][] = [];
  const maxSum = lengths.reduce((acc, n) => acc + Math.max(0, n - 1), 0);
  const current = new Array<number>(lengths.length).fill(0);

  const visit = (pos: number, remaining: number): void => {
    if (combos.length >= cap) return;
    if (pos === lengths.length) {
      if (remaining === 0) combos.push([...current]);
      return;
    }
    const maxHere = Math.min(remaining, lengths[pos] - 1);
    for (let v = 0; v <= maxHere && combos.length < cap; v++) {
      current[pos] = v;
      visit(pos + 1, remaining - v);
    }
  };

  for (let sum = 0; sum <= maxSum && combos.length < cap; sum++) {
    visit(0, sum);
  }
  return combos.length > 0 ? combos : [lengths.map(() => 0)];
}

function wrapWorldForTrigger(world: World, triggeredAt: () => number | undefined): World {
  return new Proxy(world, {
    get(target, prop) {
      if (prop === 'beforeStep') {
        return (hook: (w: World, time: number) => void) => {
          target.beforeStep((w, t) => {
            if (triggeredAt() !== undefined) hook(w, t);
          });
        };
      }
      if (prop === 'firstContact') {
        return (a: string, b: string, afterTime = 0) =>
          () => {
            const started = triggeredAt();
            if (started === undefined) return undefined;
            return target.firstContact(a, b, Math.max(started, afterTime))();
          };
      }
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

function buildTriggeredStep(
  stage: Stage,
  step: ChainStep,
  childCtx: RigContext,
  stepVariant: number,
  waitFor: string,
): Stage {
  let triggeredAt: number | undefined;
  const frozen: FrozenBody[] = [];

  // Register trigger before child hooks so unfreezing precedes the step's first active tick.
  stage.world.beforeStep((w, t) => {
    if (triggeredAt !== undefined) return;
    const srcTime = stage.events[waitFor]?.();
    if (srcTime === undefined || t < srcTime) return;
    triggeredAt = t;
    for (const item of frozen) {
      item.body.fixed = false;
      item.body.invMass = item.invMass;
      item.body.invInertia = item.invInertia;
      item.body.sleeping = false;
      w.wake(item.body);
    }
  });

  const startIndex = stage.world.bodies.length;
  const childStage: Stage = {
    world: wrapWorldForTrigger(stage.world, () => triggeredAt),
    events: {},
    penalties: [],
    ropes: [],
  };
  step.rig.build(childStage, childCtx, stepVariant);

  for (let i = startIndex; i < stage.world.bodies.length; i++) {
    const body = stage.world.bodies[i];
    if (body.fixed) continue;
    frozen.push({ body, invMass: body.invMass, invInertia: body.invInertia });
    body.fixed = true;
    body.invMass = 0;
    body.invInertia = 0;
  }
  return childStage;
}

/**
 * Composes multiple rigs in a single shared physics world so one mechanism triggers the
 * next, either through direct collision or via an explicit `waitFor` event handoff.
 *
 * Events are namespaced as `<stepId>.<eventName>` (e.g. `0.impact`, `1.impact`).
 *
 * @example
 * ```ts
 * const sim = solve({
 *   rig: chainReaction([
 *     drop({ x: 1280, surfaceY: 220, dropHeight: 160, width: 120, height: 120 }),
 *     counterweight({ heavyX: 1280, autoRelease: false }),
 *   ]),
 *   cues: { '0.impact': 20, '1.impact': 52 },
 *   duration: 100,
 * });
 * ```
 */
export function chainReaction(input: (Rig | ChainStep)[] | ChainReactionOptions): Rig {
  const { name, steps } = normalizeSteps(input);
  const variantLists = (ctx: RigContext) =>
    steps.map((step) => {
      const list = step.rig.variants?.(stepContext(ctx, step.id!));
      return list && list.length > 0 ? list : [0];
    });

  return {
    name,
    variants(ctx) {
      const lists = variantLists(ctx);
      const combos = buildCombos(lists.map((l) => l.length));
      return combos.map((_, i) => i);
    },
    build(stage, ctx, variantIndex) {
      const lists = variantLists(ctx);
      const combos = buildCombos(lists.map((l) => l.length));
      const combo = combos[variantIndex % combos.length] ?? lists.map(() => 0);

      for (let i = 0; i < steps.length; i++) {
        const step = steps[i];
        const prefix = step.id!;
        const childCtx = stepContext(ctx, prefix);
        const stepVariant = lists[i][combo[i] ?? 0] ?? 0;

        let childStage: Stage;
        if (step.waitFor) {
          childStage = buildTriggeredStep(stage, step, childCtx, stepVariant, step.waitFor);
        } else {
          childStage = { world: stage.world, events: {}, penalties: [], ropes: [] };
          step.rig.build(childStage, childCtx, stepVariant);
        }

        for (const [eventName, fn] of Object.entries(childStage.events)) {
          stage.events[`${prefix}.${eventName}`] = fn;
        }
        stage.penalties.push(...childStage.penalties);
        stage.ropes.push(...childStage.ropes);
      }
    },
  };
}
