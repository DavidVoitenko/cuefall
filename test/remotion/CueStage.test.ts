import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SpriteSource } from '../../src/paint';
import { startSpriteLoad, type ImageLoadTask } from '../../src/remotion/CueStage';

interface DeferredTask {
  readonly task: ImageLoadTask;
  readonly aborted: () => boolean;
  resolve(sprite: SpriteSource): void;
  reject(err: Error): void;
}

function makeSprite(width = 64, height = 64): SpriteSource {
  return { width, height, close() {} } as unknown as ImageBitmap;
}

function makeDeferredTask(): DeferredTask {
  let resolveFn!: (sprite: SpriteSource) => void;
  let rejectFn!: (err: Error) => void;
  let isAborted = false;
  const promise = new Promise<SpriteSource>((resolve, reject) => {
    resolveFn = resolve;
    rejectFn = reject;
  });
  return {
    task: {
      promise,
      abort() {
        isAborted = true;
      },
    },
    aborted: () => isAborted,
    resolve: resolveFn,
    reject: rejectFn,
  };
}

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

const originalImage = globalThis.Image;
afterEach(() => {
  globalThis.Image = originalImage;
});

describe('CueStage sprite loader delayRender lifecycle', () => {
  it('holds delayRender until finishPaint and never double-releases', async () => {
    const taskA = makeDeferredTask();
    const delayRender = vi.fn(() => 42);
    const continueRender = vi.fn();
    const cancelRender = vi.fn();
    const onLoaded = vi.fn();

    const handle = startSpriteLoad([['slab', 'slab.png']], {
      onLoaded,
      delayRender,
      continueRender,
      cancelRender,
      loadImage: () => taskA.task,
    });

    expect(delayRender).toHaveBeenCalledTimes(1);
    expect(continueRender).not.toHaveBeenCalled();

    const sprite = makeSprite();
    taskA.resolve(sprite);
    await flush();

    expect(onLoaded).toHaveBeenCalledWith({ slab: sprite });
    expect(continueRender).not.toHaveBeenCalled();

    handle.finishPaint();
    handle.finishPaint();
    handle.cancel();
    expect(continueRender).toHaveBeenCalledTimes(1);
    expect(continueRender).toHaveBeenCalledWith(42);
    expect(cancelRender).not.toHaveBeenCalled();
  });

  it('calls both cancelRender and continueRender on image failure even when cancelRender throws', async () => {
    const taskA = makeDeferredTask();
    const taskB = makeDeferredTask();
    const tasks = [taskA, taskB];
    let idx = 0;

    const delayRender = vi.fn(() => 7);
    const continueRender = vi.fn();
    const cancelRender = vi.fn((err: unknown) => {
      throw err;
    });
    const onLoaded = vi.fn();

    startSpriteLoad(
      [
        ['slab', 'slab.png'],
        ['ball', 'ball.png'],
      ],
      {
        onLoaded,
        delayRender,
        continueRender,
        cancelRender,
        loadImage: () => tasks[idx++].task,
      },
    );

    taskA.reject(new Error('404 Not Found'));
    await flush();

    expect(onLoaded).not.toHaveBeenCalled();
    expect(cancelRender).toHaveBeenCalledTimes(1);
    expect(continueRender).toHaveBeenCalledTimes(1);
    expect(continueRender).toHaveBeenCalledWith(7);
    expect(taskB.aborted()).toBe(true);
  });

  it('aborts pending image loads and releases delayRender on unmount/cancel', async () => {
    const instances: FakeImage[] = [];
    class FakeImage {
      crossOrigin = '';
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      src = '';
      width = 32;
      height = 32;
      constructor() {
        instances.push(this);
      }
    }
    globalThis.Image = FakeImage as unknown as typeof Image;

    const delayRender = vi.fn(() => 99);
    const continueRender = vi.fn();
    const onLoaded = vi.fn();

    const handle = startSpriteLoad([['slab', 'https://example.com/slab.png']], {
      onLoaded,
      delayRender,
      continueRender,
      cancelRender: vi.fn(),
    });

    expect(instances).toHaveLength(1);
    expect(instances[0].onload).not.toBeNull();
    expect(instances[0].onerror).not.toBeNull();

    handle.cancel();
    await flush();

    expect(instances[0].onload).toBeNull();
    expect(instances[0].onerror).toBeNull();
    expect(continueRender).toHaveBeenCalledTimes(1);
    expect(continueRender).toHaveBeenCalledWith(99);
    expect(onLoaded).not.toHaveBeenCalled();
  });
});
