import React from 'react';
import { LayoutGrid, Sparkles, TerminalSquare } from 'lucide-react';
import { cn } from '../../lib/utils';

export const MOBILE_TERMINAL_NAV_HEIGHT = 'calc(3.25rem + env(safe-area-inset-bottom))';

export type MobileTerminalNavTab = 'terminal' | 'ai' | 'tools';

export interface MobileTerminalNavLabels {
  terminal: string;
  ai: string;
  tools: string;
}

interface MobileTerminalNavProps {
  activeTab: MobileTerminalNavTab;
  labels: MobileTerminalNavLabels;
  onShowTerminal: () => void;
  onShowAI: () => void;
  onShowTools: () => void;
}

const navButtonClass = 'flex min-w-0 flex-col items-center justify-center gap-0.5 px-2 text-[11px] leading-none transition-colors';

export const MobileTerminalNav: React.FC<MobileTerminalNavProps> = ({
  activeTab,
  labels,
  onShowTerminal,
  onShowAI,
  onShowTools,
}) => {
  return (
    <nav
      aria-label={labels.tools}
      data-section="mobile-terminal-nav"
      className="absolute inset-x-0 bottom-0 z-[60] border-t border-border/60 bg-background/95 backdrop-blur"
      style={{
        height: MOBILE_TERMINAL_NAV_HEIGHT,
        paddingBottom: 'env(safe-area-inset-bottom)',
      }}
    >
      <div className="grid h-[3.25rem] grid-cols-3">
        <button
          type="button"
          data-mobile-nav-tab="terminal"
          data-active={activeTab === 'terminal' ? 'true' : 'false'}
          aria-current={activeTab === 'terminal' ? 'page' : undefined}
          className={cn(navButtonClass, activeTab === 'terminal' ? 'text-primary' : 'text-muted-foreground')}
          onClick={onShowTerminal}
        >
          <TerminalSquare size={17} aria-hidden="true" />
          <span className="truncate">{labels.terminal}</span>
        </button>
        <button
          type="button"
          data-mobile-nav-tab="ai"
          data-active={activeTab === 'ai' ? 'true' : 'false'}
          aria-current={activeTab === 'ai' ? 'page' : undefined}
          className={cn(navButtonClass, activeTab === 'ai' ? 'text-primary' : 'text-muted-foreground')}
          onClick={onShowAI}
        >
          <Sparkles size={17} aria-hidden="true" />
          <span className="truncate">{labels.ai}</span>
        </button>
        <button
          type="button"
          data-mobile-nav-tab="tools"
          data-active={activeTab === 'tools' ? 'true' : 'false'}
          aria-current={activeTab === 'tools' ? 'page' : undefined}
          className={cn(navButtonClass, activeTab === 'tools' ? 'text-primary' : 'text-muted-foreground')}
          onClick={onShowTools}
        >
          <LayoutGrid size={17} aria-hidden="true" />
          <span className="truncate">{labels.tools}</span>
        </button>
      </div>
    </nav>
  );
};

export interface MobileTerminalToolItem {
  id: string;
  label: string;
  icon: React.ReactNode;
  active: boolean;
}

interface MobileTerminalToolSheetProps {
  open: boolean;
  title: string;
  closeLabel: string;
  tools: MobileTerminalToolItem[];
  onSelectTool: (id: string) => void;
  onClose: () => void;
}

export const MobileTerminalToolSheet: React.FC<MobileTerminalToolSheetProps> = ({
  open,
  title,
  closeLabel,
  tools,
  onSelectTool,
  onClose,
}) => {
  if (!open) return null;
  return (
    <div className="absolute inset-0 z-50" data-section="mobile-terminal-tool-sheet">
      <button
        type="button"
        aria-label={closeLabel}
        className="absolute inset-0 bg-background/55 backdrop-blur-[1px]"
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="absolute inset-x-0 flex max-h-[60%] flex-col overflow-hidden rounded-t-xl border-t border-border/60 bg-background shadow-2xl"
        style={{ bottom: MOBILE_TERMINAL_NAV_HEIGHT }}
      >
        <div className="flex h-10 shrink-0 items-center justify-between border-b border-border/50 px-3">
          <span className="text-sm font-medium">{title}</span>
          <button
            type="button"
            aria-label={closeLabel}
            className="grid h-8 w-8 place-items-center rounded-md text-muted-foreground hover:bg-muted/60"
            onClick={onClose}
          >
            <span aria-hidden="true" className="text-lg leading-none">×</span>
          </button>
        </div>
        <div className="grid grid-cols-2 gap-2 overflow-y-auto p-3">
          {tools.map((tool) => (
            <button
              key={tool.id}
              type="button"
              data-mobile-tool={tool.id}
              data-active={tool.active ? 'true' : 'false'}
              className={cn(
                'flex h-12 min-w-0 items-center gap-2 rounded-lg border px-3 text-left text-sm transition-colors',
                tool.active
                  ? 'border-primary/50 bg-primary/10 text-primary'
                  : 'border-border/60 text-foreground hover:bg-muted/50',
              )}
              onClick={() => onSelectTool(tool.id)}
            >
              <span className="shrink-0" aria-hidden="true">{tool.icon}</span>
              <span className="truncate">{tool.label}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
