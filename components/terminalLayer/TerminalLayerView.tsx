/* eslint-disable @typescript-eslint/no-explicit-any */
import React, { memo, useEffect, useMemo, useState } from 'react';
import { Activity, FolderTree, Globe2, History, NotebookText, Palette, Play } from 'lucide-react';

import { TerminalLayerFocusSidebarSection } from './TerminalLayerFocusSidebarSection';
import { TerminalLayerSidePanelSection } from './TerminalLayerSidePanelSection';
import { TerminalLayerWorkspaceSection } from './TerminalLayerWorkspaceSection';
import { terminalLayerViewCtxEqual } from './terminalLayerViewMemo';
import {
  useTerminalHostTreeLayoutTransitionAnimated,
  useTerminalHostTreeLayoutWidth,
} from '../../application/state/terminalHostTreeStore';
import { TERMINAL_HOST_TREE_LEFT_TRANSITION } from '../../application/state/terminalHostTreeAnimation';
import { resolveTerminalLayerSurfaceStyle } from '../terminalPaneVisibility';
import type { PluginSidebarHostActions } from '../../application/state/usePluginTerminalSidebar';
import type { SidePanelTool } from '../../domain/sidePanelLayout';
import { useCompactViewport } from '../ui/use-compact-viewport';
import { useI18n } from '../../application/i18n/I18nProvider';
import {
  MOBILE_TERMINAL_NAV_HEIGHT,
  MobileTerminalNav,
  MobileTerminalToolSheet,
  type MobileTerminalNavTab,
} from './MobileTerminalNav';

type TerminalLayerViewContext = Record<string, any> & PluginSidebarHostActions;

export function getTerminalLayerViewStyle({
  isTerminalLayerVisible,
  hibernateHiddenTabs,
  hostTreeLayoutWidth,
  hostTreeLayoutAnimated,
  compactViewport = false,
}: {
  isTerminalLayerVisible: boolean;
  hibernateHiddenTabs: boolean;
  hostTreeLayoutWidth: number;
  hostTreeLayoutAnimated: boolean;
  compactViewport?: boolean;
}): React.CSSProperties {
  const surfaceStyle = resolveTerminalLayerSurfaceStyle(
    isTerminalLayerVisible,
    hibernateHiddenTabs,
  );
  return {
    ...surfaceStyle,
    left: compactViewport ? 0 : hostTreeLayoutWidth,
    transition: !compactViewport && isTerminalLayerVisible && hostTreeLayoutAnimated
      ? TERMINAL_HOST_TREE_LEFT_TRANSITION
      : 'none',
  };
}

