// Real-host check: does a pi-tps notification survive the TUI's rebuild?
//
// Why this exists as a script rather than a vitest case: the defect it pins is
// a *lifecycle* interaction between an extension notification and the
// interactive mode's chat container, so it can only be observed with the real
// InteractiveMode. Unit tests that call the extension's handlers directly drive
// the extension and nothing else — which is exactly how the compaction line
// passed its tests for a month while never appearing on screen.
//
// The mechanism (pi ≤ 1.7.0, modes/interactive/interactive-mode.js): pi emits
// the extension event `session_compact` *before* its internal `compaction_end`,
// and the `compaction_end` handler calls `chatContainer.clear()` and re-renders
// the session, then appends its own "Compacted from N tokens" notice. An
// extension's `ctx.ui.notify(msg, 'info')` is `showStatus(msg)` — a line added
// to that same container. So a notification issued synchronously from a
// `session_compact` handler is drawn and erased inside one task: the extension
// fires, the message is real, the user never sees it.
//
// Hence the assertions below, both directions:
//   · the per-turn status line drawn mid-run *is* in the chat (the harness can
//     see notifications at all — a false green would otherwise be possible);
//   · the compaction line is still in the chat *after* the rebuild completes.
//
// Runs headless: InteractiveMode takes an injected `terminal`, so a fake
// Terminal stands in for the TTY and the transcript is read straight off the
// chat container's render() output. No pty, no tmux, nothing to attach to.
//
// Usage:
//   node scripts/test-tui-compaction.mjs                    # pinned dev host
//   PI1_HOST_PACKAGE=<pi package dir> node scripts/test-tui-compaction.mjs
//   PI1_HOST_ENTRY=bundle ...                               # bundled runtime
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(new URL(import.meta.url).pathname), '..');
const hostEntry =
  process.env.PI1_HOST_ENTRY === 'bundle' ? 'dist/bundle/index.js' : 'dist/index.js';
// Default host: the pinned dev dependency; PI1_HOST_PACKAGE points at an
// installed Pi (e.g. the version actually running) to check against it.
const host = process.env.PI1_HOST_PACKAGE
  ? resolve(process.env.PI1_HOST_PACKAGE)
  : dirname(dirname(fileURLToPath(import.meta.resolve('@earendil-works/pi-coding-agent'))));

const home = await mkdtemp(join(tmpdir(), 'pi-tps-tui-home-'));
const cwd = await mkdtemp(join(tmpdir(), 'pi-tps-tui-cwd-'));
const previousCwd = process.cwd();
process.env.PI_CODING_AGENT_DIR = home;
// Pin the clock format so the expected `at 14:23` does not depend on the
// machine's locale (Node's default locale follows LANG → en-US on most CI).
// `??=` keeps an explicit value in the caller's environment useful: run with
// PI_TPS_CLOCK=12 to see the 12-hour rendering on the real TUI.
process.env.PI_TPS_CLOCK ??= '24';
process.env.PI_SWARM_SPAWNED = '1'; // no reason-harness service
process.env.PI_OFFLINE = '1';
process.env.TERM = 'xterm-256color';
process.chdir(cwd); // keep any stray session files in the disposable fixture
const previousFetch = globalThis.fetch;
globalThis.fetch = async () => new Response('', { status: 503 }); // offline

/** Strip ANSI CSI/OSC sequences so the transcript reads as plain text. */
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(\u0007|\u001b\\)/g;
const strip = (line) => line.replace(ANSI, '');

