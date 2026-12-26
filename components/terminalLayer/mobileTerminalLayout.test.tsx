import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { MobileTerminalNav, MobileTerminalToolSheet } from './MobileTerminalNav';
import {
  createDomRenderer,
  dispatchDomEvent,
  installDomEnvironment,
} from '../test-support/renderReactDom';

function installBrowserGlobals(env: ReturnType<typeof installDomEnvironment>) {
  for (const [key, value] of [
    ['localStorage', env.window.localStorage],
    ['sessionStorage', env.window.sessionStorage],
  ] as const) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
}

test('compact terminal layer ignores the host tree offset and keeps desktop offset unchanged', async (t) => {
  const env = installDomEnvironment();
  installBrowserGlobals(env);
  t.after(() => env.cleanup());
  const { getTerminalLayerViewStyle } = await import('./TerminalLayerView');
  const base = {
    isTerminalLayerVisible: true,
    hibernateHiddenTabs: false,
    hostTreeLayoutWidth: 240,
    hostTreeLayoutAnimated: true,
  };
  assert.equal(getTerminalLayerViewStyle({ ...base, compactViewport: true }).left, 0);
  assert.equal(getTerminalLayerViewStyle({ ...base, compactViewport: true }).transition, 'none');
  assert.equal(getTerminalLayerViewStyle(base).left, 240);
  assert.equal(getTerminalLayerViewStyle(base).transition, 'left 220ms cubic-bezier(0.4, 0, 0.2, 1)');
});

test('compact side panel shell fills the layer above the mobile nav', async (t) => {
  const env = installDomEnvironment();
  installBrowserGlobals(env);
  t.after(() => env.cleanup());
  const { getTerminalSidePanelShellStyle } = await import('./TerminalLayerSidePanelSection');
  const compact = getTerminalSidePanelShellStyle({
    compactViewport: true,
    isBottomDock: false,
    shellSize: 420,
    availableSurfaceWidth: 390,
    availableSurfaceHeight: 700,
  });
  assert.equal(compact.position, 'absolute');
  assert.equal(compact.left, 0);
  assert.equal(compact.right, 0);
  assert.equal(compact.bottom, 'var(--terminal-mobile-nav-height, 0px)');
  assert.equal(compact.width, 'auto');

  const desktop = getTerminalSidePanelShellStyle({
    compactViewport: false,
    isBottomDock: false,
    shellSize: 420,
    availableSurfaceWidth: 1400,
    availableSurfaceHeight: 800,
  });
  assert.equal(desktop.position, undefined);
  assert.equal(desktop.width, 420);
});

test('mobile terminal nav exposes three touch tabs and reports selections', async (t) => {
  const env = installDomEnvironment();
  installBrowserGlobals(env);
  const renderer = await createDomRenderer(env.document);
  t.after(async () => {
    await renderer.unmount();
    env.cleanup();
  });
  const calls: string[] = [];
  const render = (activeTab: 'terminal' | 'ai' | 'tools') => renderer.render(
    <MobileTerminalNav
      activeTab={activeTab}
      labels={{ terminal: 'Terminal', ai: 'AI', tools: 'Tools' }}
      onShowTerminal={() => calls.push('terminal')}
      onShowAI={() => calls.push('ai')}
      onShowTools={() => calls.push('tools')}
    />,
  );

  await render('ai');
  const nav = env.document.querySelector<HTMLElement>('[data-section="mobile-terminal-nav"]')!;
  assert.ok(nav);
  const buttons = Array.from(nav.querySelectorAll<HTMLButtonElement>('[data-mobile-nav-tab]'));
  assert.deepEqual(buttons.map((button) => button.dataset.mobileNavTab), ['terminal', 'ai', 'tools']);
  assert.equal(buttons[1].getAttribute('aria-current'), 'page');
  assert.equal(buttons[1].dataset.active, 'true');

  for (const button of buttons) {
    await dispatchDomEvent(button, new env.window.MouseEvent('click', { bubbles: true }));
  }
  assert.deepEqual(calls, ['terminal', 'ai', 'tools']);
});

test('mobile tool sheet closes without changing tool and selects an active tool', async (t) => {
  const env = installDomEnvironment();
  installBrowserGlobals(env);
  const renderer = await createDomRenderer(env.document);
  t.after(async () => {
    await renderer.unmount();
    env.cleanup();
  });
  const selected: string[] = [];
  let closed = 0;
  await renderer.render(
    <MobileTerminalToolSheet
      open
      title="Tools"
      closeLabel="Close"
      tools={[
        { id: 'sftp', label: 'SFTP', icon: <span />, active: false },
        { id: 'ai', label: 'AI', icon: <span />, active: true },
      ]}
      onSelectTool={(id) => selected.push(id)}
      onClose={() => { closed += 1; }}
    />,
  );
  const sheet = env.document.querySelector<HTMLElement>('[data-section="mobile-terminal-tool-sheet"]')!;
  assert.ok(sheet);
  assert.equal(sheet.querySelector('[role="dialog"]')?.getAttribute('aria-modal'), 'true');
  assert.equal(sheet.querySelector<HTMLElement>('[data-mobile-tool="ai"]')?.dataset.active, 'true');

  const toolButtons = Array.from(sheet.querySelectorAll<HTMLButtonElement>('[data-mobile-tool]'));
  for (const button of toolButtons) {
    await dispatchDomEvent(button, new env.window.MouseEvent('click', { bubbles: true }));
  }
  assert.deepEqual(selected, ['sftp', 'ai']);
  await dispatchDomEvent(sheet.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!, new env.window.MouseEvent('click', { bubbles: true }));
  assert.equal(closed, 1);
});
