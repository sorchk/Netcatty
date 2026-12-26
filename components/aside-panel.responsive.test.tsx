import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { AsidePanel } from './ui/aside-panel';
import { COMPACT_VIEWPORT_MEDIA_QUERY } from './ui/use-compact-viewport';
import { createDomRenderer, installDomEnvironment, runWithAct } from './test-support/renderReactDom';

async function compactFixture(t: test.TestContext) {
  const env = installDomEnvironment();
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: env.window.localStorage });
  env.window.localStorage.setItem('desired-width', '720');

  let matches = true;
  const listeners = new Set<() => void>();
  const mediaQuery = {
    get matches() { return matches; },
    media: COMPACT_VIEWPORT_MEDIA_QUERY,
    addEventListener: (_event: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_event: string, listener: () => void) => listeners.delete(listener),
  };
  Object.defineProperty(env.window, 'matchMedia', { configurable: true, value: () => mediaQuery });

  const renderer = await createDomRenderer(env.document);
  const render = () => renderer.render(
    <AsidePanel
      open
      onClose={() => {}}
      title="Editor"
      layout="inline"
      resizable
      persistWidthStorageKey="desired-width"
      resizeAriaLabel="Resize details"
      dataSection="test-panel"
    >
      Content
    </AsidePanel>,
  );
  await render();

  t.after(async () => {
    await renderer.unmount();
    if (previousStorage) Object.defineProperty(globalThis, 'localStorage', previousStorage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
    env.cleanup();
  });

  return {
    panel: () => env.document.querySelector<HTMLElement>('[data-section="test-panel"]')!,
    setCompact(next: boolean) {
      matches = next;
      return runWithAct(() => {
        for (const listener of listeners) listener();
      });
    },
  };
}

test('inline panels become full-width overlays on compact viewports', async (t) => {
  const f = await compactFixture(t);
  const panel = f.panel();

  assert.match(panel.className, /\babsolute\b/);
  assert.match(panel.className, /\bleft-0\b/);
  assert.doesNotMatch(panel.className, /\brelative\b/);
  assert.equal(panel.style.width, '100%');
  assert.equal(panel.hasAttribute('data-native-view-occluder'), true);
  assert.equal(panel.querySelector('[role="separator"]'), null, 'compact overlay must not expose a resize handle');
});

test('inline panels return to the resizable split layout when the viewport widens', async (t) => {
  const f = await compactFixture(t);
  await f.setCompact(false);
  const panel = f.panel();

  assert.match(panel.className, /\brelative\b/);
  assert.match(panel.className, /\bshrink-0\b/);
  assert.equal(panel.style.width, 'min(720px, var(--aside-inline-max-width, 720px))');
  assert.ok(panel.querySelector('[role="separator"]'), 'desktop inline panel keeps its resize handle');
});
