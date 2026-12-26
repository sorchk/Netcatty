import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nProvider } from "../application/i18n/I18nProvider.tsx";
import {
  STORAGE_KEY_VAULT_SIDEBAR_COLLAPSED,
  STORAGE_KEY_VAULT_SIDEBAR_WIDTH,
} from "../infrastructure/config/storageKeys.ts";
import type { Host, SSHKey } from "../types.ts";
import { installDomEnvironment } from "./test-support/renderReactDom.tsx";
import { TooltipProvider } from "./ui/tooltip.tsx";

const fallbackKey: SSHKey = {
  id: "key-1",
  label: "Fallback key",
  type: "ED25519",
  privateKey: "",
  source: "generated",
  category: "key",
  created: 1,
};

const sidebarWidthFromMarkup = (env: { window: Window & typeof globalThis }, markup: string) => {
  const container = env.window.document.createElement("div");
  container.innerHTML = markup;
  const sidebar = container.querySelector<HTMLElement>('[data-section="vault-sidebar"]');
  assert.ok(sidebar, "vault sidebar should render");
  return sidebar.style.width;
};

test("vault sidebar auto-collapses on compact viewports even with stored expanded settings", async (t) => {
  const env = installDomEnvironment();
  const previousLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: env.window.localStorage,
  });
  Object.defineProperty(env.window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: query === "(max-width: 767px)",
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
  env.window.localStorage.clear();
  env.window.localStorage.setItem(STORAGE_KEY_VAULT_SIDEBAR_COLLAPSED, "false");
  env.window.localStorage.setItem(STORAGE_KEY_VAULT_SIDEBAR_WIDTH, "208");
  t.after(() => {
    if (previousLocalStorage) {
      Object.defineProperty(globalThis, "localStorage", previousLocalStorage);
    } else {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    }
    env.cleanup();
  });

  const { VaultView } = await import("./VaultView.tsx");
  const noop = () => {};
  const hosts: Host[] = [];

  const markup = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      {
        locale: "en",
        children: React.createElement(
          TooltipProvider,
          null,
          React.createElement(VaultView, {
            hosts,
            keys: [],
            identities: [],
            proxyProfiles: [],
            snippets: [],
            snippetPackages: [],
            customGroups: [],
            knownHosts: [],
            managedSources: [],
            sessionCount: 0,
            hotkeyScheme: "mac",
            keyBindings: [],
            terminalThemeId: "default",
            terminalFontSize: 14,
            onOpenSettings: noop,
            onOpenQuickSwitcher: noop,
            onCreateLocalTerminal: noop,
            onDeleteHost: noop,
            onConnect: noop,
            onUpdateHosts: noop,
            onUpdateKeys: noop,
            onImportOrReuseKey: () => fallbackKey,
            onUpdateIdentities: noop,
            onUpdateProxyProfiles: noop,
            onUpdateSnippets: noop,
            onUpdateSnippetPackages: noop,
            onUpdateCustomGroups: noop,
            onUpdateKnownHosts: noop,
            onUpdateManagedSources: noop,
            onReadPersistedHosts: async () => hosts,
            onReadPersistedManagedSources: () => [],
            onCommitPluginImporterData: async () => 0,
            onCommitVaultImportTransaction: async () => ({
              status: "persisted" as const,
              groups: [],
              sources: [],
              groupConfigs: [],
            }),
            onCommitVaultGroupMutation: async (mutate) => mutate({
              groups: [],
              configs: [],
              hosts,
              managedSources: [],
              snippets: [],
            }),
            onConvertKnownHost: noop,
            onOpenLogView: noop,
            groupConfigs: [],
            onUpdateGroupConfigs: noop,
            showRecentHosts: false,
            showOnlyUngroupedHostsInRoot: false,
          }),
        ),
      },
    ),
  );

  assert.equal(sidebarWidthFromMarkup(env, markup), "56px");
});
