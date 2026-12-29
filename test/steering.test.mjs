import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

function slice(from, to) {
  const start = html.indexOf(from);
  const end = html.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `source markers not found: ${from} .. ${to}`);
  return html.slice(start, end);
}

const touchSource = slice('const IS_TOUCH', 'renderer.setPixelRatio');
const steeringSource = slice('const tilt = {', 'function togglePause');

function element(dataset = {}) {
  const attributes = {};
  const classes = new Set();
  const listeners = {};
  return {
    dataset,
    attributes,
    textContent: '',
    hidden: true,
    classList: {
      toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)),
      contains: name => classes.has(name),
      names: () => [...classes],
    },
    setAttribute: (name, value) => { attributes[name] = value; },
    addEventListener: (type, fn) => { listeners[type] = fn; },
    click: () => listeners.click(),
  };
}

function detectTouch({ coarse, matchMedia = true, maxTouchPoints = 0, ontouchstart = false }) {
  const root = element();
  const window = {};
  if (matchMedia) window.matchMedia = query => ({ matches: query === '(pointer: coarse)' && !!coarse });
  if (ontouchstart) window.ontouchstart = null;
  const context = vm.createContext({ window, navigator: { maxTouchPoints }, document: { documentElement: root } });
  vm.runInContext(touchSource, context);
  return { isTouch: vm.runInContext('IS_TOUCH', context), root };
}

function loadSteering({ stored, motion = true, permission, state = 'title' } = {}) {
  const storage = new Map(stored ? [['alien-star-hop-steer', stored]] : []);
  const steerBtn = element();
  const options = [element({ steer: 'joystick' }), element({ steer: 'tilt' })];
  const notes = [element(), element()];
  const banners = [];
  const timers = [];
  const motionListeners = new Set();
  const globals = {
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    document: { querySelectorAll: selector => ({ '.steer-opt': options, '.steer-note': notes }[selector] ?? []) },
    window: {
      addEventListener: (type, fn) => { if (type === 'devicemotion') motionListeners.add(fn); },
      removeEventListener: (type, fn) => { if (type === 'devicemotion') motionListeners.delete(fn); },
    },
    screen: { orientation: { angle: 0 } },
    $: id => { assert.equal(id, 'steerBtn'); return steerBtn; },
    banner: title => banners.push(title),
    game: { state },
    clamp: (value, min, max) => Math.min(max, Math.max(min, value)),
    setTimeout: (fn, ms) => timers.push({ fn, ms }),
    clearTimeout: id => { if (timers[id - 1]) timers[id - 1].fn = () => {}; },
  };
  if (motion) globals.DeviceMotionEvent = permission ? { requestPermission: permission } : {};
  const context = vm.createContext(globals);
  vm.runInContext(steeringSource, context);
  return {
    steerBtn, options, notes, banners, timers, storage, motionListeners,
    read: expression => vm.runInContext(expression, context),
    move: () => motionListeners.forEach(fn => fn({ accelerationIncludingGravity: { x: 0, y: 5, z: 8 } })),
  };
}

const settle = () => new Promise(resolve => setImmediate(resolve));

function assertShows(game, mode) {
  const tilted = mode === 'tilt';
  assert.equal(game.read('steerMode'), mode);
  assert.equal(game.steerBtn.textContent, tilted ? 'TILT ON' : 'TILT OFF');
  assert.equal(game.steerBtn.attributes['aria-pressed'], String(tilted));
  assert.equal(game.steerBtn.classList.contains('on'), tilted);
  assert.deepEqual(game.options.map(o => o.attributes['aria-pressed']), [String(!tilted), String(tilted)]);
}

for (const [name, device, expected] of [
  ['a coarse pointer', { coarse: true }, true],
  ['touch points without a coarse pointer', { maxTouchPoints: 5 }, true],
  ['touch events without a coarse pointer', { ontouchstart: true }, true],
  ['touch points and no matchMedia', { matchMedia: false, maxTouchPoints: 1 }, true],
  ['no touch support', {}, false],
  ['no touch support and no matchMedia', { matchMedia: false }, false],
]) {
  test(`a device with ${name} is ${expected ? '' : 'not '}treated as touch`, () => {
    const { isTouch, root } = detectTouch(device);
    assert.equal(isTouch, expected);
    assert.equal(root.classList.names().length > 0, expected);
  });
}

