#!/usr/bin/env node
/**
 * End-to-end smoke test driven by a real local Firefox through geckodriver.
 *
 * No npm dependency: WebDriver is plain HTTP + JSON, and Node 18+ has `fetch`.
 * The script starts its own static server and its own geckodriver, so
 * `npm run smoke` works on a machine where nothing else is running.
 *
 * What it proves (the acceptance gate in docs/verification.md):
 *   load -> play -> studio (3 framings, dark theme) -> export -> i18n,
 *   a corrupt file lands in the error state and recovers,
 *   plus "no uncaught error in the browser console".
 *
 * Usage:
 *   npm run smoke                    # headless
 *   SMOKE_HEADLESS=0 npm run smoke   # watch it in a window
 *   SMOKE_URL=http://127.0.0.1:4173 npm run smoke   # reuse a running server
 *
 * Env: PORT (server port, default 4399), SMOKE_URL, GECKODRIVER (binary name or
 * path, default `geckodriver`), FIREFOX_BIN (default: let geckodriver find it),
 * SMOKE_HEADLESS=0, SMOKE_TIMEOUT (per-wait ms, default 60000).
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distIndex = path.join(appDir, 'dist', 'index.html');
const fixture = path.join(appDir, 'scripts', 'fixtures', 'smoke.musicxml');
const garbageFixture = path.join(appDir, 'scripts', 'fixtures', 'garbage.gp5');
const geckodriverBin = process.env.GECKODRIVER || 'geckodriver';
const headless = process.env.SMOKE_HEADLESS !== '0';
const waitMs = Number(process.env.SMOKE_TIMEOUT ?? 60_000);
const serverPort = Number(process.env.PORT ?? 4399);
const externalUrl = process.env.SMOKE_URL || '';

const children = [];
const results = [];
let sessionId = null;
let sessionDriver = null;
let driverLog = [];
let driverLogPartial = '';
let serverLog = '';
let consoleCaptured = false;
// Everything before this index is browser startup chatter, not the page.
let consoleBaseline = 0;
let downloadDir = '';
let profileDir = '';
let failed = false;

// ---------------------------------------------------------------- reporting

function record(ok, name, detail) {
  results.push({ ok, name, detail });
  console.log(`  ${ok ? '\u2713' : '\u2717'} ${name.padEnd(24)}${detail ? `  ${detail}` : ''}`);
  if (!ok) failed = true;
}

async function step(name, fn) {
  if (failed) return;
  process.stdout.write(`  \u00b7 ${name} ...\r`);
  try {
    const detail = await fn();
    process.stdout.write(' '.repeat(40) + '\r');
    record(true, name, detail);
  } catch (error) {
    process.stdout.write(' '.repeat(40) + '\r');
    record(false, name, error instanceof Error ? error.message : String(error));
  }
}

function check(condition, message) {
  if (!condition) throw new Error(message);
}

// ---------------------------------------------------------------- utilities

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function portIsFree(port) {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

async function waitFor(label, probe, timeoutMs = waitMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await probe();
      if (value) return value;
    } catch {
      // keep polling: the page may still be navigating
    }
    await sleep(200);
  }
  throw new Error(`timed out after ${timeoutMs} ms waiting for ${label}`);
}

function startChild(label, command, args, options = {}) {
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], ...options });
  children.push(child);
  const pull = (chunk) => {
    const text = chunk.toString();
    if (label === 'serve') {
      serverLog = (serverLog + text).slice(-2000);
      return;
    }
    driverLogPartial += text;
    const lines = driverLogPartial.split('\n');
    driverLogPartial = lines.pop() ?? '';
    // geckodriver polls the console-log websocket every 200 ms and warns about
    // it at INFO level; that flood would evict real console errors from the
    // bounded buffer below.
    driverLog.push(...lines.filter((line) => !line.includes('PollPromise timed out')));
    // Keep the buffer bounded; only the tail is ever reported.
    if (driverLog.length > 4000) driverLog = driverLog.slice(-2000);
  };
  child.stdout.on('data', pull);
  child.stderr.on('data', pull);
  return child;
}

function stopChildren() {
  for (const child of children) {
    try { child.kill('SIGTERM'); } catch { /* already gone */ }
  }
  // geckodriver can block while it waits for Firefox to shut down; escalate
  // instead of leaving an orphan behind (which would keep the port and a
  // headless Firefox alive).
  setTimeout(() => {
    for (const child of children) {
      try { if (child.exitCode === null) child.kill('SIGKILL'); } catch { /* already gone */ }
    }
  }, 3000).unref();
}

/**
 * Kill any Firefox that still holds the throwaway profile this run created.
 *
 * `DELETE /session` asks geckodriver to quit the browser, but it can return
 * before the process is actually gone - and a geckodriver that gets SIGTERM
 * afterwards sometimes leaves a headless Firefox behind. Matching on the
 * profile path is unambiguous: it is a fresh temp dir created for this run.
 */
