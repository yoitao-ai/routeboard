/** Accessible Stops / Fleet / Setup tablist: arrows move and activate, Home/End jump to the ends. */
import { useRef, type KeyboardEvent, type ReactNode } from 'react';

export const TABS = [
  { id: 'stops', label: 'Stops' },
  { id: 'fleet', label: 'Fleet' },
  { id: 'setup', label: 'Setup' },
] as const;
export type Tab = (typeof TABS)[number]['id'];

export function SidePanel({ tab, onTab, children }: { tab: Tab; onTab: (tab: Tab) => void; children: ReactNode }) {
  const buttons = useRef(new Map<Tab, HTMLButtonElement>());
  const onKeyDown = (event: KeyboardEvent) => {
    const index = TABS.findIndex(item => item.id === tab);
    const next = ({ ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: TABS.length - 1 } as Record<string, number>)[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const target = TABS[(next + TABS.length) % TABS.length]!.id;
    onTab(target);
    buttons.current.get(target)?.focus();
  };
  return (
    <aside aria-label="Planning setup"
      className="sticky top-3 flex max-h-[calc(100vh-24px)] min-w-0 flex-col rounded-lg border border-line bg-white max-xl:static max-xl:max-h-[520px]">
      <div role="tablist" aria-label="Planning setup sections" className="flex border-b border-line-soft px-2" onKeyDown={onKeyDown}>
        {TABS.map(item => (
          <button key={item.id} ref={node => { if (node) buttons.current.set(item.id, node); }} type="button" role="tab"
            id={`tab-${item.id}`} aria-controls="panel" aria-selected={tab === item.id} tabIndex={tab === item.id ? 0 : -1}
            onClick={() => onTab(item.id)}
            className="cursor-pointer border-b-2 border-transparent px-2.5 pt-[11px] pb-[9px] text-[13px] font-semibold text-muted aria-selected:border-ink aria-selected:text-ink">
            {item.label}
          </button>
        ))}
      </div>
      <div id="panel" role="tabpanel" aria-labelledby={`tab-${tab}`} tabIndex={0} className="overflow-auto px-3 pt-2.5 pb-3">
        {children}
      </div>
    </aside>
  );
}
