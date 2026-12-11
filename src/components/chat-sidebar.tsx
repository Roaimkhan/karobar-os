'use client';

import { useEffect, useState } from 'react';
import { statusOf, type AgentSession } from '@/lib/agent-sessions';

/**
 * The collapsible chat/product sidebar for /agent.
 *
 * Dark obsidian-slate, one panel: a New Chat button, two tabs (Chats, Products)
 * and a compact list under each. Collapsed it is a narrow rail; on small screens
 * it becomes a drawer over the surface instead of squeezing the composer.
 */
export function ChatSidebar({
  sessions,
  activeId,
  open,
  onToggle,
  onNewChat,
  onSelect,
  onDelete,
  onOpenProduct,
}: {
  sessions: AgentSession[];
  activeId: string | null;
  open: boolean;
  onToggle: () => void;
  onNewChat: () => void;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
  onOpenProduct: (url: string) => void;
}) {
  const [tab, setTab] = useState<'chats' | 'products'>('chats');
  const [isMobile, setIsMobile] = useState(false);
  const [drawer, setDrawer] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 1023px)');
    const sync = () => setIsMobile(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  const expanded = isMobile ? drawer : open;
  const products = sessions.filter((s) => s.productId || s.generatedStudioImages.length > 0);

  // --- Collapsed rail -------------------------------------------------------
  if (!expanded) {
    return (
      <>
        {isMobile && null}
        <button
          type="button"
          onClick={() => (isMobile ? setDrawer(true) : onToggle())}
          title="Open chats"
          aria-label="Open chats"
          className="fixed left-16 top-4 z-40 hidden sm:flex h-9 w-9 items-center justify-center rounded-xl border border-white/10 bg-[#131622]/90 text-slate-300 backdrop-blur-md hover:text-white hover:bg-[#191d2e] transition-colors cursor-pointer"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M4 6h16M4 12h10M4 18h13" strokeLinecap="round" />
          </svg>
        </button>
      </>
    );
  }

  const panel = (
    <div className="flex h-full w-[268px] flex-col rounded-2xl border border-white/10 bg-[#131622]/95 backdrop-blur-xl shadow-[0_24px_60px_rgba(0,0,0,0.55)]">
      {/* Header: New Chat + collapse */}
      <div className="flex items-center gap-2 p-2.5">
        <button
          type="button"
          onClick={() => {
            onNewChat();
            if (isMobile) setDrawer(false);
          }}
          className="flex-1 flex items-center justify-center gap-1.5 rounded-xl bg-indigo-500 hover:bg-indigo-400 px-3 py-2 text-[12.5px] font-semibold text-white transition-colors cursor-pointer"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
            <path d="M12 5v14M5 12h14" strokeLinecap="round" />
          </svg>
          New Chat
        </button>
        <button
          type="button"
          onClick={() => (isMobile ? setDrawer(false) : onToggle())}
          title="Collapse sidebar"
          aria-label="Collapse sidebar"
          className="h-8 w-8 shrink-0 flex items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] text-slate-400 hover:text-white transition-colors cursor-pointer"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M15 6l-6 6 6 6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>

      {/* Tabs */}
      <div className="px-2.5">
        <div className="flex rounded-lg border border-white/10 bg-[#0b0d16]/70 p-0.5">
          {(['chats', 'products'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className={`flex-1 rounded-md px-2 py-1 text-[11px] font-semibold capitalize transition-colors cursor-pointer ${
                tab === t ? 'bg-[#191d2e] text-white shadow-sm' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {t === 'chats' ? 'Recent Chats' : 'Products Created'}
            </button>
          ))}
        </div>
      </div>

      {/* Lists */}
      <div className="mt-2 flex-1 overflow-y-auto px-2.5 pb-3 [scrollbar-width:thin]">
        {tab === 'chats' ? (
          sessions.length === 0 ? (
            <p className="px-1.5 py-6 text-center text-[11.5px] text-slate-500">
              No chats yet. Attach a photo to start one.
            </p>
          ) : (
            <ul className="space-y-1.5">
              {sessions.map((s) => {
                const status = statusOf(s);
                const isActive = s.id === activeId;
                return (
                  <li key={s.id} className="group relative">
                    <button
                      type="button"
                      onClick={() => {
                        onSelect(s.id);
                        if (isMobile) setDrawer(false);
                      }}
                      className={`w-full rounded-xl border px-2.5 py-2 text-left transition-colors cursor-pointer ${
                        isActive
                          ? 'border-indigo-400/40 bg-indigo-500/10'
                          : 'border-white/[0.07] bg-white/[0.025] hover:bg-white/[0.06]'
                      }`}
                    >
                      <span className="block truncate pr-5 text-[12.5px] font-medium text-slate-100">
                        {s.title}
                      </span>
                      <span className="mt-1 flex items-center gap-2">
                        <span className="text-[10px] text-slate-500">{when(s.updatedAt)}</span>
                        <span
                          className={`rounded-full px-1.5 py-0.5 text-[9.5px] font-semibold ${
                            status === 'published'
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : status === 'studio_ready'
                                ? 'bg-indigo-500/15 text-indigo-300'
                                : 'bg-white/[0.07] text-slate-400'
                          }`}
                        >
                          {status === 'published' ? 'Published' : status === 'studio_ready' ? 'Studio Ready' : 'Draft'}
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onDelete(s.id)}
                      title="Delete chat"
                      aria-label="Delete chat"
                      className="absolute right-1.5 top-1.5 hidden h-6 w-6 items-center justify-center rounded-md text-slate-500 hover:bg-rose-500/15 hover:text-rose-300 group-hover:flex cursor-pointer"
                    >
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
                      </svg>
                    </button>
                  </li>
                );
              })}
            </ul>
          )
        ) : products.length === 0 ? (
          <p className="px-1.5 py-6 text-center text-[11.5px] text-slate-500">
            Nothing created yet. Studio images show up here.
          </p>
        ) : (
          <ul className="space-y-1.5">
            {products.map((s) => {
              const status = statusOf(s);
              return (
                <li key={`p-${s.id}`}>
                  <button
                    type="button"
                    onClick={() => {
                      onSelect(s.id);
                      if (isMobile) setDrawer(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-xl border border-white/[0.07] bg-white/[0.025] p-1.5 text-left hover:bg-white/[0.06] transition-colors cursor-pointer"
                  >
                    <span className="h-10 w-10 shrink-0 overflow-hidden rounded-lg border border-white/10 bg-[#0b0d16]">
                      {s.generatedStudioImages[s.selectedImageIndex] ?? s.generatedStudioImages[0] ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={s.generatedStudioImages[s.selectedImageIndex] ?? s.generatedStudioImages[0]}
                          alt=""
                          className="h-full w-full object-cover"
                        />
                      ) : null}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12px] font-medium text-slate-100">
                        {s.extractedSlots.title ?? 'Untitled product'}
                      </span>
                      <span className="flex items-center gap-1.5 text-[10px] text-slate-500">
                        <span>{s.extractedSlots.price != null ? `Rs ${Number(s.extractedSlots.price).toLocaleString()}` : 'Price pending'}</span>
                        <span>·</span>
                        <span>{s.extractedSlots.inventory != null ? `${s.extractedSlots.inventory} in stock` : 'Stock pending'}</span>
                      </span>
                      <span
                        className={`mt-0.5 inline-block rounded-full px-1.5 py-0.5 text-[9px] font-semibold ${
                          status === 'published'
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : status === 'studio_ready'
                              ? 'bg-indigo-500/15 text-indigo-300'
                              : 'bg-white/[0.07] text-slate-400'
                        }`}
                      >
                        {status === 'published' ? 'Live' : status === 'studio_ready' ? 'Studio Ready' : 'Draft'}
                      </span>
                    </span>
                  </button>
                  {s.publishedProductUrl ? (
                    <button
                      type="button"
                      onClick={() => onOpenProduct(s.publishedProductUrl!)}
                      className="mt-1 w-full truncate rounded-lg px-2 py-1 text-left text-[10.5px] font-medium text-emerald-300 hover:text-emerald-200 cursor-pointer"
                    >
                      View on Shopify →
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );

  if (isMobile) {
    return (
      <>
        <button
          type="button"
          onClick={() => setDrawer(true)}
          title="Open chats"
          aria-label="Open chats"
          className="fixed left-3 top-3 z-40 flex h-9 w-9 items-center justify-center rounded-xl border border-white/10 bg-[#131622]/90 text-slate-300 backdrop-blur-md cursor-pointer"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M4 6h16M4 12h10M4 18h13" strokeLinecap="round" />
          </svg>
        </button>
        {drawer && (
          <div className="fixed inset-0 z-50 flex">
            <div className="absolute inset-0 bg-black/60" onClick={() => setDrawer(false)} />
            <div className="relative z-10 m-2 h-[calc(100vh-1rem)]">{panel}</div>
          </div>
        )}
      </>
    );
  }

  return <div className="fixed left-16 top-4 bottom-4 z-40 hidden sm:block">{panel}</div>;
}

function when(ts: number): string {
  const diff = Date.now() - ts;
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