function TerminalLayerViewInner({ ctx }: { ctx: TerminalLayerViewContext }) {
  const hostTreeLayoutWidth = useTerminalHostTreeLayoutWidth();
  const hostTreeLayoutAnimated = useTerminalHostTreeLayoutTransitionAnimated();
  const compactViewport = useCompactViewport();
  const { t } = useI18n();
  const [toolsOpen, setToolsOpen] = useState(false);

  useEffect(() => {
    if (!compactViewport) setToolsOpen(false);
  }, [compactViewport]);

  const sidePanelOpen = Boolean(ctx.isSidePanelOpenForCurrentTab);
  const activeSidePanelTab = sidePanelOpen ? (ctx.activeSidePanelTab as string | null) : null;
  const isAiActive = activeSidePanelTab === 'ai';
  const activeNavTab: MobileTerminalNavTab = toolsOpen
    ? 'tools'
    : isAiActive
      ? 'ai'
      : sidePanelOpen
        ? 'tools'
        : 'terminal';

  const mobileTools = useMemo(() => [
    { id: 'sftp', label: t('terminal.layer.sftp'), icon: <FolderTree size={16} /> },
    { id: 'browser', label: t('terminal.browser.title'), icon: <Globe2 size={16} /> },
    { id: 'scripts', label: t('terminal.layer.scripts'), icon: <Play size={16} /> },
    { id: 'history', label: t('terminal.layer.history'), icon: <History size={16} /> },
    { id: 'theme', label: t('terminal.layer.theme'), icon: <Palette size={16} /> },
    { id: 'system', label: t('terminal.layer.system'), icon: <Activity size={16} /> },
    { id: 'notes', label: t('terminal.layer.notes'), icon: <NotebookText size={16} /> },
  ], [t]);

  const handleMobileShowTerminal = () => {
    setToolsOpen(false);
    if (sidePanelOpen) ctx.handleCloseSidePanel?.();
  };
  const handleMobileShowAI = () => {
    setToolsOpen(false);
    if (!isAiActive) ctx.handleOpenAI?.();
  };
  const handleMobileShowTools = () => {
    setToolsOpen((current) => !current);
  };
  const handleMobileSelectTool = (toolId: string) => {
    setToolsOpen(false);
    if (activeSidePanelTab !== toolId) ctx.handleSwitchSidePanelTab?.(toolId as SidePanelTool);
  };

  const isBottomDock = ctx.sidePanelPosition === 'bottom';
  const stackTerminalColumn = compactViewport || isBottomDock;
  const workspaceTouchesBottom = !compactViewport
    && !ctx.isComposeBarOpen
    && !(ctx.isSidePanelOpenForCurrentTab && isBottomDock);
  const workspaceTouchesLeft = !compactViewport
    && hostTreeLayoutWidth <= 0
    && !ctx.isFocusMode
    && !(ctx.isSidePanelOpenForCurrentTab && ctx.sidePanelPosition === 'left');
  const workspaceTouchesRight = !compactViewport
    && !(ctx.isSidePanelOpenForCurrentTab && ctx.sidePanelPosition === 'right');

  return (
    <div
      ref={ctx.workspaceOuterRef}
      className={`absolute inset-0 bg-background flex min-h-0${stackTerminalColumn ? ' flex-col' : ''}`}
      data-section="terminal-workspace"
      data-compact-viewport={compactViewport ? 'true' : undefined}
      inert={ctx.isTerminalLayerVisible ? undefined : true}
      style={{
        ...getTerminalLayerViewStyle({
          isTerminalLayerVisible: ctx.isTerminalLayerVisible,
          hibernateHiddenTabs: ctx.hibernateHiddenTabs,
          hostTreeLayoutWidth,
          hostTreeLayoutAnimated,
          compactViewport,
        }),
        ...(compactViewport
          ? { '--terminal-mobile-nav-height': MOBILE_TERMINAL_NAV_HEIGHT }
          : {}),
        '--workspace-corner-bl-radius': workspaceTouchesBottom && workspaceTouchesLeft
          ? 'var(--window-corner-radius)'
          : '0px',
        '--workspace-corner-br-radius': workspaceTouchesBottom && workspaceTouchesRight
          ? 'var(--window-corner-radius)'
          : '0px',
      } as React.CSSProperties}
    >
      {/* Keep TerminalLayerSidePanelSection at a stable tree position (first
          child) so cycling between side and bottom docks reorders it via flex
          `order` instead of unmounting/recreating it. The wrapper below uses
          `display: contents` in side-dock mode so its children participate in
          the outer flex row exactly like direct children. */}
      <TerminalLayerSidePanelSection ctx={ctx} />
      <div
        data-section="terminal-workspace-row"
        className={stackTerminalColumn ? 'flex min-h-0 w-full flex-1' : 'contents'}
        style={compactViewport
          ? { paddingBottom: 'var(--terminal-mobile-nav-height)' }
          : undefined}
      >
        <TerminalLayerFocusSidebarSection ctx={ctx} />
        <TerminalLayerWorkspaceSection ctx={ctx} />
      </div>
      {compactViewport && (
        <>
          <MobileTerminalToolSheet
            open={toolsOpen}
            title={t('ai.chat.toolLabel')}
            closeLabel={t('common.close')}
            tools={mobileTools.map((tool) => ({
              ...tool,
              active: activeSidePanelTab === tool.id,
            }))}
            onSelectTool={handleMobileSelectTool}
            onClose={() => setToolsOpen(false)}
          />
          <MobileTerminalNav
            activeTab={activeNavTab}
            labels={{
              terminal: t('common.terminal'),
              ai: t('terminal.layer.aiChat'),
              tools: t('ai.chat.toolLabel'),
            }}
            onShowTerminal={handleMobileShowTerminal}
            onShowAI={handleMobileShowAI}
            onShowTools={handleMobileShowTools}
          />
        </>
      )}
    </div>
  );
}

export const TerminalLayerView = memo(
  TerminalLayerViewInner,
  (prev, next) => terminalLayerViewCtxEqual(prev.ctx, next.ctx),
);
TerminalLayerView.displayName = 'TerminalLayerView';
