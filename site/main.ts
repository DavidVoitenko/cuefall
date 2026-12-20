import {
  createRelight,
  normalsFromAlpha,
  outlineFromAlpha,
  presetLights,
  rect,
  type Cues,
  type SpriteSource,
  type Vec2,
} from '../src';
import { createPlayer, createSolveScheduler, prefersReducedMotion } from './player';
import {
  FLOOR_Y,
  STAGE_H,
  STAGE_W,
  createCustomDropScene,
  scenes,
  type CustomBodyAsset,
  type SceneDef,
  type SceneInstance,
} from './scenes';
import { createSoundEngine } from './sound';
import { createTimeline } from './timeline';

const ALL_PROP_IDS = [
  'stone-slab',
  'iron-weight',
  'pharaoh',
  'coin-gold',
  'coin-silver',
  'book',
  'alarm-clock',
  'old-monitor',
  'safe',
  'kettlebell',
  'flamingo',
  'trophy',
  'cake',
  'paper-boat',
  'crate',
  'apple',
  'bell',
  'piggy-bank',
] as const;

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load ${src}`));
    img.src = src;
  });
}

async function processDroppedPng(file: File): Promise<CustomBodyAsset> {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    const maxSample = 320;
    const scale = Math.min(1, maxSample / Math.max(img.naturalWidth, img.naturalHeight, 1));
    const sw = Math.max(16, Math.round(img.naturalWidth * scale));
    const sh = Math.max(16, Math.round(img.naturalHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = sw;
    canvas.height = sh;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D unavailable');
    ctx.drawImage(img, 0, 0, sw, sh);

    const raw = ctx.getImageData(0, 0, sw, sh);
    const rawOutline = outlineFromAlpha(raw, { tolerance: 2, maxPoints: 14, alphaThreshold: 16 });
    const normals = normalsFromAlpha(raw, { roundness: 0.78, detail: 0.35 });
    const lights = presetLights('studio', 0, { width: STAGE_W, height: STAGE_H, floorY: FLOOR_Y });
    const relit = createRelight({ image: raw, normals, material: 'plastic' }).render({
      lights,
      pose: { x: STAGE_W * 0.5, y: FLOOR_Y - 220, angle: 0, scale: 1 },
      step: 1,
    });
    ctx.putImageData(relit, 0, 0);

    const displayScale = 440 / Math.max(sw, sh);
    const width = Math.round(sw * displayScale);
    const height = Math.round(sh * displayScale);
    const outline: Vec2[] =
      rawOutline.length >= 3
        ? rawOutline.map(([x, y]) => [x * displayScale, y * displayScale])
        : rect(width, height);

    const cleanName = file.name.replace(/\.[^.]+$/, '').slice(0, 18) || 'Custom PNG';
    return { name: cleanName, image: canvas, outline, width, height };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function formatLanded(landed: Readonly<Record<string, number>>): string {
  const values = Object.values(landed).map((f) => Math.round(f));
  if (values.length === 0) return '';
  if (values.length === 1) return `landed on frame ${values[0]}`;
  return `landed on frames ${values.join(' · ')}`;
}

function copyText(text: string, onDone: () => void): void {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    void navigator.clipboard.writeText(text).then(onDone, () => onDone());
  } else {
    onDone();
  }
}

function boot(): void {
  const canvas = byId<HTMLCanvasElement>('stage');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const dropZone = byId<HTMLElement>('drop-zone');
  const playBtn = byId<HTMLButtonElement>('play-btn');
  const prevBtn = byId<HTMLButtonElement>('prev-btn');
  const nextBtn = byId<HTMLButtonElement>('next-btn');
  const soundBtn = byId<HTMLButtonElement>('sound-btn');
  const pngBtn = byId<HTMLButtonElement>('png-btn');
  const pngInput = byId<HTMLInputElement>('png-input');
  const frameReadout = byId<HTMLElement>('frame-readout');
  const landedReadout = byId<HTMLElement>('landed-readout');
  const solverStatus = byId<HTMLElement>('solver-status');
  const timelineHost = byId<HTMLElement>('timeline');
  const sceneStrip = byId<HTMLElement>('scene-strip');
  const codeSnippet = byId<HTMLElement>('code-snippet');
  const copyCodeBtn = byId<HTMLButtonElement>('copy-code-btn');
  const installBtn = byId<HTMLButtonElement>('install-btn');
  const installHint = byId<HTMLElement>('install-hint');

  const assets: Record<string, SpriteSource> = {};
  const loadedPromises = new Map<string, Promise<void>>();
  const sound = createSoundEngine();

  let customScene: SceneDef | null = null;
  let activeScene: SceneDef = scenes[0];
  let activeCues: Cues = { ...activeScene.cues };
  let instance: SceneInstance | null = null;

  const drawFrame = (frame: number, prevFrame: number): void => {
    if (!instance) return;
    instance.draw(ctx, frame);
    timeline.setFrame(frame);
    const pad = String(Math.floor(frame)).padStart(3, '0');
    frameReadout.textContent = `${pad} / ${activeScene.duration}`;
    landedReadout.classList.toggle('is-flash', timeline.isAnyHitActive());
    if (player.isPlaying()) {
      sound.triggerForStep(instance.hits, prevFrame, frame);
    }
  };

  const player = createPlayer({
    fps: activeScene.fps,
    duration: activeScene.duration,
    onFrame: drawFrame,
    onPlayStateChange(playing) {
      playBtn.textContent = playing ? 'Pause' : 'Play';
    },
  });

  const solver = createSolveScheduler<{ scene: SceneDef; cues: Cues; reconfigure: boolean }>(
    ({ scene, cues, reconfigure }) => {
      try {
        const solved = scene.create(cues, assets);
        instance = solved;
        solverStatus.textContent = '';
        landedReadout.textContent = formatLanded(solved.landed);
        if (reconfigure) {
          timeline.configure(scene.duration, cues, solved.landed, solved.hits);
        } else {
          timeline.updateSolved(cues, solved.landed, solved.hits);
        }
        drawFrame(player.getFrame(), player.getFrame());
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Cue outside reachable range';
        solverStatus.textContent = msg;
      }
    },
  );

  const timeline = createTimeline(timelineHost, {
    onSeek(frame) {
      player.pause();
      player.setFrame(frame);
    },
    onCueChange(name, frame) {
      activeCues = { ...activeCues, [name]: frame };
      codeSnippet.textContent = activeScene.snippet(activeCues);
      solver.schedule({ scene: activeScene, cues: { ...activeCues }, reconfigure: false });
    },
  });

  const ensureProps = (ids: readonly string[]): Promise<void> => {
    const tasks = ids.map((id) => {
      let pending = loadedPromises.get(id);
      if (!pending) {
        pending = loadImage(`./props/${id}.webp`)
          .then((img) => {
            assets[id] = img;
          })
          .catch(() => undefined);
        loadedPromises.set(id, pending);
      }
      return pending;
    });
    return Promise.all(tasks).then(() => undefined);
  };

  const renderSceneStrip = (): void => {
    const all = customScene ? [...scenes, customScene] : [...scenes];
    sceneStrip.replaceChildren();
    for (const scene of all) {
      const active = scene.id === activeScene.id;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'scene-tab';
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
      btn.textContent = scene.title;
      btn.addEventListener('click', () => selectScene(scene));
      sceneStrip.append(btn);
      if (scene.id === 'custom-png') {
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'scene-tab remove-custom';
        close.textContent = '×';
        close.title = 'Remove custom PNG';
        close.setAttribute('aria-label', 'Remove custom PNG');
        close.addEventListener('click', () => {
          customScene = null;
          selectScene(scenes[0]);
        });
        sceneStrip.append(close);
      }
    }
  };

  const selectScene = (scene: SceneDef): void => {
    activeScene = scene;
    activeCues = { ...scene.cues };
    codeSnippet.textContent = scene.snippet(activeCues);
    player.setTiming(scene.duration, scene.fps);
    renderSceneStrip();
    solver.runNow({ scene, cues: { ...activeCues }, reconfigure: true });
    if (prefersReducedMotion()) {
      const firstCue = Object.values(activeCues)[0] ?? 0;
      player.pause();
      player.setFrame(firstCue);
    } else {
      player.setFrame(0);
    }
    void ensureProps(scene.props).then(() => {
      if (activeScene.id === scene.id) {
        solver.runNow({ scene, cues: { ...activeCues }, reconfigure: false });
      }
    });
  };

  const handlePngFile = (file: File | undefined): void => {
    if (!file || !file.type.startsWith('image/')) return;
    solverStatus.textContent = 'Extracting outline and normals...';
    void processDroppedPng(file).then(
      (body) => {
        customScene = createCustomDropScene(body);
        selectScene(customScene);
      },
      (err) => {
        solverStatus.textContent = err instanceof Error ? err.message : 'Could not read image';
      },
    );
  };

  playBtn.addEventListener('click', () => player.toggle());
  prevBtn.addEventListener('click', () => player.step(-1));
  nextBtn.addEventListener('click', () => player.step(1));
  soundBtn.addEventListener('click', () => {
    const on = sound.setEnabled(!sound.isEnabled());
    soundBtn.setAttribute('aria-pressed', String(on));
    soundBtn.textContent = on ? 'Sound: On' : 'Sound: Off';
  });
  pngBtn.addEventListener('click', () => pngInput.click());
  pngInput.addEventListener('change', () => {
    handlePngFile(pngInput.files?.[0]);
    pngInput.value = '';
  });

  let dragDepth = 0;
  dropZone.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth++;
    dropZone.classList.add('is-dragging');
  });
  dropZone.addEventListener('dragover', (e) => e.preventDefault());
  dropZone.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropZone.classList.remove('is-dragging');
  });
  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    dropZone.classList.remove('is-dragging');
    handlePngFile(e.dataTransfer?.files[0]);
  });

  installBtn.addEventListener('click', () => {
    copyText('npm install cuefall', () => {
      installHint.textContent = 'copied';
      setTimeout(() => {
        installHint.textContent = 'copy';
      }, 1400);
    });
  });

  copyCodeBtn.addEventListener('click', () => {
    copyText(codeSnippet.textContent ?? '', () => {
      copyCodeBtn.textContent = 'Copied';
      setTimeout(() => {
        copyCodeBtn.textContent = 'Copy';
      }, 1400);
    });
  });

  window.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const target = e.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;
    if (target instanceof HTMLElement && target.getAttribute('role') === 'slider') return;
    if (e.code === 'Space') {
      if (target instanceof HTMLButtonElement || target instanceof HTMLAnchorElement) return;
      e.preventDefault();
      player.toggle();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      player.step(e.shiftKey ? -5 : -1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      player.step(e.shiftKey ? 5 : 1);
    } else if (e.key === 'm' || e.key === 'M') {
      const on = sound.setEnabled(!sound.isEnabled());
      soundBtn.setAttribute('aria-pressed', String(on));
      soundBtn.textContent = on ? 'Sound: On' : 'Sound: Off';
    }
  });

  selectScene(scenes[0]);
  if (!prefersReducedMotion()) player.play();
  playBtn.textContent = player.isPlaying() ? 'Pause' : 'Play';
  void ensureProps(scenes[0].props).then(() => ensureProps(ALL_PROP_IDS));
}

boot();
