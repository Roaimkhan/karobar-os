'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * The persisted shape of one /agent conversation.
 *
 * Everything the merchant can see is in here — the turns, the photo they
 * attached, the slots they filled by voice, the studio images and which variant
 * they had selected, and whether it reached Shopify. Restoring a session has to
 * bring all of that back, otherwise the studio card comes back empty and the
 * merchant pays to regenerate.
 */
export type ChatTurn = { role: 'user' | 'agent'; text: string };

export type StoredDraft = {
  title: string | null;
  description: string | null;
  price: number | null;
  inventory: number | null;
  channel: string | null;
  inferred_weight: string | null;
};

export type AgentSession = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatTurn[];
  attachedPhoto: { name: string; path: string | null } | null;
  extractedSlots: StoredDraft;
  generatedStudioImages: string[];
  selectedImageIndex: number;
  shopifyPublishStatus: 'draft' | 'studio_ready' | 'published' | 'reconnect';
  publishedProductUrl: string | null;
  /** Backend ids, so a session can be reconciled with the database. */
  productId: string | null;
  missingFields: string[];
  ready: boolean;
};

const STORAGE_KEY = 'karobar:agent:sessions:v1';
const ACTIVE_KEY = 'karobar:agent:active';
const MAX_SESSIONS = 40;

/** "Daisy Decorative Bottle • Rs 500", or a neutral fallback. */
export function sessionTitle(slots: StoredDraft): string {
  const title = (slots.title ?? '').trim();
  if (!title) return 'New Product Chat';
  const price = slots.price != null ? `Rs ${Number(slots.price).toLocaleString()}` : null;
  return price ? `${title} • ${price}` : title;
}

export function statusOf(s: AgentSession): 'draft' | 'studio_ready' | 'published' {
  if (s.shopifyPublishStatus === 'published' || s.publishedProductUrl) return 'published';
  if (s.generatedStudioImages.length > 0) return 'studio_ready';
  return 'draft';
}

export function newSession(id = crypto.randomUUID()): AgentSession {
  const now = Date.now();
  return {
    id,
    title: 'New Product Chat',
    createdAt: now,
    updatedAt: now,
    messages: [],
    attachedPhoto: null,
    extractedSlots: {
      title: null,
      description: null,
      price: null,
      inventory: null,
      channel: null,
      inferred_weight: null,
    },
    generatedStudioImages: [],
    selectedImageIndex: 0,
    shopifyPublishStatus: 'draft',
    publishedProductUrl: null,
    productId: null,
    missingFields: [],
    ready: false,
  };
}

function read(): AgentSession[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as AgentSession[]) : [];
  } catch {
    return [];
  }
}

function write(sessions: AgentSession[]) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(sessions.slice(0, MAX_SESSIONS)));
  } catch {
    /* quota or private mode: the in-memory list still works for this page */
  }
}

/**
 * Session storage for the agent surface.
 *
 * localStorage is written synchronously on every change — that is what makes a
 * chat survive a reload, an OAuth round trip or a reconnect — and the list is
 * also the source of truth for the sidebar.
 */
export function useAgentSessions() {
  const [sessions, setSessions] = useState<AgentSession[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const hydrated = useRef(false);

  useEffect(() => {
    const stored = read();
    let active = null as string | null;
    try {
      active = window.localStorage.getItem(ACTIVE_KEY);
    } catch {
      /* ignore */
    }
    if (stored.length) setSessions(stored);
    if (active && stored.some((s) => s.id === active)) setActiveId(active);
    else if (stored.length) setActiveId(stored[0].id);
    hydrated.current = true;
  }, []);

  const persist = useCallback((next: AgentSession[]) => {
    setSessions(next);
    write(next);
  }, []);

  /** Merge a partial change into the active session. */
  const patchActive = useCallback(
    (patch: Partial<AgentSession> | ((s: AgentSession) => Partial<AgentSession>)) => {
      setSessions((prev) => {
        const id = activeId ?? prev[0]?.id;
        if (!id) return prev;
        const next = prev.map((s) => {
          if (s.id !== id) return s;
          const delta = typeof patch === 'function' ? patch(s) : patch;
          const merged: AgentSession = { ...s, ...delta, updatedAt: Date.now() };
          // Title follows the understood product, until a merchant-facing title wins.
          merged.title = sessionTitle(merged.extractedSlots);
          return merged;
        });
        write(next);
        return next;
      });
    },
    [activeId],
  );

  const createSession = useCallback(() => {
    const fresh = newSession();
    setSessions((prev) => {
      const next = [fresh, ...prev];
      write(next);
      return next;
    });
    setActiveId(fresh.id);
    try {
      window.localStorage.setItem(ACTIVE_KEY, fresh.id);
    } catch {
      /* ignore */
    }
    return fresh;
  }, []);

  /**
   * Detach from any stored conversation.
   *
   * The main page is a clean surface: it must not adopt whatever chat was last
   * open, or the merchant's last session becomes the target of the state mirror
   * and gets overwritten with an empty chat.
   */
  const clearActive = useCallback(() => {
    setActiveId(null);
    try {
      window.localStorage.removeItem(ACTIVE_KEY);
    } catch {
      /* ignore */
    }
  }, []);

  const selectSession = useCallback((id: string) => {
    setActiveId(id);
    try {
      window.localStorage.setItem(ACTIVE_KEY, id);
    } catch {
      /* ignore */
    }
  }, []);

  const deleteSession = useCallback(
    (id: string) => {
      setSessions((prev) => {
        const next = prev.filter((s) => s.id !== id);
        write(next);
        if (id === activeId) {
          const fallback = next[0]?.id ?? null;
          setActiveId(fallback);
          try {
            if (fallback) window.localStorage.setItem(ACTIVE_KEY, fallback);
            else window.localStorage.removeItem(ACTIVE_KEY);
          } catch {
            /* ignore */
          }
        }
        return next;
      });
    },
    [activeId],
  );

  const active = sessions.find((s) => s.id === activeId) ?? null;

  /**
   * Adopt the newest database product when there is no local session for it —
   * a chat made on another device, or one whose localStorage was cleared.
   */
  const adoptProduct = useCallback(
    (params: {
      productId: string;
      urls: string[];
      title?: string | null;
      description?: string | null;
      price?: number | null;
      adminUrl?: string | null;
      published?: boolean;
    }) => {
      setSessions((prev) => {
        const existing = prev.find((s) => s.productId === params.productId);
        if (existing) return prev;
        const fresh = newSession();
        const next: AgentSession = {
          ...fresh,
          productId: params.productId,
          generatedStudioImages: params.urls,
          publishedProductUrl: params.adminUrl ?? null,
          shopifyPublishStatus: params.published ? 'published' : params.urls.length ? 'studio_ready' : 'draft',
          extractedSlots: {
            ...fresh.extractedSlots,
            title: params.title ?? null,
            description: params.description ?? null,
            price: params.price ?? null,
          },
        };
        next.title = sessionTitle(next.extractedSlots);
        const list = [next, ...prev];
        write(list);
        setActiveId((cur) => cur ?? next.id);
        return list;
      });
    },
    [],
  );

  return {
    sessions,
    active,
    activeId,
    hydrated: hydrated.current,
    patchActive,
    createSession,
    selectSession,
    clearActive,
    deleteSession,
    adoptProduct,
    persist,
  };
}