function killFirefoxForProfile(profileDir) {
  if (!profileDir || !existsSync('/proc')) return 0;
  let killed = 0;
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    let cmdline;
    try {
      cmdline = readFileSync(`/proc/${entry}/cmdline`, 'utf8').replace(/\0/g, ' ');
    } catch {
      continue;
    }
    if (!cmdline.includes(profileDir) || !cmdline.includes('firefox')) continue;
    try {
      process.kill(Number(entry), 'SIGTERM');
      killed += 1;
    } catch { /* raced with its own exit */ }
  }
  return killed;
}

// ---------------------------------------------------------------- webdriver

class WebDriver {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
  }

  async call(method, route, body) {
    const response = await fetch(`${this.baseUrl}${route}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let payload;
    try {
      payload = text ? JSON.parse(text) : {};
    } catch {
      throw new Error(`${method} ${route} -> invalid JSON: ${text.slice(0, 200)}`);
    }
    if (!response.ok) {
      const value = payload?.value;
      throw new Error(`${method} ${route} -> ${response.status} ${value?.error ?? ''}: ${value?.message ?? text.slice(0, 200)}`);
    }
    return payload.value;
  }

  async newSession(capabilities) {
    const value = await this.call('POST', '/session', { capabilities: { alwaysMatch: capabilities } });
    sessionId = value.sessionId;
    sessionDriver = this;
    return value.capabilities;
  }

  navigate(url) {
    return this.call('POST', `/session/${sessionId}/url`, { url });
  }

  setWindowRect(width, height) {
    return this.call('POST', `/session/${sessionId}/window/rect`, { width, height }).catch(() => {});
  }

  exec(script, args = []) {
    return this.call('POST', `/session/${sessionId}/execute/sync`, { script, args });
  }

  async find(css) {
    try {
      const value = await this.call('POST', `/session/${sessionId}/element`, { using: 'css selector', value: css });
      return value['element-6066-11e4-a52e-4f735466cecf'];
    } catch {
      return null;
    }
  }

  /** Sets a file input through WebDriver (fires a real `change` event). */
  setFileInput(elementId, file) {
    return this.call('POST', `/session/${sessionId}/element/${elementId}/value`, { text: file, value: [file] });
  }

  deleteSession() {
    if (!sessionId) return Promise.resolve();
    const route = `/session/${sessionId}`;
    sessionId = null;
    return this.call('DELETE', route).catch(() => {});
  }
}

// ---------------------------------------------------------------- page probes

/**
 * Ink coverage of the studio canvas: a cheap "did it paint a score" test.
 *
 * A canvas that was never painted is fully transparent, and every transparent
 * pixel reads back as (0,0,0) - i.e. "dark". Counting only opaque pixels is
 * what separates a real painted frame from a blank one.
 */
const CANVAS_INK = `
const canvas = document.querySelector('.gsp-vs-canvas');
if (!canvas) return null;
const context = canvas.getContext('2d');
const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
let ink = 0;
let opaque = 0;
for (let i = 0; i < data.length; i += 4) {
  if (data[i + 3] === 0) continue;
  opaque += 1;
  if (data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114 < 128) ink += 1;
}
return { width: canvas.width, height: canvas.height, ink, opaque, total: data.length / 4 };
`;

const canvasInk = (driver) => driver.exec(CANVAS_INK);

/**
 * A tiny but real PCM WAV for the external-media (audio sync) path. Generated
 * at runtime instead of committing megabytes of fixture: the browser only
 * needs something decodable with a known duration.
 */
function writeWavFixture(file, durationSec, sampleRate) {
  const samples = Math.round(durationSec * sampleRate);
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + samples * 2, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) {
    // A quiet 220 Hz sine: a real signal for the decoder, inaudible under the
    // session's zero volume scale.
    const amplitude = Math.sin((i / sampleRate) * 2 * Math.PI * 220) * 600;
    buffer.writeInt16LE(Math.round(amplitude), 44 + i * 2);
  }
  writeFileSync(file, buffer);
  return file;
}

// ---------------------------------------------------------------- main flow

async function main() {
  console.log(`\nDuck Score Motion \u2014 geckodriver smoke (${headless ? 'headless' : 'windowed'} Firefox)\n`);

  await step('preflight', async () => {
    check(existsSync(distIndex), 'dist/index.html is missing - run `npm run build` first');
    check(existsSync(fixture), `fixture missing: ${fixture}`);
    check(existsSync(garbageFixture), `garbage fixture missing: ${garbageFixture}`);
    const version = spawnSync(geckodriverBin, ['--version'], { encoding: 'utf8' });
    check(!version.error, `cannot run "${geckodriverBin}" - install it (see docs/local-env.md)`);
    const first = `${version.stdout}${version.stderr}`.trim().split('\n')[0];
    check(/geckodriver/i.test(first), 'unexpected geckodriver --version output');
    return first;
  });
  if (failed) return;

  let baseUrl = externalUrl;
  await step('static server', async () => {
    if (externalUrl) {
      await waitFor('the external server', async () => (await fetch(externalUrl)).ok);
      return externalUrl;
    }
    const wanted = Number.isInteger(serverPort) && serverPort > 0 ? serverPort : 0;
    const port = wanted && (await portIsFree(wanted)) ? wanted : await freePort();
    startChild('serve', process.execPath, [path.join(appDir, 'scripts', 'serve.mjs')], {
      cwd: appDir,
      env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' },
    });
    baseUrl = `http://127.0.0.1:${port}/`;
    await waitFor('the static server', async () => (await fetch(baseUrl)).ok, 20_000);
    return wanted && port === wanted ? baseUrl : `${baseUrl} (port ${wanted} was busy)`;
  });
  if (failed) return;

  const geckoPort = await freePort();
  await step('geckodriver', async () => {
    startChild('geckodriver', geckodriverBin, ['--port', String(geckoPort), '--log', 'info'], { cwd: appDir });
    await waitFor('geckodriver /status', async () => {
      const response = await fetch(`http://127.0.0.1:${geckoPort}/status`);
      return (await response.json())?.value?.ready === true;
    }, 20_000);
    return `127.0.0.1:${geckoPort}`;
  });
  if (failed) return;

  const driver = new WebDriver(`http://127.0.0.1:${geckoPort}`);
  downloadDir = mkdtempSync(path.join(os.tmpdir(), 'dsc-smoke-'));

  await step('session', async () => {
    // Firefox has no `--width`/`--height`; the window size is a WebDriver
    // command (`setWindowRect`), and passing them as args makes Firefox log
    // "unrecognized command line flag" to the very console this test watches.
    const options = {
      args: headless ? ['-headless'] : [],
      prefs: {
        // The page autoplays audio; a headless run should not need a gesture.
        'media.autoplay.default': 0,
        'media.autoplay.blocking_policy': 0,
        'media.volume_scale': '0.0',
        // Blob downloads (the export) land in a scratch dir without a dialog.
        'browser.download.folderList': 2,
        'browser.download.dir': downloadDir,
        'browser.download.useDownloadDir': true,
        'browser.download.always_ask_before_handling_new_types': false,
        'browser.helperApps.neverAsk.saveToDisk': 'video/webm,video/mp4,application/octet-stream',
        'dom.disable_beforeunload': true,
        // Mirror the browser console into geckodriver's stdout, so the script
        // can assert "no console error" without a CDP-style log endpoint.
        'devtools.console.stdout.content': true,
      },
    };
    if (process.env.FIREFOX_BIN) options.binary = process.env.FIREFOX_BIN;
    const capabilities = await driver.newSession({ browserName: 'firefox', 'moz:firefoxOptions': options });
    check(capabilities?.browserName === 'firefox', 'the session is not Firefox');
    profileDir = capabilities['moz:profile'] ?? '';
    await driver.setWindowRect(1280, 900);
    return `Firefox ${capabilities.browserVersion} / geckodriver ${capabilities['moz:geckodriverVersion']}`;
  });
  if (failed) return;

  // A self-test for the console capture: if the pref were ignored, the final
  // "console" check would pass vacuously, which is worse than no check at all.
  await step('console capture', async () => {
    await driver.exec(`console.error('smoke-console-selftest'); return true;`);
    consoleCaptured = await waitFor('the console self-test line', async () => (
      driverLog.some((line) => line.includes('smoke-console-selftest'))
    ), 10_000);
    check(consoleCaptured, 'the browser console is not reaching geckodriver');
    consoleBaseline = driverLog.length;
    return 'browser console mirrored to geckodriver stdout';
  });

  await step('load score', async () => {
    await driver.navigate(`${baseUrl}?debug=1&lang=zh`);
    await waitFor('the app shell', async () => {
      const state = await driver.exec(`return { gsp: !!window.__gsp, nodes: document.querySelectorAll('#root > *').length };`);
      return state?.gsp && state.nodes > 0;
    });
    const input = await waitFor('the score file input', () => driver.find('input[type=file]'));
    await driver.setFileInput(input, fixture);
    const info = await waitFor('the parsed score', async () => {
      const state = await driver.exec(`
        const api = window.__gsp ? window.__gsp.getApi() : null;
        const error = document.querySelector('.gsp-error');
        if (error) return { error: error.textContent };
        if (!api || !api.score) return null;
        return {
          bars: api.score.masterBars.length,
          tracks: api.score.tracks.length,
          svgs: document.querySelectorAll('.gsp-score-scroll svg').length,
          empty: !!document.querySelector('.gsp-empty'),
        };
      `);
      if (state?.error) throw new Error(`app error: ${state.error}`);
      return state;
    }, 30_000);
    check(info.bars === 3, `expected 3 bars, got ${info.bars}`);
    check(info.tracks === 1, `expected 1 track, got ${info.tracks}`);
    check(!info.empty, 'the empty state is still showing after a successful load');
    // alphaTab lays the score out off the main thread right after parsing, so
    // the SVG arrives a few frames later than `api.score`.
    const svgs = await waitFor('alphaTab to render the SVG', async () => {
      const count = await driver.exec(`return document.querySelectorAll('.gsp-score-scroll svg').length;`);
      return count > 0 ? count : null;
    }, 30_000);
    return `${info.bars} bars / ${info.tracks} track / ${svgs} svg`;
  });

  await step('font override reset', async () => {
    await driver.exec(`
      const buttons = document.querySelectorAll('.gsp-player-right .gsp-player-btn');
      const settings = buttons[buttons.length - 2];
      if (!settings) return false;
      settings.click();
      return true;
    `);
    const styleTab = await waitFor('the style tab button', () => driver.exec(`
      const btn = document.querySelector('.gsp-side [data-gsp-tab="style"]');
      if (!btn) return false;
      btn.click();
      return true;
    `), 10_000);
    check(styleTab, 'missing style tab in player settings');
    await waitFor('the font size input', () => driver.exec(`return !!document.getElementById('gsp-font-size');`), 10_000);
    await driver.exec(`
      const input = document.getElementById('gsp-font-size');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, '48');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    `);
    const overridden = await waitFor('font size override 48', () => driver.exec(`
      const api = window.__gsp.getApi();
      const size = api?.settings?.display?.resources?.elementFonts?.get(0)?.size;
      return size === 48 ? size : null;
    `), 10_000);
    await driver.exec(`
      const clearBtn = document.getElementById('gsp-font-size')?.parentElement?.querySelector('button');
      if (clearBtn) clearBtn.click();
      return !!clearBtn;
    `);
    const restored = await waitFor('font size restored to default 32', () => driver.exec(`
      const api = window.__gsp.getApi();
      const size = api?.settings?.display?.resources?.elementFonts?.get(0)?.size;
      return size === 32 ? size : null;
    `), 10_000);
    await driver.exec(`document.querySelector('.gsp-side-close')?.click(); return true;`);
    return `title font ${overridden}px -> ${restored}px`;
  });

  await step('playback', async () => {
    // The transport stays disabled until `postRenderFinished` (which lands after
    // the SVG), so clicking too early is a silent no-op.
    await waitFor('the transport to become enabled', async () => {
      const state = await driver.exec(`
        const play = document.querySelector('.gsp-player-btn.is-play');
        return play ? !play.disabled : false;
      `);
      return state;
    }, 30_000);
    // ...and even then the synthesiser may still be loading: `api.play()`
    // returns false until it is ready, which the UI only surfaces as a toast.
    // Probe it directly (play + pause + rewind) instead of clicking blind.
    await waitFor('the synth to become ready', async () => {
      return driver.exec(`
        const api = window.__gsp.getApi();
        if (!api || typeof api.play !== 'function') return false;
        const started = api.play();
        if (started) {
          api.pause();
          api.timePosition = 0;
        }
        return started === true;
      `);
    }, 45_000);
    const advanced = await waitFor('the playback clock to advance', async () => {
      const state = await driver.exec(`
        const play = document.querySelector('.gsp-player-btn.is-play');
        const api = window.__gsp.getApi();
        const now = Date.now();
        // Click only while stopped, and at most every 2 s: a blind click loop
        // would toggle play/pause and never let the clock move.
        if (play && !play.disabled && api && api.playerState === 0 && now - (window.__smokeLastClick || 0) > 2000) {
          window.__smokeLastClick = now;
          play.click();
        }
        return { time: api ? api.timePosition : 0, state: api ? api.playerState : 0 };
      `);
      return state && state.time > 200 && state.state !== 0 ? state : null;
    }, 20_000);
    await driver.exec(`const api = window.__gsp.getApi(); if (api) api.stop(); return true;`);
    return `timePosition reached ${Math.round(advanced.time)} ms`;
  });

  await step('studio canvas', async () => {
    const opened = await driver.exec(`
      const button = document.querySelector('.gsp-player-btn.is-cta');
      if (!button) return false;
      button.click();
      return true;
    `);
    check(opened, 'no "video studio" button');
    const frame = await waitFor('the studio canvas to paint', async () => {
      const sample = await canvasInk(driver);
      // A real frame fills the canvas and puts staff lines on it.
      return sample && sample.opaque > sample.total * 0.9 && sample.ink > 0 ? sample : null;
    }, 90_000);
    check(frame.width === 960 && frame.height === 720, `expected a 960x720 preview, got ${frame.width}x${frame.height}`);
    const ratio = (frame.ink / frame.total) * 100;
    check(ratio > 0.2 && ratio < 60, `implausible ink coverage: ${ratio.toFixed(2)}%`);
    const muteOk = await driver.exec(`
      const btn = document.querySelector('.gsp-vs-mute');
      if (!btn || btn.disabled) return false;
      btn.click();
      return true;
    `);
    check(muteOk, 'MIDI preview mute button is missing or disabled');
    await waitFor('MIDI mute to set masterVolume = 0', () => driver.exec(`
      const api = window.__gsp.getApi();
      return api && api.masterVolume === 0 ? true : null;
    `), 10_000);
    await driver.exec(`document.querySelector('.gsp-vs-mute')?.click(); return true;`);
    await waitFor('MIDI unmute to restore masterVolume = 1', () => driver.exec(`
      const api = window.__gsp.getApi();
      return api && api.masterVolume === 1 ? true : null;
    `), 10_000);
    for (const [tab, selector] of [
      ['layout', '#gsp-vs-mode'],
      ['cursor', '#gsp-vs-cursor-color'],
      ['style', '#gsp-vs-font-element'],
      ['canvas', '#gsp-vs-track'],
    ]) {
      const switched = await driver.exec(`
        const btn = document.querySelector('.gsp-vs-side [data-gsp-tab="' + ${JSON.stringify(tab)} + '"]');
        if (!btn) return false;
        btn.click();
        return true;
      `);
      check(switched, `missing studio tab: ${tab}`);
      const tabState = await waitFor(`studio tab ${tab} content`, () => driver.exec(`
        const el = document.querySelector(${JSON.stringify(selector)});
        const side = document.querySelector('.gsp-vs-side');
        if (!el || !side) return null;
        return { overflow: side.scrollWidth > side.clientWidth + 1, scrollW: side.scrollWidth, clientW: side.clientWidth };
      `), 10_000);
      check(!tabState.overflow, `horizontal overflow in studio tab ${tab}: ${tabState.scrollW} > ${tabState.clientW}`);
    }
    return `${frame.width}x${frame.height}, ${ratio.toFixed(2)}% ink, mute + 4 tabs ok`;
  });

  await step('three framings', async () => {
    const counts = [];
    for (const mode of ['horizontal', 'pageLine', 'page']) {
      await driver.exec(`
        window.__gsp.setLayout(Object.assign({}, window.__gsp.getLayout(), { mode: ${JSON.stringify(mode)} }));
        return true;
      `);
      await sleep(320);
      const sample = await waitFor(`a repaint in ${mode}`, async () => {
        const ready = await driver.exec(`
          return window.__gsp.getLayout().mode === ${JSON.stringify(mode)} && !document.querySelector('.gsp-vs-overlay');
        `);
        if (!ready) return null;
        const painted = await canvasInk(driver);
        return painted && painted.opaque > painted.total * 0.9 && painted.ink > 0 ? painted : null;
      }, 30_000);
      const ratio = (sample.ink / sample.total) * 100;
      check(ratio > 0.2 && ratio < 60, `${mode}: implausible ink coverage ${ratio.toFixed(2)}%`);
      counts.push(`${mode} ${ratio.toFixed(2)}%`);
    }
    return counts.join(' | ');
  });

  await step('dark theme', async () => {
    const readMargin = `
      const canvas = document.querySelector('.gsp-vs-canvas');
      const data = canvas.getContext('2d').getImageData(2, 2, 1, 1).data;
      return { alpha: data[3], luma: data[0] * 0.299 + data[1] * 0.587 + data[2] * 0.114 };
    `;
    const before = await waitFor('a painted light preview', async () => {
      const pixel = await driver.exec(readMargin);
      return pixel && pixel.alpha > 0 ? pixel : null;
    });
    await driver.exec(`
      window.__gsp.setStudio(Object.assign({}, window.__gsp.getStudio(), { theme: 'dark' }));
      return true;
    `);
    const after = await waitFor('the dark preview', async () => {
      const pixel = await driver.exec(readMargin);
      const theme = await driver.exec(`return window.__gsp.getStudio().theme;`);
      return theme === 'dark' && pixel?.alpha > 0 && pixel.luma < 96 ? pixel : null;
    }, 30_000);
    await driver.exec(`
      window.__gsp.setStudio(Object.assign({}, window.__gsp.getStudio(), { theme: 'light' }));
      return true;
    `);
    check(before.luma > 160, `the light preview margin is not light (luma ${before.luma.toFixed(0)})`);
    return `margin luma ${before.luma.toFixed(0)} -> ${after.luma.toFixed(0)}`;
  });

  await step('localStorage keys', async () => {
    const keys = await driver.exec(`
      return {
        layout: !!localStorage.getItem('gp-score-player.layout.v1'),
        studio: !!localStorage.getItem('gp-score-player.studio.v1'),
        exportState: !!localStorage.getItem('gp-score-player.export.v1'),
      };
    `);
    check(keys.layout, 'layout.v1 was not written');
    check(keys.studio, 'studio.v1 was not written');
    check(keys.exportState, 'export.v1 was not written');
    return 'layout.v1 / studio.v1 / export.v1';
  });

  await step('export video', async () => {
    // The studio renders its own preview score in the background; the export
    // button stays disabled until that finishes.
    await waitFor('the export button to become enabled', async () => {
      const state = await driver.exec(`
        const button = document.querySelector('.gsp-vs-export');
        return button ? !button.disabled : false;
      `);
      return state;
    }, 120_000);
    const opened = await driver.exec(`
      const button = document.querySelector('.gsp-vs-export');
      if (!button || button.disabled) return false;
      button.click();
      return true;
    `);
    check(opened, 'no export button');
    await waitFor('the export dialog', async () => !!(await driver.find('.gsp-vs-modal')));
    const picked = await driver.exec(`
      const modal = document.querySelector('.gsp-vs-modal');
      const button = [...modal.querySelectorAll('.gsp-seg button')].find((node) => node.textContent.trim() === '720p');
      if (!button) return false;
      button.click();
      return true;
    `);
    check(picked, 'no 720p resolution button');
    const started = await driver.exec(`
      const modal = document.querySelector('.gsp-vs-modal');
      const button = [...modal.querySelectorAll('button')].find((node) => node.className.includes('is-primary'));
      if (!button || button.disabled) return false;
      button.click();
      return true;
    `);
    check(started, 'the export start button is disabled');
    await waitFor('the export to start', async () => !!(await driver.find('.gsp-vs-overlay.is-exporting')));
    const result = await waitFor('the export to finish', async () => {
      const state = await driver.exec(`
        return {
          name: document.querySelector('.gsp-vs-result-name')?.textContent ?? null,
          size: document.querySelector('.gsp-vs-result-size')?.textContent ?? null,
          error: document.querySelector('.gsp-vs-error')?.textContent ?? null,
          running: !!document.querySelector('.gsp-vs-overlay.is-exporting'),
        };
      `);
      if (state?.error) throw new Error(`export failed: ${state.error}`);
      return state && !state.running && state.name ? state : null;
    }, 5 * 60_000);
    check(/\.(webm|mp4)$/.test(result.name), `unexpected file name: ${result.name}`);
    return `${result.name} (${result.size})`;
  });

  await step('export file', async () => {
    const file = await waitFor('the downloaded file', async () => {
      const entries = readdirSync(downloadDir).filter((name) => /\.(webm|mp4)$/i.test(name));
      if (!entries.length) return null;
      const full = path.join(downloadDir, entries[0]);
      return statSync(full).size > 1024 ? full : null;
    }, 30_000);
    const head = readFileSync(file).subarray(0, 32);
    const hex = [...head.subarray(0, 4)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    // WebM/Matroska start with the EBML magic, MP4 with an `ftyp` brand box.
    check(hex === '1a45dfa3' || head.toString('latin1').includes('ftyp'), `unexpected file header: ${hex}`);
    return `${path.basename(file)}, ${(statSync(file).size / 1024).toFixed(0)} KiB, header ${hex}`;
  });

  await step('i18n ?lang=en', async () => {
    await driver.navigate(`${baseUrl}?debug=1&lang=en`);
    const state = await waitFor('the English UI', async () => {
      const value = await driver.exec(`
        return {
          lang: document.documentElement.lang,
          title: document.querySelector('.gsp-empty h3')?.textContent ?? '',
          label: document.querySelector('input[type=file]')?.getAttribute('aria-label') ?? '',
        };
      `);
      return value?.lang === 'en' ? value : null;
    });
    check(/drop a guitar pro score/i.test(state.title), `unexpected empty-state text: ${state.title}`);
    check(state.label === 'Open a score', `unexpected file input label: ${state.label}`);
    return `<html lang="en">, "${state.title}"`;
  });

  await step('i18n ?lang=zh', async () => {
    await driver.navigate(`${baseUrl}?debug=1&lang=zh`);
    const state = await waitFor('the Chinese UI', async () => {
      const value = await driver.exec(`
        return {
          lang: document.documentElement.lang,
          title: document.querySelector('.gsp-empty h3')?.textContent ?? '',
        };
      `);
      return value?.lang === 'zh-CN' ? value : null;
    });
    check(/拖到这里/.test(state.title), `unexpected empty-state text: ${state.title}`);
    return `<html lang="zh-CN">, "${state.title}"`;
  });

  await step('bad file recovery', async () => {
    // The page is fresh (?lang=zh, no score). A corrupt .gp5 must land in the
    // visible error state - toast + restored drop zone, no stuck spinner -
    // and a good file must still load on the same page afterwards.
    const input = await waitFor('the score file input', () => driver.find('input[type=file]'));
    const logStart = driverLog.length;
    await driver.setFileInput(input, garbageFixture);
    const failure = await waitFor('the load-error state', async () => {
      const value = await driver.exec(`
        return {
          error: document.querySelector('.gsp-error')?.textContent ?? '',
          empty: !!document.querySelector('.gsp-empty'),
          loading: !!document.querySelector('.gsp-loading'),
        };
      `);
      return value?.error ? value : null;
    }, 15_000);
    check(failure.empty, 'the drop zone is not back after the failed load');
    check(!failure.loading, 'the loading spinner is stuck after the failed load');
    const cleaned = await waitFor('failed api and file name cleanup', () => driver.exec(`
      const api = window.__gsp ? window.__gsp.getApi() : null;
      const song = document.querySelector('.gsp-song strong')?.textContent ?? '';
      return api === null && !song.includes('garbage.gp5') ? song : null;
    `), 10_000);
    check(!cleaned.includes('garbage.gp5'), `stale file name kept after failure: ${cleaned}`);
    // alphaTab routes the parse failure through `AlphaTabApi.onError`, which
    // logs it (Logger.error -> console.error) before the app catches the
    // throw. That line is expected; anything else in this window is not.
    await sleep(1_000);
    const expected = [
      /Score import failed/i,
      /An unexpected error occurred/i,
      /No compatible importer/i,
      /UnsupportedFormat/i,
    ];
    const newLines = driverLog
      .slice(logStart)
      .filter((line) => line.startsWith('JavaScript error:') || line.startsWith('console.error:'))
      .filter((line) => !IGNORED_CONSOLE.some((pattern) => pattern.test(line)));
    const unexpected = newLines.filter((line) => !expected.some((pattern) => pattern.test(line)));
    check(unexpected.length === 0, `unexpected console error during the bad load: ${unexpected.slice(0, 2).join(' || ')}`);
    // Recovery: the same input accepts a good file without a reload.
    await driver.setFileInput(input, fixture);
    await waitFor('the recovered score', async () => {
      const value = await driver.exec(`
        const api = window.__gsp ? window.__gsp.getApi() : null;
        return {
          bars: api?.score?.masterBars?.length ?? 0,
          svgs: document.querySelectorAll('.gsp-score-scroll svg').length,
          error: document.querySelector('.gsp-error')?.textContent ?? '',
        };
      `);
      return value?.bars === 3 && value.svgs > 0 && !value.error ? value : null;
    }, 30_000);
    // Move the console baseline past the expected parse-failure lines, so the
    // final strict "no console error" check is not weakened for anything else.
    consoleBaseline = driverLog.length;
    return `toast + drop zone restored, score recovered (${newLines.length} expected log line(s))`;
  });

  await step('external media speed', async () => {
    // Audio-sync mode with a real media element. The regression this guards:
    // alphaTab converts between user-domain and media-domain milliseconds
    // itself (dividing/multiplying by playbackSpeed), so the app must push
    // media.currentTime as-is and seek with the already-converted value.
    // A double conversion made the position advance at 2x wall at 0.5x speed
    // and seek to rate^2 spots.
    const mediaFixture = writeWavFixture(path.join(downloadDir, 'smoke-media.wav'), 10, 16_000);
    const mediaInput = await driver.find('input[accept="audio/*,video/*"]');
    check(!!mediaInput, 'the audio-sync file input is missing');
    await driver.setFileInput(mediaInput, mediaFixture);
    await waitFor('the external media to attach', async () => {
      const value = await driver.exec(`
        const api = window.__gsp ? window.__gsp.getApi() : null;
        const media = document.querySelector('.gsp-media-holder video');
        return {
          score: !!api?.score,
          media: media && media.readyState >= 1 && Number.isFinite(media.duration) && media.duration > 0,
        };
      `);
      return value?.score && value?.media ? value : null;
    }, 20_000);

    // 0.5x through the real speed control: open the settings panel first (the
    // speed select only exists while the panel is mounted), then drive the
    // React select via its native value setter + a change event. The right
    // cluster is [audio, tracks, settings, studio CTA] - the settings button
    // is second to last.
    await driver.exec(`
      const buttons = document.querySelectorAll('.gsp-player-right .gsp-player-btn');
      const settings = buttons[buttons.length - 2];
      if (!settings) return false;
      settings.click();
      return true;
    `);
    await waitFor('the settings panel', async () => {
      return driver.exec(`return !!document.getElementById('gsp-speed');`);
    }, 10_000);
    await driver.exec(`
      const select = document.getElementById('gsp-speed');
      if (!select) return false;
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
      setter.call(select, '0.5');
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    `);

    await waitFor('external playback to start', async () => {
      const value = await driver.exec(`
        const api = window.__gsp ? window.__gsp.getApi() : null;
        const media = document.querySelector('.gsp-media-holder video');
        if (!api || !media) return null;
        if (media.paused) { try { api.play(); } catch { /* not ready yet */ } }
        return !media.paused && media.currentTime > 0 ? true : null;
      `);
      return value;
    }, 20_000);

    const readClocks = `
      const api = window.__gsp.getApi();
      const media = document.querySelector('.gsp-media-holder video');
      return { pos: api.timePosition, media: media.currentTime, rate: media.playbackRate };
    `;
    const before = await driver.exec(readClocks);
    check(before.rate === 0.5, `media playbackRate is ${before.rate}, expected 0.5`);
    await sleep(3_000);
    const after = await driver.exec(readClocks);
    // The user-domain position must advance at wall-clock speed regardless of
    // the playback rate; the old double conversion advanced it at rate^-1.
    const advanced = after.pos - before.pos;
    check(Math.abs(advanced - 3_000) <= 700, `position advanced ${advanced.toFixed(0)} ms in 3 s (expected ~3000)`);
    const mediaAdvanced = after.media - before.media;
    check(Math.abs(mediaAdvanced - 1.5) <= 0.4, `media advanced ${mediaAdvanced.toFixed(2)} s in 3 s (expected ~1.5 at 0.5x)`);

    // Seek: user ms x rate = media seconds (the conversion belongs to
    // alphaTab; multiplying again lands at rate^2).
    await driver.exec(`window.__gsp.getApi().pause(); return true;`);
    await sleep(200);
    await driver.exec(`window.__gsp.getApi().timePosition = 2000; return true;`);
    await sleep(300);
    const seek = await driver.exec(readClocks);
    check(Math.abs(seek.media - 1.0) <= 0.15, `seek to 2000 user ms landed at media ${seek.media.toFixed(2)} s (expected 1.0 at 0.5x)`);

    // Calibrate at 0.5x speed: offset 1.5s + 2000 user ms * 0.5x = 2.5s media;
    // Calibrate must recover ~1.5s rather than dropping to 0.5s.
    await driver.exec(`
      const audioBtn = document.querySelectorAll('.gsp-player-right .gsp-player-btn')[0];
      if (!audioBtn) return false;
      audioBtn.click();
      return true;
    `);
    await waitFor('the audio offset input', () => driver.exec(`return !!document.getElementById('gsp-offset');`), 10_000);
    await driver.exec(`
      const input = document.getElementById('gsp-offset');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, '1.5');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    `);
    await sleep(150);
    await driver.exec(`window.__gsp.getApi().timePosition = 2000; return true;`);
    const beforeCalibrate = await waitFor('media seek to 2.5s with 1.5s offset', async () => {
      const state = await driver.exec(readClocks);
      return state && Math.abs(state.media - 2.5) <= 0.15 ? state : null;
    }, 10_000);
    await driver.exec(`
      const btn = document.getElementById('gsp-offset')?.parentElement?.querySelector('button');
      if (btn) btn.click();
      return !!btn;
    `);
    await sleep(200);
    const calibratedOffset = await driver.exec(`return Number(document.getElementById('gsp-offset')?.value ?? NaN);`);
    check(
      Math.abs(calibratedOffset - 1.5) <= 0.15,
      `calibrated offset at 0.5x was ${calibratedOffset}s (media=${beforeCalibrate.media.toFixed(2)}s, expected ~1.5s)`,
    );
    return `0.5x: position tracks wall clock, seek 2000 ms -> media 1.0 s, calibrate ${calibratedOffset.toFixed(2)}s`;
  });
}