let mode;
let failed = false;
try {
  const sdk = await import(pathToFileURL(join(host, hostEntry)).href);
  // The host's own pi-ai, so the faux provider matches the host under test
  // (same trick as test-pi-compat.mjs resolving pi-ai from the host package).
  const faux = await import(
    pathToFileURL(join(host, '..', 'pi-ai', 'dist', 'providers', 'faux.js')).href
  );

  const settingsManager = sdk.SettingsManager.inMemory({
    packages: [root], // load the real extension from this repo
    compaction: { enabled: true, keepRecentTokens: 200 },
    retry: { enabled: false },
  });
  const resourceLoader = new sdk.DefaultResourceLoader({
    cwd,
    agentDir: home,
    settingsManager,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
  });
  const provider = faux.fauxProvider({
    provider: 'pi-tps-tui',
    api: 'pi-tps-tui-api',
    models: [{ id: 'fake', name: 'Fake', reasoning: false }],
  });
  const modelRuntime = await sdk.ModelRuntime.create({
    authPath: join(home, 'auth.json'),
    modelsPath: null,
    refreshOnCreate: false,
  });
  modelRuntime.registerNativeProvider(provider.provider);
  await resourceLoader.reload();

  const loaded = resourceLoader.getExtensions();
  assert.deepEqual(loaded.errors, [], 'extension loads without errors');
  assert(
    loaded.extensions.some((e) => e.resolvedPath.startsWith(root)),
    'this repo provides the loaded extension'
  );

  const { session } = await sdk.createAgentSession({
    cwd,
    agentDir: home,
    resourceLoader,
    modelRuntime,
    model: modelRuntime.getModel('pi-tps-tui', 'fake'),
    settingsManager,
    sessionManager: sdk.SessionManager.inMemory(cwd),
    noTools: 'all',
  });
  const extensionErrors = [];
  session.extensionRunner.onError((error) => extensionErrors.push(error));

  const services = {
    cwd,
    agentDir: home,
    modelRuntime,
    settingsManager,
    resourceLoader,
    diagnostics: [],
  };
  const runtime = new sdk.AgentSessionRuntime(
    session,
    services,
    async () => {
      throw new Error('runtime recreation is not exercised here');
    },
    []
  );

  // Minimal pi-tui Terminal: the harness never reads input and never needs a
  // real screen, it only needs InteractiveMode to render into components.
  class HeadlessTerminal {
    writes = [];
    start() {}
    stop() {}
    async drainInput() {}
    write(data) {
      this.writes.push(data);
    }
    get columns() {
      return 120;
    }
    get rows() {
      return 50;
    }
    get kittyProtocolActive() {
      return false;
    }
    moveBy() {}
    hideCursor() {}
    showCursor() {}
    clearLine() {}
    clearFromCursor() {}
    clearScreen() {}
    setTitle() {}
    setProgress() {}
    setProgramStatus() {}
  }

  mode = new sdk.InteractiveMode(runtime, { terminal: new HeadlessTerminal(), tuiMode: 'main' });
  await mode.init();

  /** Plain-text lines currently rendered in the chat area. */
  const chat = () =>
    mode.chatContainer
      .render(120)
      .map(strip)
      .filter((line) => line.trim().length > 0);

  // Enough context that prepareCompaction finds a history slice to summarize:
  // the cut point keeps ~keepRecentTokens, so each reply must be far bigger.
  const filler = 'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor. ';
  for (let i = 0; i < 3; i++) {
    provider.setResponses([faux.fauxAssistantMessage(filler.repeat(120 * (i + 1)))]);
    await session.prompt(`Message ${i}: write a long essay.`);
  }
  await session.waitForIdle();

  // (a) The harness can observe notifications at all: the per-turn line from
  // turn_end is a status line in the same container.
  assert.ok(
    chat().some((line) => line.includes('TPS')),
    `per-turn notification should be visible in the chat; got: ${chat().slice(-3).join(' | ')}`
  );

  // Manual /compact. Two summarization calls may be issued (history + split
  // turn prefix), so queue more responses than the expected minimum.
  provider.setResponses([
    faux.fauxAssistantMessage('Summary: everything happened.'),
    faux.fauxAssistantMessage('Checkpoint: turn prefix.'),
    faux.fauxAssistantMessage('Spare.'),
  ]);
  await session.compact();
  // Let the deferred notification's macrotask run, plus a render tick.
  await new Promise((resolve) => setTimeout(resolve, 50));

  const after = chat();
  assert.ok(
    after.some((line) => line.includes('Compacted from')),
    'pi renders its own compaction notice (the rebuild really happened)'
  );

  // (b) The regression this script exists for: pi-tps' compaction line must
  // still be on screen after that rebuild, with its wall time, tokens, reason
  // and completion clock.
  const line = after.find((l) => l.includes('compacted:'));
  assert.ok(
    line,
    `pi-tps compaction line missing from the chat after the post-compaction rebuild; tail: ${after
      .slice(-4)
      .join(' | ')}`
  );
  // The renderer pads each line to the terminal width, so anchor on the
  // trimmed text — the completion clock must really be the last field.
  assert.match(line.trimEnd(), /compacted: .+ · (manual|threshold|overflow) · at \d{2}:\d{2}$/);

  assert.deepEqual(extensionErrors, [], 'no extension handler errors');

  console.log(
    JSON.stringify({
      check: 'tui-compaction-notice',
      host: `${sdk.VERSION}`,
      hostEntry,
      line: line.trim(),
      ok: true,
    })
  );
} catch (error) {
  failed = true;
  console.error(`FAILED tui-compaction-notice: ${error?.message ?? error}`);
  if (error?.stack) console.error(error.stack.split('\n').slice(1, 4).join('\n'));
} finally {
  mode?.stop?.();
  process.chdir(previousCwd);
  globalThis.fetch = previousFetch;
  await rm(home, { recursive: true, force: true });
  await rm(cwd, { recursive: true, force: true });
  process.exitCode = failed ? 1 : 0;
}