test('the class set on the root element on touch devices does not hide the whole page', () => {
  const { root } = detectTouch({ maxTouchPoints: 5 });
  const css = slice('<style>', '</style>').replace(/\/\*[\s\S]*?\*\//g, '');
  const unconditional = css.replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
  const hiding = [...unconditional.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, , body]) => /display:\s*none/.test(body))
    .flatMap(([, selectors]) => selectors.split(',').map(s => s.trim()))
    .filter(selector => selector.startsWith('.') && root.classList.contains(selector.slice(1)));
  assert.deepEqual(hiding, []);
});

for (const mode of ['joystick', 'tilt']) {
  test(`the in-game button shows the stored ${mode} mode on load`, () => {
    assertShows(loadSteering({ stored: mode }), mode);
  });
}

test('the in-game button switches to tilt and back, and stores the choice', async () => {
  const game = loadSteering();
  game.steerBtn.click();
  await settle();
  assertShows(game, 'tilt');
  assert.equal(game.storage.get('alien-star-hop-steer'), 'tilt');
  assert.equal(game.motionListeners.size, 1);
  game.steerBtn.click();
  assertShows(game, 'joystick');
  assert.equal(game.storage.get('alien-star-hop-steer'), 'joystick');
  assert.equal(game.motionListeners.size, 0);
});

test('the title and pause options keep the in-game button in step', async () => {
  const game = loadSteering();
  game.options[1].click();
  await settle();
  assertShows(game, 'tilt');
  game.options[0].click();
  assertShows(game, 'joystick');
});

for (const [state, expected] of [['play', 1], ['flight', 1], ['title', 0], ['paused', 0], ['dead', 0]]) {
  test(`turning tilt on in the ${state} state shows ${expected} banner`, async () => {
    const game = loadSteering({ state });
    game.steerBtn.click();
    await settle();
    assert.equal(game.banners.length, expected);
  });
}

test('a browser without motion events starts on joystick even when tilt was stored', () => {
  assertShows(loadSteering({ stored: 'tilt', motion: false }), 'joystick');
});

test('a browser without motion events keeps joystick and explains why when tilt is chosen', () => {
  const game = loadSteering({ motion: false, state: 'play' });
  game.steerBtn.click();
  assertShows(game, 'joystick');
  assert.deepEqual(game.banners, ['Tilt not available']);
  assert.ok(game.notes.every(n => !n.hidden && n.textContent.includes('accelerometer')));
  assert.equal(game.timers.length, 0);
});

test('granted motion permission starts listening for tilt', async () => {
  const game = loadSteering({ permission: async () => 'granted' });
  game.steerBtn.click();
  await settle();
  assertShows(game, 'tilt');
  assert.equal(game.motionListeners.size, 1);
});

for (const [name, permission] of [
  ['denied', async () => 'denied'],
  ['rejected', async () => { throw new Error('blocked'); }],
]) {
  test(`${name} motion permission returns steering to the joystick`, async () => {
    const game = loadSteering({ permission });
    game.steerBtn.click();
    await settle();
    assertShows(game, 'joystick');
    assert.equal(game.motionListeners.size, 0);
    assert.deepEqual(game.banners, ['Tilt not allowed']);
  });
}

test('tilt returns to the joystick when no motion reading arrives in 1.5 seconds', async () => {
  const game = loadSteering();
  game.steerBtn.click();
  await settle();
  assert.equal(game.timers[0].ms, 1500);
  game.timers[0].fn();
  assertShows(game, 'joystick');
  assert.equal(game.motionListeners.size, 0);
  assert.deepEqual(game.banners, ['Tilt not available']);
});

test('tilt stays on when a motion reading arrives before the timeout', async () => {
  const game = loadSteering();
  game.steerBtn.click();
  await settle();
  game.move();
  game.timers[0].fn();
  assertShows(game, 'tilt');
  assert.equal(game.motionListeners.size, 1);
});

test('tilt does not start when joystick is chosen while permission is pending', async () => {
  let grant;
  const game = loadSteering({ permission: () => new Promise(resolve => { grant = resolve; }) });
  game.steerBtn.click();
  game.steerBtn.click();
  grant('granted');
  await settle();
  assertShows(game, 'joystick');
  assert.equal(game.read('tilt.on'), false);
  assert.equal(game.motionListeners.size, 0);
});

test('the timeout of an earlier tilt session does not cancel a new one', async () => {
  const game = loadSteering();
  game.steerBtn.click();
  await settle();
  game.steerBtn.click();
  game.steerBtn.click();
  await settle();
  game.timers[0].fn();
  assertShows(game, 'tilt');
  assert.equal(game.motionListeners.size, 1);
});