// ---------------------------------------------------------------- console check

// Known-benign noise that lands in the same stdout stream as the page console.
const IGNORED_CONSOLE = [
  /ScriptProcessorNode/i, // alphaTab still builds one for live playback
  /has unknown featureId/i, // Firefox Nimbus experiment chatter (browser chrome)
  /unrecognized command line flag/i,
  /RenderCompositorSWGL/i,
  /^\[GFX/i,
];

function consoleCheck() {
  if (!consoleCaptured) {
    record(false, 'console', 'skipped: the browser console never reached geckodriver');
    return;
  }
  const noise = driverLog
    .slice(consoleBaseline)
    .filter((line) => line.startsWith('JavaScript error:') || line.startsWith('console.error:'))
    .filter((line) => !IGNORED_CONSOLE.some((pattern) => pattern.test(line)))
    // The capture self-test is not an app error.
    .filter((line) => !line.includes('smoke-console-selftest'));
  record(noise.length === 0, 'console', noise.length ? `${noise.length} error line(s): ${noise.slice(0, 3).join(' || ')}` : 'no console errors');
}

// ---------------------------------------------------------------- bootstrap

const startedAt = Date.now();
let fatal = null;

// Ctrl+C must not leave the server / geckodriver / Firefox running.
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    console.log('\ninterrupted - stopping the browser and the static server');
    stopChildren();
    setTimeout(() => process.exit(130), 500);
  });
}

try {
  await main();
} catch (error) {
  fatal = error;
  record(false, 'harness', error instanceof Error ? error.message : String(error));
} finally {
  // Let the browser quit before geckodriver goes away, otherwise the driver
  // leaves an orphaned Firefox behind.
  if (sessionDriver) await sessionDriver.deleteSession();
  consoleCheck();
  stopChildren();
  killFirefoxForProfile(profileDir);
  if (downloadDir) rmSync(downloadDir, { recursive: true, force: true });
}

const passed = results.filter((entry) => entry.ok).length;
const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);

console.log(`\n${failed ? 'FAIL' : 'OK'} \u2014 ${passed}/${results.length} checks in ${seconds}s`);

if (failed) {
  if (serverLog.trim()) console.log(`\n--- static server ---\n${serverLog.trim()}`);
  const tail = driverLog.slice(-40).join('\n');
  if (tail) console.log(`\n--- geckodriver tail ---\n${tail}`);
}
process.exit(failed ? 1 : 0);
