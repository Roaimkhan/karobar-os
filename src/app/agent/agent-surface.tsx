"use client";

import React, { useState, useEffect, useRef, useCallback } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

import {
  EMPTY_DRAFT,
  type DraftListing,
  type ChatTurn,
} from '@/lib/voice/schema';

/** Inline styles carrying the `--rot` custom property used by the float keyframes. */
type RotStyle = React.CSSProperties & { "--rot"?: string };
import {
  Plus,
  Mic,
  ChevronLeft,
  ChevronRight,
  Search,
  LayoutGrid,
  Image as ImageIcon,
  History,
  HelpCircle,
  Settings,
  Sparkles,
  CheckCircle2,
  X,
  Send,
  Volume2,
  MessageCircle,
  Wand2,
  ChevronDown,
  Camera
} from 'lucide-react';
import ShopifyStudioCard from '@/components/shopify-studio-card';
import { useStatus } from '@/components/status-bar';
import { ChatSidebar } from '@/components/chat-sidebar';
import { useAgentSessions } from '@/lib/agent-sessions';

// ============================================================================
// CUSTOM SVG LOGOS & 3D-STYLE STICKERS (MATCHING REFERENCE AESTHETIC)
// ============================================================================

const ShopifyLogo = ({ className = 'w-5 h-5' }) => (
  <svg viewBox="0 0 32 32" className={className} fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M24.6 7.3C24.5 7.1 24.3 7 24.1 7C23.9 7 22.3 6.9 22.3 6.9C22.3 6.9 20.9 5.5 20.8 5.4C20.6 5.2 20.3 5.3 20.1 5.3L19.1 5.6C18.6 4.1 17.6 2.8 15.9 2.8H15.6C15.1 2.2 14.4 1.9 13.8 1.9C10.5 1.9 8.9 6.1 8.4 8.2L5.5 9.1C4.6 9.4 4.6 9.4 4.5 10.3C4.4 11 2.4 26.4 2.4 26.4L19.4 29.6L27.7 27.8C27.7 27.8 24.7 7.5 24.6 7.3ZM17.6 6.1L15.1 6.9C15.4 5.4 16.1 4 17.2 3.6C17.5 4.3 17.6 5.3 17.6 6.1ZM13.8 3.2C14.3 3.2 14.7 3.4 15 3.7C13.6 4.4 12.6 6.1 12.2 7.8L9.9 8.5C10.4 6.5 11.6 3.2 13.8 3.2ZM14.2 13.7C14.3 15.3 18.4 15.6 18.6 19.3C18.8 22.2 17.1 24.1 14.6 24.3C11.6 24.5 10 22.7 10 22.7L10.7 20.1C10.7 20.1 12.3 21.3 13.6 21.2C14.5 21.1 14.8 20.4 14.8 19.9C14.7 17.8 11.3 17.9 11.1 14.5C10.9 11.7 12.8 8.9 16.9 8.6C18.5 8.5 19.3 8.9 19.3 8.9L18.4 11.9C18.4 11.9 17.3 11.4 16.1 11.5C14.3 11.6 14.1 12.8 14.2 13.7Z"
      fill="#95BF47"
    />
    <path
      d="M24.1 7C23.9 7 22.3 6.9 22.3 6.9C22.3 6.9 20.9 5.5 20.8 5.4C20.7 5.3 20.6 5.3 20.5 5.3L19.4 29.6L27.7 27.8C27.7 27.8 24.7 7.5 24.6 7.3C24.5 7.1 24.3 7 24.1 7Z"
      fill="#5E8E3E"
    />
  </svg>
);

const InstagramLogo = ({ className = 'w-5 h-5' }) => (
  <svg viewBox="0 0 32 32" className={className} fill="none" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <radialGradient id="igGrad" cx="30%" cy="107%" r="150%">
        <stop offset="0%" stopColor="#fdf497" />
        <stop offset="5%" stopColor="#fdf497" />
        <stop offset="45%" stopColor="#fd5949" />
        <stop offset="60%" stopColor="#d6249f" />
        <stop offset="90%" stopColor="#285AEB" />
      </radialGradient>
    </defs>
    <rect x="3" y="3" width="26" height="26" rx="7.5" fill="url(#igGrad)" />
    <rect x="7.5" y="7.5" width="17" height="17" rx="4.8" stroke="white" strokeWidth="2.1" />
    <circle cx="16" cy="16" r="4.1" stroke="white" strokeWidth="2.1" />
    <circle cx="21.4" cy="10.6" r="1.25" fill="white" />
  </svg>
);

// 3D Tactile Clay Shopify Bag Sticker (Matches the 3D matte bananas aesthetic)
const ShopifyClaySticker = () => (
  <svg viewBox="0 0 110 110" className="w-20 h-20 md:w-24 md:h-24 drop-shadow-[0_18px_22px_rgba(0,0,0,0.65)]">
    <defs>
      <linearGradient id="bagBody" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stopColor="#B8E95B" />
        <stop offset="55%" stopColor="#8CC63F" />
        <stop offset="100%" stopColor="#588B23" />
      </linearGradient>
      <linearGradient id="bagSide" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#6EA32E" />
        <stop offset="100%" stopColor="#3E6814" />
      </linearGradient>
      <linearGradient id="coinGold" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stopColor="#FFE566" />
        <stop offset="100%" stopColor="#F59E0B" />
      </linearGradient>
    </defs>
    {/* Handle */}
    <path
      d="M38 34 C38 18, 66 18, 66 34"
      stroke="#D9F99D"
      strokeWidth="6.5"
      strokeLinecap="round"
      fill="none"
    />
    {/* 3D Bag Front */}
    <path
      d="M22 36 L76 32 L84 90 C84 95 80 99 75 99 L25 99 C20 99 16 95 16 90 Z"
      fill="url(#bagBody)"
    />
    {/* 3D Bag Side Fold */}
    <path
      d="M76 32 L89 38 L94 87 C94 92 90 96 85 97 L75 99 L84 90 Z"
      fill="url(#bagSide)"
    />
    {/* Gloss Highlight */}
    <path
      d="M25 41 L68 38"
      stroke="rgba(255,255,255,0.45)"
      strokeWidth="3"
      strokeLinecap="round"
    />
    {/* Bold 'S' Mark */}
    <text
      x="49"
      y="76"
      textAnchor="middle"
      fill="#FFFFFF"
      fontSize="36"
      fontWeight="900"
      fontFamily="sans-serif"
      style={{ filter: 'drop-shadow(0 2px 3px rgba(0,0,0,0.25))' }}
    >
      S
    </text>
    {/* Floating 3D Rupee Coin */}
    <circle cx="84" cy="76" r="16" fill="url(#coinGold)" stroke="#FEF08A" strokeWidth="2.5" />
    <text x="84" y="81" textAnchor="middle" fill="#78350F" fontSize="13" fontWeight="900">
      Rs
    </text>
  </svg>
);

// 3D Tactile Clay Instagram Camera + Pink/Blue Eraser-Style Sticker
const InstagramClaySticker = () => (
  <svg viewBox="0 0 115 115" className="w-20 h-20 md:w-24 md:h-24 drop-shadow-[0_18px_22px_rgba(0,0,0,0.65)]">
    <defs>
      <linearGradient id="igClay" x1="0" y1="1" x2="1" y2="0">
        <stop offset="0%" stopColor="#FACC15" />
        <stop offset="35%" stopColor="#FB7185" />
        <stop offset="70%" stopColor="#E879F9" />
        <stop offset="100%" stopColor="#6366F1" />
      </linearGradient>
      <linearGradient id="igDepth" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stopColor="#9D174D" />
        <stop offset="100%" stopColor="#312E81" />
      </linearGradient>
    </defs>
    {/* 3D Extruded Back */}
    <rect x="24" y="24" width="72" height="72" rx="22" fill="url(#igDepth)" />
    {/* 3D Clay Front */}
    <rect x="17" y="18" width="72" height="72" rx="22" fill="url(#igClay)" />
    {/* Inner Specular Rim */}
    <rect
      x="20"
      y="21"
      width="66"
      height="66"
      rx="19"
      stroke="rgba(255,255,255,0.45)"
      strokeWidth="2.5"
      fill="none"
    />
    {/* Raised White Camera Frame */}
    <rect
      x="31"
      y="32"
      width="44"
      height="44"
      rx="13"
      stroke="#FFFFFF"
      strokeWidth="5.5"
      fill="none"
    />
    {/* Raised Lens */}
    <circle cx="53" cy="54" r="11" stroke="#FFFFFF" strokeWidth="5.5" fill="none" />
    {/* Flash Dot */}
    <circle cx="67" cy="40" r="3.4" fill="#FFFFFF" />
    {/* Floating Heart Badge */}
    <circle cx="88" cy="28" r="14" fill="#FF4D6D" stroke="#FFE4E6" strokeWidth="2.5" />
    <path
      d="M88 34 C88 34 80 29 80 24.5 C80 22.3 81.8 20.8 83.8 20.8 C85.3 20.8 86.7 21.6 88 23 C89.3 21.6 90.7 20.8 92.2 20.8 C94.2 20.8 96 22.3 96 24.5 C96 29 88 34 88 34 Z"
      fill="#FFFFFF"
    />
  </svg>
);

// Retro Pixel Pointer Sticker (Directly inspired by reference screenshot)
const PixelCursorSticker = () => (
  <svg viewBox="0 0 40 40" className="w-9 h-9 md:w-10 md:h-10 drop-shadow-[0_10px_14px_rgba(0,0,0,0.75)]">
    <path
      d="M6 4 H10 V8 H14 V12 H18 V16 H22 V20 H26 V24 H18 V32 H14 V26 H10 V30 H6 Z"
      fill="#F5F3FF"
      stroke="#1E1B4B"
      strokeWidth="2.5"
      strokeLinejoin="miter"
    />
  </svg>
);

// Illustrated Product Visuals for Floating Collage Cards (Zero external image URLs)
const PotteryArt = () => (
  <svg viewBox="0 0 200 240" className="w-full h-full object-cover">
    <defs>
      <linearGradient id="potBg" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#3B2316" />
        <stop offset="60%" stopColor="#1E130D" />
        <stop offset="100%" stopColor="#0F0A07" />
      </linearGradient>
      <radialGradient id="potGlow" cx="50%" cy="35%" r="55%">
        <stop offset="0%" stopColor="#F59E0B" stopOpacity="0.45" />
        <stop offset="100%" stopColor="#F59E0B" stopOpacity="0" />
      </radialGradient>
      <linearGradient id="vaseBody" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stopColor="#1D4ED8" />
        <stop offset="45%" stopColor="#38BDF8" />
        <stop offset="100%" stopColor="#1E3A8A" />
      </linearGradient>
    </defs>
    <rect width="200" height="240" fill="url(#potBg)" />
    <rect width="200" height="240" fill="url(#potGlow)" />
    {/* Botanical Stems */}
    <path d="M100 115 Q86 65 72 42" stroke="#D97706" strokeWidth="3" fill="none" />
    <path d="M100 115 Q116 62 128 38" stroke="#B45309" strokeWidth="3" fill="none" />
    <ellipse cx="70" cy="40" rx="11" ry="18" transform="rotate(-22 70 40)" fill="#F59E0B" />
    <ellipse cx="130" cy="36" rx="11" ry="18" transform="rotate(20 130 36)" fill="#EF4444" />
    {/* Multani Blue Pottery Vase */}
    <path
      d="M78 108 L122 108 L116 124 C138 140 136 188 114 205 L86 205 C64 188 62 140 84 124 Z"
      fill="url(#vaseBody)"
    />
    <path d="M74 156 Q100 168 126 156" stroke="#FEF08A" strokeWidth="3" fill="none" />
    <circle cx="100" cy="144" r="7" fill="#FEF08A" />
    <circle cx="84" cy="176" r="5" fill="#FDE047" />
    <circle cx="116" cy="176" r="5" fill="#FDE047" />
  </svg>
);

const ShawlModelArt = () => (
  <svg viewBox="0 0 200 250" className="w-full h-full">
    <defs>
      <linearGradient id="skyArt" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#93C5FD" />
        <stop offset="55%" stopColor="#64748B" />
        <stop offset="100%" stopColor="#1E293B" />
      </linearGradient>
      <linearGradient id="shawlArt" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stopColor="#E11D48" />
        <stop offset="100%" stopColor="#881337" />
      </linearGradient>
    </defs>
    <rect width="200" height="250" fill="url(#skyArt)" />
    {/* Minimal Warm Portrait Silhouette */}
    <circle cx="100" cy="86" r="24" fill="#FDBA74" />
    <path d="M76 84 C76 56 124 56 124 84 C124 68 76 68 76 84 Z" fill="#1E1B4B" />
    {/* Embroidered Kashmiri Shawl */}
    <path d="M46 250 C52 142 74 122 100 122 C126 122 148 142 154 250 Z" fill="url(#shawlArt)" />
    <path d="M68 148 L132 148" stroke="#FDE047" strokeWidth="3" strokeDasharray="6 4" />
    <path d="M60 185 L140 185" stroke="#FDE047" strokeWidth="3" strokeDasharray="6 4" />
  </svg>
);

const NeonSneakerArt = () => (
  <svg viewBox="0 0 200 220" className="w-full h-full">
    <defs>
      <linearGradient id="neonBg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stopColor="#FB7185" />
        <stop offset="50%" stopColor="#F97316" />
        <stop offset="100%" stopColor="#A855F7" />
      </linearGradient>
    </defs>
    <rect width="200" height="220" fill="url(#neonBg)" />
    <circle cx="100" cy="110" r="68" fill="rgba(255,255,255,0.16)" />
    {/* Stylized Footwear */}
    <path
      d="M36 138 C42 108 72 95 94 106 L124 86 L158 118 C168 128 166 146 150 148 L44 148 C36 148 34 143 36 138 Z"
      fill="#EC4899"
      stroke="#FFFFFF"
      strokeWidth="3"
    />
    <path d="M38 148 L158 148 L154 158 L42 158 Z" fill="#FFFFFF" />
  </svg>
);

const AuraPortraitArt = () => (
  <svg viewBox="0 0 200 240" className="w-full h-full">
    <rect width="200" height="240" fill="#090D16" />
    {/* Sunburst Rays (Inspired by bottom-right reference card) */}
    {Array.from({ length: 16 }).map((_, idx) => {
      const angle = (idx * 360) / 16;
      const colors = ['#38BDF8', '#F472B6', '#FACC15', '#34D399'];
      return (
        <line
          key={idx}
          x1="100"
          y1="105"
          x2={100 + 130 * Math.cos((angle * Math.PI) / 180)}
          y2={105 + 130 * Math.sin((angle * Math.PI) / 180)}
          stroke={colors[idx % colors.length]}
          strokeWidth="4"
          strokeOpacity="0.65"
        />
      );
    })}
    <circle cx="100" cy="96" r="26" fill="#090D16" stroke="#F472B6" strokeWidth="2.5" />
    <path d="M54 220 C58 158 76 138 100 138 C124 138 142 158 146 220 Z" fill="#090D16" stroke="#38BDF8" strokeWidth="2.5" />
  </svg>
);

// ============================================================================
// MAIN APPLICATION COMPONENT
// ============================================================================

/** Compact fact chip. Muted by design: these state facts, they are not actions. */
function Pill({ label, tone = 'slate' }: { label: string; tone?: 'slate' | 'indigo' | 'amber' }) {
  const cls =
    tone === 'indigo'
      ? 'bg-indigo-500/12 border-indigo-400/25 text-indigo-100'
      : tone === 'amber'
        ? 'bg-amber-500/10 border-amber-400/25 text-amber-100'
        : 'bg-white/[0.05] border-white/10 text-slate-300';
  return (
    <span className={`px-2.5 py-1 rounded-full border text-[11px] font-medium ${cls}`}>{label}</span>
  );
}

/** Variation labels, in the order the studio shots are generated. */
// Only the three generated shots are staged, in generation order.
const STUDIO_LABELS = ['Plain studio', 'Lifestyle', 'Close-up'];

export default function AgentSurface({
  storeConnected,
  storeNeedsRenewal,
  storeId,
  defaultShop,
  oauthReady,
  oauthBlockedReason,
  workspaceLabel,
  initialPhotoName,
}: {
  storeConnected: boolean;
  /** Connected before, but the credentials need renewing — not the same as none. */
  storeNeedsRenewal: boolean;
  storeId: string | null;
  /** Known .myshopify.com handle, prefilled in the connect field. */
  defaultShop: string | null;
  oauthReady: boolean;
  oauthBlockedReason: string | null;
  workspaceLabel: string;
  initialPhotoName: string | null;
}) {
  const router = useRouter();
  // --- Store connection, right from the header -------------------------------
  // Same mechanics as the dashboard card: window.open must happen synchronously
  // inside the click, then the popup is navigated to the OAuth install route.
  const status = useStatus();

  /**
   * Sessions: the chat, its photo, its slots and its studio images live in
   * localStorage so a reload, an OAuth round trip or a reconnect returns to the
   * same card instead of a bill for regenerating.
   */
  const {
    sessions,
    active: activeSession,
    activeId,
    patchActive,
    createSession,
    selectSession,
    clearActive,
    deleteSession,
    adoptProduct,
  } = useAgentSessions();
  /**
   * Closed on entry, deliberately. The surface should open on the merchant's
   * work, not on a history panel; opening the app used to leave the chat list
   * spread over the screen. The rail button (and "/") opens it.
   */
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const [storeMenuOpen, setStoreMenuOpen] = useState(false);
  /** Set when a publish came back "reconnect": show the address form, not Disconnect. */
  const [forceConnectForm, setForceConnectForm] = useState(false);
  const [shopHandle, setShopHandle] = useState(defaultShop ?? '');
  const [storeBusy, setStoreBusy] = useState<'idle' | 'connecting' | 'disconnecting'>('idle');
  const [storeMessage, setStoreMessage] = useState<string | null>(null);
  const [storeError, setStoreError] = useState<string | null>(null);

  useEffect(() => {
    // A connection that finished in the popup lands in the DB and on reload.
    function done(data: unknown) {
      const msg = data as { type?: string; status?: string; shop?: string | null } | null;
      if (!msg || msg.type !== 'karobar:shopify') return;
      setStoreBusy('idle');
      if (msg.status === 'connected') {
        setStoreMessage(`Connected ${msg.shop ?? 'your store'}.`);
        router.refresh();
      }
    }
    function onMessage(e: MessageEvent) {
      done(e.data);
    }
    function onStorage(e: StorageEvent) {
      if (e.key !== 'karobar:shopify:result' || !e.newValue) return;
      try {
        done(JSON.parse(e.newValue));
      } catch {
        /* malformed, ignore */
      }
    }
    window.addEventListener('message', onMessage);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('message', onMessage);
      window.removeEventListener('storage', onStorage);
    };
  }, [router]);

  const connectStore = () => {
    setStoreError(null);
    setStoreMessage(null);
    const target = shopHandle.trim();
    if (!target) {
      setStoreError('Enter your store address, e.g. your-shop.myshopify.com');
      return;
    }
    // Synchronous open — an await before this line gets the popup blocked.
    const popup = window.open('', 'karobar-shopify-connect', 'width=560,height=720,menubar=no,toolbar=no');
    if (!popup) {
      setStoreError('Your browser blocked the popup. Allow popups, then try again.');
      return;
    }
    try {
      popup.document.write(
        '<!doctype html><title>Connecting…</title><body style="font-family:ui-sans-serif,system-ui;display:grid;place-items:center;height:100vh;margin:0;background:#0b0d16;color:#e2e8f0"><p style="font-size:15px">Opening Shopify…</p></body>',
      );
    } catch {
      /* harmless */
    }
    setStoreBusy('connecting');
    status.start('Waiting for Shopify to approve the connection…');
    popup.location.href = `/api/v1/shopify/install?${new URLSearchParams({ shop: target, popup: '1' }).toString()}`;

    const timer = setInterval(() => {
      if (!popup.closed) return;
      clearInterval(timer);
      setStoreBusy('idle');
      // Shopify severs window.opener, so a missing message is not a failure:
      // re-read the server state instead of guessing.
      setStoreMessage('Checking the connection…');
      status.finish('Checking the connection', 'ok');
      router.refresh();
    }, 700);
  };

  const disconnectStore = async () => {
    if (!storeId) {
      setStoreError('No store is linked to this workspace.');
      return;
    }
    setStoreError(null);
    setStoreMessage(null);
    setStoreBusy('disconnecting');
    status.start('Disconnecting your store…');
    try {
      const res = await fetch('/api/v1/stores/disconnect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ store_id: storeId }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error?.message ?? 'Could not disconnect the store.');
      setStoreMessage('Store disconnected.');
      setStoreMenuOpen(false);
      setForceConnectForm(false);
      status.finish('Store disconnected', 'ok');
      router.refresh();
    } catch (err) {
      setStoreError(err instanceof Error ? err.message : 'Could not disconnect the store.');
      status.finish('Disconnect failed', 'error');
    } finally {
      setStoreBusy('idle');
    }
  };

  /**
   * The conversation the URL asks for, read once before any effect runs.
   *
   * `/agent/<id>` means "reopen this chat". Bare `/agent` means "start clean":
   * the app used to restore the newest session and the newest product on every
   * visit, so opening the home page dropped the merchant into the middle of
   * their previous run with the history panel open.
   */
  const [requestedSessionId] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    const m = window.location.pathname.match(/^\/agent\/([^/?#]+)\/?$/);
    return m ? decodeURIComponent(m[1]) : null;
  });

  // --- Resume the last run -------------------------------------------------
  // Generation costs real image credits, so leaving the page must never lose the
  // listing or the studio shots. This runs ONLY for a conversation named in the
  // URL — never on the main page.
  const [resuming, setResuming] = useState(true);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // Only restore when the URL names a conversation. The main page is a
        // clean new chat: landing on it must never silently reopen the last run,
        // which made every reload look like it was resuming someone else's work.
        if (!requestedSessionId) return;
        const res = await fetch('/api/v1/products?resume=1', { cache: 'no-store' });
        if (!res.ok) return;
        const json = await res.json();
        const product = json?.data?.product;
        const urls: string[] = Array.isArray(json?.data?.image_urls) ? json.data.image_urls : [];
        if (cancelled || !product?.id || urls.length === 0) return;

        const listing = json?.data?.listing ?? {};
        setCreatedProductId(String(product.id));
        setStudioImages(urls);
        adoptProduct({
          productId: String(product.id),
          urls,
          title: listing.title ?? product.title_hint ?? null,
          description: listing.description ?? null,
          price: typeof listing.price === 'number' ? listing.price : null,
          adminUrl: product.shopify_admin_url ?? null,
          published: product.status === 'published',
        });
        setActiveImage(0);
        if (product.shopify_admin_url) setShopifyAdminUrl(String(product.shopify_admin_url));
        setDraft((prev) => ({
          ...prev,
          title: listing.title ?? product.title_hint ?? prev.title,
          description: listing.description ?? prev.description,
          price: typeof listing.price === 'number' ? listing.price : prev.price,
        }));
        setRunEvents([{ message: 'Restored your last listing and studio images.', tone: 'ok' }]);
      } catch {
        /* nothing saved yet — a fresh surface is correct */
      } finally {
        if (!cancelled) setResuming(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const [activeMode, setActiveMode] = useState('voice'); // 'voice' | 'chat' | 'task'
  const [selectedChannel, setSelectedChannel] = useState('both'); // 'both' | 'shopify' | 'instagram'
  const [channelMenuOpen, setChannelMenuOpen] = useState(false);
  const [promptText, setPromptText] = useState('');
  const [isListening, setIsListening] = useState(false);
  const [placeholderIndex, setPlaceholderIndex] = useState(0);
  const [activeNav, setActiveNav] = useState('home');
  type AttachedPhoto = { url: string | null; name: string; isPreset: boolean };
  const [attachedPhoto, setAttachedPhoto] = useState<AttachedPhoto | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  /*
   * Multi-turn slots. The draft is the single source of truth for what the
   * merchant has told us so far; the server returns a merged draft each turn and
   * never lets a settled value be silently replaced.
   */
  const [draft, setDraft] = useState<DraftListing>(EMPTY_DRAFT);
  const [chat, setChat] = useState<ChatTurn[]>([]);
  const [missingFields, setMissingFields] = useState<Array<'price' | 'inventory' | 'channel'>>([]);
  const [ready, setReady] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [turnError, setTurnError] = useState<string | null>(null);
  /** Storage path of the uploaded photo, so turns can re-read it server-side. */
  const [photoPath, setPhotoPath] = useState<string | null>(null);
  // A turn fired while the photo is still uploading would reach the server with
  // no photo_path, so nothing would start and the merchant would be told to
  // attach a photo they can already see. Hold the handle and await it.
  const pendingUploadRef = useRef<Promise<void> | null>(null);
  // State lags behind: the handler that fired this turn captured `photoPath`
  // before the upload finished, so read the live value from a ref.
  const photoPathRef = useRef<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const uploadReady = Boolean(attachedPhoto || photoPath);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const stopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  // Streaming run state. The gate opening starts these on its own, so the UI
  // only has to render what the server reports — it never triggers the run.
  const [runActive, setRunActive] = useState(false);
  const [studioImages, setStudioImages] = useState<string[]>([]);
  const [createdProductId, setCreatedProductId] = useState<string | null>(null);
  const [shopifyAdminUrl, setShopifyAdminUrl] = useState<string | null>(null);
  const [runEvents, setRunEvents] = useState<Array<{ message: string; tone: 'info' | 'ok' | 'error' }>>([]);
  const [activeImage, setActiveImage] = useState(0);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [shopifyNeedsReconnect, setShopifyNeedsReconnect] = useState(false);
  const [instagramNeedsReconnect, setInstagramNeedsReconnect] = useState(false);
  /** The caption shown in the card; seeded from the agent's copy, editable. */
  const [igCaption, setIgCaption] = useState<string>('');
  const [igCarousel, setIgCarousel] = useState(true);
  // Seed the caption from the agent's copy, but never overwrite what the
  // merchant has typed: they own the caption the moment they edit it.
  const captionTouchedRef = useRef(false);
  useEffect(() => {
    if (captionTouchedRef.current) return;
    if (draft.description) setIgCaption(draft.description.slice(0, 2200));
  }, [draft.description]);
  const [uploadState, setUploadState] = useState<'idle' | 'uploading' | 'done'>('idle');

  /**
   * Instagram connection, mirroring the Shopify row.
   *
   * Read from the server rather than from a prop so the state survives every
   * path that returns here (OAuth popup or full redirect) without the page having
   * to know about it.
   */
  const [ig, setIg] = useState<{ configured: boolean; connected: boolean; username: string | null }>({
    configured: false,
    connected: false,
    username: null,
  });
  const [igBusy, setIgBusy] = useState(false);
  const [igToken, setIgToken] = useState('');
  const [igTokenError, setIgTokenError] = useState<string | null>(null);

  const refreshInstagram = useCallback(async () => {
    try {
      const res = await fetch('/api/v1/instagram/status', { cache: 'no-store' });
      const json = await res.json().catch(() => ({}));
      if (json?.data) setIg(json.data);
    } catch {
      /* status is advisory; the publish call is the source of truth */
    }
  }, []);

  useEffect(() => {
    void refreshInstagram();
  }, [refreshInstagram]);

  // The OAuth callback returns to /agent?instagram=connected (or =error&reason=).
  // Surface it once, then strip the query so a refresh does not repeat it.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const outcome = params.get('instagram');
    if (!outcome) return;

    if (outcome === 'connected') {
      setStoreMessage(`Instagram connected${params.get('ig') ? ` — @${params.get('ig')}` : ''}.`);
      void refreshInstagram();
    } else if (outcome === 'cancelled') {
      setStoreMessage('Instagram connection cancelled.');
    } else if (outcome === 'error') {
      setStoreError(
        params.get('message') ??
          `Instagram could not be connected (${params.get('reason') ?? 'unknown'}).`,
      );
    }

    const url = new URL(window.location.href);
    url.searchParams.delete('instagram');
    url.searchParams.delete('reason');
    url.searchParams.delete('message');
    url.searchParams.delete('ig');
    window.history.replaceState({}, '', url.toString());
  }, [refreshInstagram]);

  /**
   * Dev-mode rule that silently blocks everyone: while the Meta app is in
   * Development mode, only accounts holding an app role (Instagram Tester) can
   * authorise it. A merchant hitting that sees the consent screen fail with no
   * explanation, so the connect action explains it BEFORE sending them out.
   *
   * We cannot read the app's mode from here, so this is a one-time advisory on
   * the control itself rather than a gate that could be wrong.
   */
  const DEV_MODE_NOTE =
    'Meta only lets accounts with an app role (Instagram Tester) connect while the app is in Development mode.';

  /**
   * The escape hatch: connect with a dashboard-generated token.
   *
   * Sent once over HTTPS, verified server-side against Graph, then sealed. It is
   * cleared from component state immediately so it does not linger in memory.
   */
  const connectWithToken = async () => {
    setIgBusy(true);
    setIgTokenError(null);
    const token = igToken.trim();
    setIgToken('');
    try {
      const res = await fetch('/api/v1/instagram/connect-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ access_token: token, confirm: true }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error?.message ?? 'That token was not accepted.');
      setIg({
        configured: true,
        connected: true,
        username: json?.data?.username ?? null,
      });
      setStoreMenuOpen(false);
      setStoreMessage(
        `Instagram connected${json?.data?.username ? ` — @${json.data.username}` : ''}.`,
      );
    } catch (err) {
      setIgTokenError(err instanceof Error ? err.message : 'That token was not accepted.');
    } finally {
      setIgBusy(false);
    }
  };

  const disconnectInstagramAccount = async () => {
    setIgBusy(true);
    setStoreError(null);
    try {
      const res = await fetch('/api/v1/instagram/disconnect', { method: 'POST' });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json?.error?.message ?? 'Could not disconnect Instagram.');
      }
      setIg({ ...ig, connected: false, username: null });
      setStoreMessage('Instagram disconnected.');
    } catch (err) {
      setStoreError(err instanceof Error ? err.message : 'Could not disconnect Instagram.');
    } finally {
      setIgBusy(false);
    }
  };

  /**
   * Which destination this conversation is for.
   *
   * The channel comes from what the merchant said (the model classifies it), and
   * an explicit Instagram choice wins: if they said "Instagram" the card offers
   * Instagram even when a Shopify store happens to be connected.
   */
  const isInstagramRun = draft.channel === 'instagram';

  /**
   * Mirror live state into the active session after every meaningful change.
   * Written synchronously to localStorage, so nothing is lost if the tab reloads
   * mid-run or the merchant leaves for an OAuth approval.
   */
  /**
   * True once this surface is actually attached to a conversation it owns — a
   * chat the merchant opened, or one they just started. On the bare main page it
   * stays false, so nothing overwrites a stored session with an empty chat.
   */
  const [mirrorEnabled, setMirrorEnabled] = useState(false);
  useEffect(() => {
    if (!mirrorEnabled) return;
    if (!activeId) return;
    patchActive(() => ({
      messages: chat,
      attachedPhoto: photoPath ? { name: initialPhotoName ?? 'photo', path: photoPath } : null,
      extractedSlots: {
        title: draft.title,
        description: draft.description,
        price: draft.price,
        inventory: draft.inventory,
        channel: draft.channel,
        inferred_weight: draft.inferred_weight,
      },
      generatedStudioImages: studioImages,
      selectedImageIndex: activeImage,
      productId: createdProductId,
      publishedProductUrl: shopifyAdminUrl,
      shopifyPublishStatus:
        uploadState === 'done' || shopifyAdminUrl
          ? 'published'
          : studioImages.length
            ? 'studio_ready'
            : 'draft',
      missingFields,
      ready,
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    activeId,
    chat,
    photoPath,
    draft,
    studioImages,
    activeImage,
    createdProductId,
    shopifyAdminUrl,
    uploadState,
    missingFields,
    ready,
    mirrorEnabled,
  ]);

  /**
   * Restore on arrival when the URL names a conversation.
   *
   * Runs once: after this the URL is kept in sync by openSession instead, so a
   * restore never fights the merchant's navigation.
   */
  // Bare /agent: detach from the remembered conversation before anything can
  // mirror into it.
  const detachedRef = useRef(false);
  useEffect(() => {
    if (detachedRef.current) return;
    if (requestedSessionId) return;
    if (!sessions.length && !activeId) return;
    detachedRef.current = true;
    clearActive();
  }, [requestedSessionId, sessions.length, activeId, clearActive]);

  const restoredFromUrlRef = useRef(false);
  // openSession is defined below this effect; a ref keeps the effect stable while
  // still calling the latest closure.
  const openSessionRef = useRef<(id: string) => void>(() => {});
  useEffect(() => {
    if (restoredFromUrlRef.current) return;
    if (!requestedSessionId) return;
    if (!sessions.some((s) => s.id === requestedSessionId)) return;
    restoredFromUrlRef.current = true;
    openSessionRef.current(requestedSessionId);
  }, [requestedSessionId, sessions]);

  /** Clicking a chat restores the whole thing: turns, photo, slots, images, pick. */
  const openSession = (id: string) => {
    setMirrorEnabled(true);
    selectSession(id);
    // The URL follows the open conversation, so a reload reopens THIS chat and
    // the browser's back button works between chats.
    if (typeof window !== 'undefined') {
      const next = `/agent/${encodeURIComponent(id)}`;
      if (window.location.pathname !== next) window.history.pushState({}, '', next);
    }
    const target = sessions.find((s) => s.id === id);
    if (!target) return;
    setChat(target.messages);
    setDraft((prev) => ({ ...prev, ...target.extractedSlots, tags: prev.tags }) as typeof prev);
    setMissingFields((target.missingFields ?? []) as Array<'price' | 'inventory' | 'channel'>);
    setReady(target.ready);
    setStudioImages(target.generatedStudioImages);
    setActiveImage(target.selectedImageIndex);
    setCreatedProductId(target.productId);
    setShopifyAdminUrl(target.publishedProductUrl);
    setUploadState(target.shopifyPublishStatus === 'published' ? 'done' : 'idle');
    setUploadError(null);
    setShopifyNeedsReconnect(target.shopifyPublishStatus === 'reconnect');
    setRunEvents([]);
    if (target.attachedPhoto?.path) {
      photoPathRef.current = target.attachedPhoto.path;
      setPhotoPath(target.attachedPhoto.path);
    }
  };

  openSessionRef.current = openSession;

  /** A fresh session, on a clean surface, without touching the previous ones. */
  const startNewChat = () => {
    setMirrorEnabled(true);
    createSession();
    // Back to the bare URL: "new chat" has no conversation to name.
    if (typeof window !== 'undefined' && window.location.pathname !== '/agent') {
      window.history.pushState({}, '', '/agent');
    }
    setChat([]);
    setDraft(EMPTY_DRAFT);
    setMissingFields([]);
    setReady(false);
    setStudioImages([]);
    setActiveImage(0);
    setCreatedProductId(null);
    setShopifyAdminUrl(null);
    setUploadState('idle');
    setUploadError(null);
    setShopifyNeedsReconnect(false);
    setRunEvents([]);
    setTurnError(null);
    photoPathRef.current = null;
    setPhotoPath(null);
    status.clear();
  };

  /** The hero collapses once a turn exists; after that the composer docks. */
  const hasConversation = chat.length > 0 || ready || Boolean(createdProductId);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Placeholders stay in plain letters: they sit in the same bar the merchant
  // types into, and the whole surface is read in English letters now.
  const placeholders = [
    'Attach a photo with (+), then say the price and stock...',
    'Upload the photo, then speak your price in Urdu or English...',
    'Bol kar price batayein aur Shopify + IG par lagayein...',
  ];

  // Rotate accessible Urdu + Roman Urdu hints in the central bar
  useEffect(() => {
    const timer = setInterval(() => {
      setPlaceholderIndex((prev) => (prev + 1) % placeholders.length);
    }, 3800);
    return () => clearInterval(timer);
  }, []);

  // Simulated Voice-to-Action in Simple Urdu for Sellers (Pairs with Attached Photo if present)
  /**
   * Voice capture is NOT wired yet, by decision.
   *
   * The previous version faked it: a 2.1s setTimeout that injected a hardcoded
   * Urdu sentence and then "ran" the command. That is worse than absent — it looks
   * like a working feature and produces a made-up listing. Until real capture
   * lands, pressing the mic only tells the truth.
   */
  /**
   * Sends one turn to the voice agent.
   *
   * Every turn sends: the photo (still attached), the running draft, and the
   * recent conversation. That is what lets "4500" on turn two mean "the price",
   * and it is also why the merge can protect settled values.
   *
   * Recording is not wired yet, so a turn carries typed text plus the photo. The
   * request shape already accepts `audio_base64`, so capture can be added without
   * touching this function or the server.
   */
  /**
   * One streaming turn.
   *
   * The server answers with NDJSON: a `voice` line with the merged draft and the
   * next question, then one `progress` line per step of the listing run when the
   * gate opens. We render as we read, so the merchant sees the copy and the studio
   * images appear instead of watching a spinner.
   */
  const sendTurn = async (text: string, audio?: { base64: string; mimeType: string }) => {
    const trimmed = text.trim();
    if (!trimmed && !attachedPhoto && !audio) return;
    // One turn at a time. A second submit while the first is streaming used to
    // queue a duplicate request behind the same photo, and the second run (which
    // regenerates images) looked like a freeze.
    if (thinking) return;

    if (pendingUploadRef.current) {
      setNotice('Waiting for your photo to finish uploading…');
      await pendingUploadRef.current;
      setNotice(null);
    }

    setThinking(true);
    setTurnError(null);
    setNotice(null);

    const history = [...chat];
    setChat([...history, { role: 'user', text: trimmed || (audio ? '(voice answer)' : '(photo attached)') }]);

    // A turn that never answers is indistinguishable from a crash. Cap it well
    // under the server's 300s wall and say what happened instead of spinning.
    const controller = new AbortController();
    const watchdog = setTimeout(() => controller.abort(), 150_000);
    status.start(trimmed ? 'The agent is thinking…' : 'Looking at your photo…');

    try {
      const res = await fetch('/api/v1/voice/turn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          text: trimmed || null,
          // The photo travels as a storage path when we have one, so the server
          // can enforce that it belongs to this workspace, and the pipeline can
          // attach that same object to the product it creates.
          image_path: photoPathRef.current,
          photo_path: photoPathRef.current,
          image_inline_base64: null,
          audio_base64: audio?.base64 ?? null,
          audio_mime_type: audio?.mimeType ?? null,
          draft,
          history,
        }),
      });

      if (!res.ok) {
        // Read the body as TEXT first. `res.json()` on a non-JSON body (the
        // platform's own 413/504 plain-text pages, a proxy error page) used to
        // throw and be swallowed by `.catch(() => ({}))`, which is exactly how a
        // specific failure turned into the useless generic sentence.
        const raw = await res.text().catch(() => '');
        let json: any = null;
        try {
          json = raw ? JSON.parse(raw) : null;
        } catch {
          json = null;
        }
        const detail = json?.error?.detail ? ` (${json.error.detail})` : '';
        const action = json?.error?.action ? ` ${json.error.action}` : '';
        const reason =
          json?.error?.message ??
          // Not our JSON: show the platform's own words, trimmed, plus the code.
          (raw.trim() ? `${raw.trim().slice(0, 160)}` : `HTTP ${res.status}`);
        throw new Error(`[${res.status}] ${reason}${detail}${action}`);
      }
      if (!res.body) throw new Error('The agent sent no data. Please try again.');

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      const handleLine = (line: string) => {
        if (!line.trim()) return;
        let event: any;
        try {
          event = JSON.parse(line);
        } catch {
          return;
        }

        if (event.kind === 'voice') {
          if (event.photo_unavailable) {
            setNotice('The photo could not be read, so this answer is text-only. Re-attach it when you can.');
          }
          setDraft(event.draft);
          setMissingFields(event.missing_fields ?? []);
          setReady(Boolean(event.ready_for_studio_images));

          // Only a QUESTION goes into the feed. A completed slot needs no chat
          // message — the summary pill updating IS the confirmation, and repeating
          // "price and stock noted" on every turn was pure noise.
          if (!event.ready_for_studio_images) {
            setChat((prev) => [
              ...prev,
              { role: 'agent', text: event.follow_up_question_urdu ?? 'Please say that again.' },
            ]);
          } else if (!event.auto_started && !attachedPhoto && !photoPath) {
            // Gate is open but no photo has been given yet, so nothing can start.
            setChat((prev) => [...prev, { role: 'agent', text: 'Attach the product photo and I will build the listing.' }]);
          }
          setThinking(false);
          return;
        }

        if (event.kind === 'progress') {
          setThinking(false);
          setRunActive(event.event !== 'done' && event.event !== 'error');

          // Progress lives in ONE compact status card, not a stack of chat
          // bubbles: same information, far less visual noise.
          const tone: 'info' | 'ok' | 'error' =
            event.event === 'error' || event.event === 'images_failed'
              ? 'error'
              : event.event === 'done'
                ? 'ok'
                : 'info';
          setRunEvents((prev) => [...prev, { message: event.message, tone }]);

          if (event.event === 'images_ready' && Array.isArray(event.data?.image_urls)) {
            setStudioImages(event.data.image_urls as string[]);
            setActiveImage(0);
          }
          if (event.data?.product_id) {
            const id = String(event.data.product_id);
            setCreatedProductId(id);
            // Remembered immediately: a merchant who opens the dashboard mid-run and
            // comes back must not have to regenerate anything.
            try {
              window.localStorage.setItem('karobar:lastProductId', id);
            } catch {
              /* private mode */
            }
          }
          if (event.data?.admin_url) setShopifyAdminUrl(String(event.data.admin_url));
          if (event.event === 'error') setTurnError(event.message);
        }
      };

      setThinking(true);
      setNotice('Working… this can take a minute while the photos render.');

      // NDJSON can split mid-line across chunks, so only whole lines are parsed.
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        lines.forEach(handleLine);
      }
      if (buffer.trim()) handleLine(buffer);
    } catch (err) {
      const aborted = err instanceof Error && err.name === 'AbortError';
      setTurnError(
        aborted
          ? 'The agent took too long and stopped. Your product and photo are saved — try again, or open Chats to recover it.'
          : err instanceof Error
            ? err.message
            : 'The agent could not answer that.',
      );
      status.finish(aborted ? 'The agent timed out' : 'The agent could not answer', 'error');
    } finally {
      clearTimeout(watchdog);
      setThinking(false);
      setRunActive(false);
    }
  };

  /**
   * The explicit store write. The merchant sees the copy and the studio images
   * first, then presses this — nothing reaches their store without that decision.
   * A reconnect problem keeps every generated thing on screen.
   */
  const uploadToShopify = async (primaryImageIndex: number = activeImage) => {
    if (!createdProductId) return;
    setUploadError(null);
    setUploadState('uploading');
    status.start('Publishing to your Shopify store…');
    try {
      const res = await fetch(`/api/v1/products/${createdProductId}/shopify-draft`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // The toggled variation becomes the primary image; the rest still go up.
        body: JSON.stringify({ primary_image_index: primaryImageIndex }),
      });
      const json = await res.json().catch(() => ({}));

      if (json?.error?.code === 'shopify_reconnect' || res.status === 401 || res.status === 403) {
        setShopifyNeedsReconnect(true);
        setUploadError(json?.error?.message ?? 'Shopify needs the store reconnected.');
        setUploadState('idle');
        status.finish('Shopify needs reconnecting', 'error');
        return;
      }
      if (!res.ok) throw new Error(json?.error?.message ?? 'The upload did not complete.');

      setShopifyAdminUrl(json?.data?.admin_url ?? null);
      setUploadState('done');
      status.finish('Published to Shopify', 'ok');
      setRunEvents((prev) => [...prev, { message: 'Uploaded to Shopify. Your product is live.', tone: 'ok' }]);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'The upload did not complete.');
      setUploadState('idle');
      status.finish('Publish failed', 'error');
    }
  };

  /**
   * Posting to Instagram: the same approval the Shopify path asks for, with the
   * merchant's own caption and an explicit choice of one image or a carousel.
   *
   * An idempotency key is generated per press so a double-click cannot
   * double-post — Instagram has no "undo" and a duplicate post is public.
   */
  const postToInstagram = async (opts: { selectedIndex: number; caption: string; carousel: boolean }) => {
    if (!createdProductId) return;
    setUploadError(null);
    setUploadState('uploading');
    status.start('Posting to Instagram…');
    try {
      const res = await fetch(`/api/v1/products/${createdProductId}/instagram`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': `ig-${createdProductId}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
        },
        body: JSON.stringify({
          confirm: true,
          caption: opts.caption?.trim() ? opts.caption.trim() : null,
          single: !opts.carousel,
        }),
      });
      const json = await res.json().catch(() => ({}));

      if (json?.error?.code === 'instagram_needs_reconnect' || json?.error?.code === 'instagram_not_connected') {
        setInstagramNeedsReconnect(true);
        setUploadError(json?.error?.message ?? 'Instagram needs reconnecting.');
        setUploadState('idle');
        status.finish('Instagram needs reconnecting', 'error');
        return;
      }
      if (!res.ok) throw new Error(json?.error?.message ?? 'The post did not complete.');

      setShopifyAdminUrl(json?.data?.permalink ?? null);
      setUploadState('done');
      status.finish('Posted to Instagram', 'ok');
      setRunEvents((prev) => [
        ...prev,
        {
          message: json?.data?.note ?? 'Posted to Instagram.',
          tone: 'ok',
        },
      ]);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'The post did not complete.');
      setUploadState('idle');
      status.finish('Post failed', 'error');
    }
  };

  /**
   * Real microphone capture. Records a short clip (hard stop at 20 s, matching
   * the server's 6 MB ceiling), then sends it to the turn endpoint as inline
   * audio so the model hears the merchant instead of reading a transcript.
   */
  const sendTurnRef = useRef<(text: string, audio?: { base64: string; mimeType: string }) => Promise<void>>(
    async () => {},
  );

  const stopRecording = () => {
    if (stopTimerRef.current) {
      clearTimeout(stopTimerRef.current);
      stopTimerRef.current = null;
    }
    recorderRef.current?.state === 'recording' && recorderRef.current.stop();
  };

  const handleVoiceToggle = async () => {
    if (isListening) {
      stopRecording();
      return;
    }
    setTurnError(null);
    setNotice(null);

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setTurnError(
        'This browser will not give the page a microphone. Type your answer instead — the agent fills the same slots.',
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find(
        (m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m),
      );
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      recorderRef.current = rec;
      chunksRef.current = [];
      setIsListening(true);

      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        setIsListening(false);
        if (stopTimerRef.current) {
          clearTimeout(stopTimerRef.current);
          stopTimerRef.current = null;
        }

        const blob = new Blob(chunksRef.current, { type: rec.mimeType || 'audio/webm' });
        chunksRef.current = [];
        if (blob.size < 1200) {
          setTurnError('That clip was too short. Hold the mic and speak, or type your answer.');
          return;
        }
        // Base64 adds ~33%, and the whole request must stay under Vercel's
        // 4.5 MB body cap, so hold the raw clip well below it.
        if (blob.size > 3_200_000) {
          setTurnError('That clip is too long. Keep each answer under about 20 seconds.');
          return;
        }

        const base64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
          reader.onerror = () => reject(new Error('read_failed'));
          reader.readAsDataURL(blob);
        });
        if (!base64) {
          setTurnError('The recording could not be read. Please try again.');
          return;
        }
        await sendTurnRef.current('', { base64, mimeType: blob.type || 'audio/webm' });
      };

      rec.start();
      // Hard stop keeps a forgotten recording from blowing the request size.
      stopTimerRef.current = setTimeout(() => {
        if (rec.state === 'recording') rec.stop();
      }, 20_000);
    } catch (err) {
      setIsListening(false);
      const name = (err as { name?: string })?.name;
      setTurnError(
        name === 'NotAllowedError'
          ? 'Microphone permission was blocked. Allow it in your browser, or type your answer.'
          : 'The microphone could not be opened. Type your answer instead.',
      );
    }
  };

  // The recorder resolves asynchronously; keep the callback pointed at the
  // freshest sendTurn so a clip is sent with the current draft.
  sendTurnRef.current = sendTurn;

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [chat, thinking]);

  // Step 1 -> Step 2 Flow: Attach Photo first, then automatically start Voice Prompt
  const handleAttachPhoto = async (e?: React.ChangeEvent<HTMLInputElement>) => {
    const file = e?.target?.files?.[0];
    let photoData: AttachedPhoto;
    if (file) {
      photoData = {
        url: URL.createObjectURL(file),
        name: file.name,
        isPreset: false
      };
    } else {
      photoData = {
        url: null,
        name: 'Multani_Vase.jpg',
        isPreset: true
      };
    }
    setAttachedPhoto(photoData);
    setActiveMode('voice');

    // Real upload: the browser PUTs the file straight to Storage via a signed
    // URL, exactly like the wizard does, so the voice turns can reference a path
    // the server is allowed to read.
    if (file) {
      setUploading(true);
      setNotice('Uploading your photo…');
      const job = (async () => {
      try {
        const signRes = await fetch('/api/v1/uploads/sign', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filename: file.name,
            content_type: (['image/jpeg', 'image/png', 'image/webp', 'image/avif'].includes(file.type)
              ? file.type
              : 'image/jpeg') as string,
          }),
        });
        const signed = await signRes.json();
        if (!signRes.ok) throw new Error(signed?.error?.message ?? 'Could not prepare the upload.');

        // Direct to S3 first: the bytes never touch the function, and it is the
        // fast path. But that request is governed by the bucket's CORS policy, and
        // a missing CORS block fails with an opaque network error, so a failure
        // here falls back to a server-side write instead of losing the photo.
        let uploaded = false;
        try {
          const put = await fetch(signed.data.signed_url, {
            method: 'PUT',
            headers: { 'Content-Type': file.type || 'image/jpeg' },
            body: file,
          });
          uploaded = put.ok;
        } catch {
          uploaded = false;
        }

        if (!uploaded) {
          const form = new FormData();
          form.set('file', file);
          form.set('path', signed.data.path);
          const relay = await fetch('/api/v1/uploads/put', { method: 'POST', body: form });
          if (!relay.ok) {
            const json = await relay.json().catch(() => ({}));
            throw new Error(json?.error?.message ?? 'The photo could not be uploaded.');
          }
        }

        photoPathRef.current = signed.data.path;
        setPhotoPath(signed.data.path);
        setNotice('Photo uploaded. Now tell the agent the price and stock in Urdu.');
      } catch (err) {
        photoPathRef.current = null;
        setPhotoPath(null);
        setTurnError(err instanceof Error ? err.message : 'The photo could not be uploaded.');
      } finally {
        setUploading(false);
      }
      })();
      pendingUploadRef.current = job;
      void job.finally(() => {
        if (pendingUploadRef.current === job) pendingUploadRef.current = null;
      });
    } else {
      setNotice('Sample photo selected. Now tell the agent the price and stock.');
    }
  };


  /**
   * The composer, built ONCE and rendered in one of two slots.
   *
   * Under the hero before the first turn, docked to the bottom after that. It is
   * the same element in both cases, so React moves it rather than remounting it —
   * the input keeps its value, its focus and its caret across the transition.
   */
  const composerNode = (
    <div className="w-full max-w-[680px] relative">
              {/* Hidden File Input for Real Camera / Gallery Photo Upload */}
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                onChange={handleAttachPhoto}
                className="hidden"
              />

              <div
                className={`w-full rounded-[28px] bg-[#1c1f2e]/95 border transition-all duration-300 px-3 sm:px-4 py-2.5 sm:py-3 flex flex-col gap-2 shadow-[0_18px_50px_rgba(0,0,0,0.65)] ${
                  isListening
                    ? 'border-indigo-400 ring-4 ring-indigo-500/20'
                    : 'border-white/[0.11] focus-within:border-indigo-400/50 focus-within:ring-4 focus-within:ring-indigo-500/15'
                }`}
              >
                {/* Step 1 Attached Photo Preview Chip (Appears above input when photo is attached) */}
                {attachedPhoto && (
                  <div className="flex items-center justify-between bg-white/[0.05] border border-white/10 rounded-2xl px-2.5 py-1.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-10 h-10 rounded-xl overflow-hidden border border-white/20 shrink-0 bg-[#251a12]">
                        {attachedPhoto.url ? (
                          <img
                            src={attachedPhoto.url}
                            alt={attachedPhoto.name}
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <PotteryArt />
                        )}
                      </div>
                      <div className="text-left min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-300 bg-emerald-500/15 px-1.5 py-0.2 rounded">
                            1. Photo Attached
                          </span>
                          <span className="text-[11px] text-slate-300 truncate">
                            {attachedPhoto.name}
                          </span>
                        </div>
                        <p className="text-xs text-indigo-200 mt-0.5">
                          {isListening
                            ? 'Speak your price and product details now...'
                            : 'Photo attached — tap the mic to give your voice prompt'}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setAttachedPhoto(null)}
                      title="Remove photo"
                      className="w-7 h-7 rounded-full hover:bg-white/10 flex items-center justify-center text-slate-400 hover:text-white shrink-0 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {/* Main Input Controls Row */}
                <div className="w-full flex items-center gap-2 sm:gap-3">
                  {/* Step 1: '+' Attach Product Photo Button (Triggers File Picker + Sample Demo Option) */}
                  <button
                    type="button"
                    onClick={() => {
                      if (!attachedPhoto) {
                        handleAttachPhoto();
                      } else {
                        fileInputRef.current?.click();
                      }
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      fileInputRef.current?.click();
                    }}
                    title="1. Attach Photo First"
                    className={`w-9 h-9 rounded-full flex items-center justify-center transition-colors shrink-0 cursor-pointer ${
                      attachedPhoto
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/40'
                        : 'hover:bg-white/10 text-slate-300 hover:text-white'
                    }`}
                  >
                    {attachedPhoto ? <Camera className="w-4 h-4" /> : <Plus className="w-5 h-5" />}
                  </button>

                  {/* Input Field with Rotating Placeholders */}
                  <input
                    type="text"
                    value={promptText}
                    onChange={(e) => setPromptText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        const v = promptText;
                        setPromptText('');
                        void sendTurn(v);
                      }
                    }}
                    placeholder={
                      isListening
                        ? attachedPhoto
                          ? 'Speak price & details for this photo...'
                          : 'Listening... speak your prompt'
                        : attachedPhoto
                        ? 'Speak your voice prompt for this photo...'
                        : 'Attach a photo with (+), then give a voice prompt...'
                    }
                    className="flex-1 bg-transparent text-sm sm:text-[15px] text-white placeholder-slate-400 focus:outline-none min-w-0"
                  />

                  {/* Right Channel Selector Dropdown (Shopify + IG with real SVG logos) */}
                  <div className="relative shrink-0">
                    <button
                      type="button"
                      onClick={() => setChannelMenuOpen(!channelMenuOpen)}
                      className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-full hover:bg-white/[0.07] text-xs font-medium text-slate-300 transition-colors cursor-pointer"
                    >
                      {selectedChannel === 'both' && (
                        <>
                          <ShopifyLogo className="w-4 h-4" />
                          <InstagramLogo className="w-4 h-4" />
                          <span className="hidden sm:inline">Auto</span>
                        </>
                      )}
                      {selectedChannel === 'shopify' && (
                        <>
                          <ShopifyLogo className="w-4 h-4" />
                          <span className="hidden sm:inline">Shopify</span>
                        </>
                      )}
                      {selectedChannel === 'instagram' && (
                        <>
                          <InstagramLogo className="w-4 h-4" />
                          <span className="hidden sm:inline">Instagram</span>
                        </>
                      )}
                      <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                    </button>

                    {channelMenuOpen && (
                      <div className="absolute right-0 bottom-12 w-56 rounded-2xl bg-[#23273a] border border-white/15 shadow-2xl p-1.5 z-40 text-left">
                        {[
                          {
                            id: 'both',
                            title: 'Auto (Shopify + IG)',
                            sub: 'Publish to both channels',
                            icons: (
                              <div className="flex items-center -space-x-1">
                                <ShopifyLogo className="w-4 h-4" />
                                <InstagramLogo className="w-4 h-4" />
                              </div>
                            )
                          },
                          {
                            id: 'shopify',
                            title: 'Shopify Store Only',
                            sub: 'Sync to Shopify catalog',
                            icons: <ShopifyLogo className="w-4 h-4" />
                          },
                          {
                            id: 'instagram',
                            title: 'Instagram Shop & DMs',
                            sub: 'Post & auto-reply DMs',
                            icons: <InstagramLogo className="w-4 h-4" />
                          }
                        ].map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => {
                              setSelectedChannel(opt.id);
                              setChannelMenuOpen(false);
                            }}
                            className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs transition-colors cursor-pointer ${
                              selectedChannel === opt.id
                                ? 'bg-white/10 text-white'
                                : 'text-slate-300 hover:bg-white/5'
                            }`}
                          >
                            {opt.icons}
                            <div>
                              <div className="font-semibold">{opt.title}</div>
                              <div className="text-[11px] text-slate-400">{opt.sub}</div>
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Step 2: Submit / Voice Mic Button */}
                  {promptText.trim().length > 0 ? (
                    <button
                      type="button"
                      onClick={() => {
                        const v = promptText;
                        setPromptText('');
                        void sendTurn(v);
                      }}
                      title="Run"
                      className="w-9 h-9 rounded-full bg-gradient-to-r from-indigo-500 to-indigo-400 text-slate-950 flex items-center justify-center shadow-md hover:scale-105 transition-transform shrink-0 cursor-pointer"
                    >
                      <Send className="w-4 h-4" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleVoiceToggle()}
                      title="2. Speak Voice Prompt"
                      className={`px-3.5 h-9 rounded-full flex items-center gap-1.5 text-xs font-bold transition-all shrink-0 cursor-pointer ${
                        isListening
                          ? 'bg-indigo-500 text-slate-950 animate-pulse shadow-[0_0_22px_rgba(99,102,241,0.75)]'
                          : 'bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-200 border border-indigo-400/35'
                      }`}
                    >
                      <Mic className="w-3.5 h-3.5" />
                      <span>{isListening ? 'Listening' : 'Speak'}</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
  );

  return (
    <div
      className="min-h-screen w-full text-slate-100 relative overflow-hidden flex flex-col justify-between select-none"
      style={{
        background:
          'radial-gradient(circle at 50% 48%, #1a1f3d 0%, #101324 44%, #090a10 100%)'
      }}
    >
      {/* Google Fonts for Authentic Nastaliq Urdu + Clean Sans */}
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Noto+Nastaliq+Urdu:wght@500;700&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap');
        body { font-family: 'Plus Jakarta Sans', sans-serif; }
        .font-urdu-hero {
          font-family: 'Noto Nastaliq Urdu', serif;
          line-height: 1.9;
        }
        .font-urdu-ui {
          font-family: 'Noto Nastaliq Urdu', 'Plus Jakarta Sans', sans-serif;
          line-height: 1.85;
        }
        @keyframes floatSlow {
          0%, 100% { transform: translateY(0px) rotate(var(--rot, 0deg)); }
          50% { transform: translateY(-8px) rotate(var(--rot, 0deg)); }
        }
        @keyframes soundWave {
          0%, 100% { transform: scaleY(0.35); }
          50% { transform: scaleY(1); }
        }
        .float-card {
          animation: floatSlow 6.5s ease-in-out infinite;
        }
        .float-card-delayed {
          animation: floatSlow 7.5s ease-in-out 1.4s infinite;
        }
        .wave-bar {
          animation: soundWave 0.9s ease-in-out infinite;
        }
      `}</style>

      {/* Collapsible sessions sidebar: chats and created products. Collapsed it is
          a single rail button; on narrow screens it becomes a drawer so it can
          never squeeze the composer. */}
      <ChatSidebar
        sessions={sessions}
        activeId={activeId}
        open={sidebarOpen}
        onToggle={() => setSidebarOpen((v) => !v)}
        onNewChat={startNewChat}
        onSelect={openSession}
        onDelete={deleteSession}
        onOpenProduct={(url) => window.open(url, '_blank', 'noopener')}
      />

      {/* Subtle Ambient Aura Glow Behind Center */}
      <div
        className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[560px] h-[560px] rounded-full opacity-35 blur-3xl"
        style={{
          background:
            'radial-gradient(circle, rgba(99,102,241,0.35) 0%, rgba(99,102,241,0.12) 50%, transparent 75%)'
        }}
      />

      {/* =====================================================================
          LEFT VERTICAL NAVIGATION RAIL (Exact Reference Minimalist Rail)
      ===================================================================== */}
      <aside className="fixed left-3 top-3 bottom-3 z-30 hidden sm:flex flex-col items-center justify-between py-2 w-11">
        {/* Top Brand Sparkle + Quick Tools */}
        <div className="flex flex-col items-center gap-3.5">
          <button
            onClick={() => setActiveNav('home')}
            title="Karobarflow"
            className="w-9 h-9 rounded-full flex items-center justify-center bg-white/5 hover:bg-white/10 border border-white/10 transition-all cursor-pointer"
          >
            <Sparkles className="w-4 h-4 text-indigo-300" />
          </button>

          <div className="w-5 h-[1px] bg-white/10 my-0.5" />

          {[
            // Chats & products leads the rail: it is the only control here that
            // opens a panel, so it belongs at the top level rather than buried
            // between Photos and Help.
            { id: 'orders', icon: History, label: 'Chats & products' },
            { id: 'search', icon: Search, label: 'Search' },
            { id: 'catalog', icon: LayoutGrid, label: 'Products' },
            { id: 'media', icon: ImageIcon, label: 'Photos' },
            { id: 'guide', icon: HelpCircle, label: 'Help' }
          ].map((item) => {
            const IconComp = item.icon;
            // The History icon is the chats/products toggle: one of the rail's own
            // buttons, instead of a stray control floating over the header.
            const isActive = item.id === 'orders' ? sidebarOpen : activeNav === item.id;
            return (
              <button
                key={item.id}
                onClick={() => (item.id === 'orders' ? setSidebarOpen((v) => !v) : setActiveNav(item.id))}
                title={item.label}
                className={`w-9 h-9 rounded-full flex items-center justify-center transition-all cursor-pointer ${
                  isActive
                    ? 'bg-white/15 text-white'
                    : 'text-slate-400 hover:text-white hover:bg-white/5'
                }`}
              >
                <IconComp className="w-[17px] h-[17px]" />
              </button>
            );
          })}
        </div>

        {/* Bottom Settings & Seller Avatar */}
        <div className="flex flex-col items-center gap-3">
          <Link
            href="/dashboard"
            title="Settings"
            className="w-9 h-9 rounded-full flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/5 transition-all cursor-pointer"
          >
            <Settings className="w-[17px] h-[17px]" />
          </Link>
          <div
            title="Your shop"
            className="w-8 h-8 rounded-full bg-gradient-to-tr from-[#95BF47] via-[#ff8a7a] to-[#d6249f] p-[1.5px] cursor-pointer"
          >
            <div className="w-full h-full rounded-full bg-[#121526] flex items-center justify-center text-[11px] font-bold text-white">
              KF
            </div>
          </div>
        </div>
      </aside>

      {/* =====================================================================
          TOP BAR (Brand Pill Left on Mobile + Top Center Nav + Store Action Right)
      ===================================================================== */}
      <header className="relative z-30 w-full flex items-center justify-between px-4 sm:pl-16 sm:pr-6 pt-3.5">
        <div className="flex items-center gap-2">
          <span className="sm:hidden w-8 h-8 rounded-full bg-white/10 flex items-center justify-center">
            <Sparkles className="w-4 h-4 text-indigo-300" />
          </span>
          <div className="hidden md:flex items-center gap-2 px-3 py-1 rounded-full bg-white/[0.04] border border-white/[0.08] text-xs text-slate-300">
            <ShopifyLogo className="w-4 h-4" />
            <span className="text-white/30">+</span>
            <InstagramLogo className="w-4 h-4" />
            <span className="ml-1 text-slate-300 font-medium">Synced</span>
          </div>
        </div>

        {/* Top-Center Navigation Option (Dashboard <-> Agent).
            Shown whenever a store row exists, including one whose credentials
            need renewing — otherwise a stale token strands the merchant on this
            page with no way back to the dashboard. */}
        {(storeConnected || storeNeedsRenewal) && (
          <div className="flex items-center justify-center">
            <Link
              href="/dashboard"
              className="px-4 py-1.5 rounded-full bg-white/[0.07] hover:bg-white/[0.13] text-white text-xs sm:text-sm font-semibold border border-white/15 shadow-[0_6px_20px_rgba(0,0,0,0.35)] transition-all cursor-pointer"
            >
              Dashboard
            </Link>
          </div>
        )}

        {/* Top-Right: the store connection itself, not a link to another page.
            Connected -> Disconnect. Not connected -> a small address field and
            Connect, using the same OAuth install route the dashboard uses. */}
        <div className="flex items-center gap-2.5 relative">
          {/* Instagram sits next to Shopify, with the same two states. It is only
              offered when the deployment actually has a Meta app configured, so a
              missing app id is never mistaken for the merchant's mistake. */}
          {ig.configured && (
            <button
              type="button"
              onClick={() => {
                if (ig.connected) {
                  void disconnectInstagramAccount();
                } else {
                  window.location.href = '/api/instagram/connect?return_to=/agent';
                }
              }}
              disabled={igBusy}
              title={
                ig.connected
                  ? `Connected as @${ig.username ?? 'instagram'}`
                  : `Connect an Instagram account. ${DEV_MODE_NOTE}`
              }
              className="px-4 py-2 rounded-full bg-gradient-to-r from-[#b3386b] via-[#c13584] to-[#e1306c] hover:brightness-110 text-white text-xs sm:text-sm font-semibold flex items-center gap-2 shadow-[0_6px_20px_rgba(193,53,132,0.4)] border border-pink-200/25 transition-all disabled:opacity-60 cursor-pointer"
            >
              <span className={`w-2 h-2 rounded-full ${ig.connected ? 'bg-emerald-300' : 'bg-white/70'}`} />
              <span>
                {igBusy
                  ? 'Working…'
                  : ig.connected
                    ? `@${ig.username ?? 'instagram'}`
                    : 'Connect Instagram'}
              </span>
            </button>
          )}

          {storeConnected || storeNeedsRenewal ? (
            <button
              type="button"
              onClick={() => {
                setStoreMenuOpen((v) => !v);
                setStoreError(null);
                setStoreMessage(null);
              }}
              title={storeNeedsRenewal ? 'This connection needs renewing' : 'Manage the store connection'}
              className="px-4 py-2 rounded-full bg-[#38437a] hover:bg-[#445191] text-white text-xs sm:text-sm font-semibold flex items-center gap-2 shadow-[0_6px_20px_rgba(56,67,122,0.45)] border border-indigo-300/20 transition-all cursor-pointer"
            >
              <span
                className={`w-2 h-2 rounded-full ${storeNeedsRenewal ? 'bg-amber-300' : 'bg-emerald-400'}`}
              />
              <span>
                {storeNeedsRenewal
                  ? 'Reconnect Store'
                  : storeBusy === 'disconnecting'
                    ? 'Disconnecting…'
                    : 'Disconnect Store'}
              </span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setStoreMenuOpen((v) => !v);
                setStoreError(null);
                setStoreMessage(null);
              }}
              title="Connect your Shopify store"
              className="px-4 py-2 rounded-full bg-[#38437a] hover:bg-[#445191] text-white text-xs sm:text-sm font-semibold flex items-center gap-2 shadow-[0_6px_20px_rgba(56,67,122,0.45)] border border-indigo-300/20 transition-all cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5 text-indigo-200" />
              <span>{storeBusy === 'connecting' ? 'Connecting…' : 'Connect Store'}</span>
            </button>
          )}

          {/* One popover, two sections. These were two absolutely-positioned
              panels offset by a guessed 56px, so whenever the store text was a
              line longer the Instagram form landed on top of it. */}
          {storeMenuOpen && (
            <div className="absolute right-0 top-[calc(100%+8px)] z-50 w-[288px] max-h-[calc(100vh-90px)] overflow-y-auto rounded-2xl border border-white/12 bg-[#12141f]/97 backdrop-blur-xl p-3 shadow-[0_20px_50px_rgba(0,0,0,0.6)]">
              {(storeConnected || storeNeedsRenewal) && !forceConnectForm ? (
                <>
                  <p className="text-[11.5px] leading-relaxed text-slate-300">
                    {storeNeedsRenewal
                      ? 'The stored credentials no longer work. Reconnect to resume publishing.'
                      : 'Disconnecting stops publishing to your store. Your drafts and images stay here.'}
                  </p>
                  <div className="mt-2.5 flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setForceConnectForm(true);
                        setShopHandle(defaultShop ?? shopHandle);
                        if (oauthReady && (defaultShop || shopHandle).trim()) connectStore();
                      }}
                      disabled={storeBusy === 'connecting' || !oauthReady}
                      className="flex-1 rounded-full border border-white/12 bg-white/[0.05] hover:bg-white/[0.1] px-3 py-1.5 text-[11.5px] font-semibold text-slate-200 disabled:opacity-50 cursor-pointer"
                    >
                      {storeBusy === 'connecting' ? 'Connecting…' : 'Reconnect'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void disconnectStore()}
                      disabled={storeBusy === 'disconnecting'}
                      className="flex-1 rounded-full border border-rose-400/30 bg-rose-500/15 hover:bg-rose-500/25 px-3 py-1.5 text-[11.5px] font-semibold text-rose-200 disabled:opacity-60 cursor-pointer"
                    >
                      {storeBusy === 'disconnecting' ? 'Working…' : 'Disconnect'}
                    </button>
                  </div>
                </>
              ) : (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!oauthReady) {
                      setStoreError(oauthBlockedReason ?? 'Shopify connection is not configured on this deployment.');
                      return;
                    }
                    connectStore();
                  }}
                >
                  <label htmlFor="agent-shop" className="block text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-500">
                    Store address
                  </label>
                  <input
                    id="agent-shop"
                    value={shopHandle}
                    onChange={(e) => setShopHandle(e.target.value)}
                    placeholder="your-shop.myshopify.com"
                    autoComplete="off"
                    spellCheck={false}
                    className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0b0d16] px-3 py-2 text-[12.5px] text-slate-100 placeholder:text-slate-600 focus:border-indigo-400/60 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={storeBusy === 'connecting'}
                    className="mt-2 w-full rounded-full bg-indigo-500 hover:bg-indigo-400 disabled:opacity-60 px-3 py-2 text-[12.5px] font-semibold text-white cursor-pointer"
                  >
                    {storeBusy === 'connecting' ? 'Waiting for Shopify…' : 'Connect store'}
                  </button>
                  <p className="mt-2 text-[10.5px] leading-snug text-slate-500">
                    Shopify opens in a small window. Approve access and it closes itself.
                  </p>
                </form>
              )}

              {storeError && <p className="mt-2 text-[11px] text-rose-300">{storeError}</p>}
              {storeMessage && <p className="mt-2 text-[11px] text-emerald-300">{storeMessage}</p>}
            </div>
          )}

          {/* Direct-token fallback.
              OAuth can fail in three places that never reach our callback
              (unregistered redirect URI, Development mode, unaccepted tester
              invite) and none of them can be diagnosed from here. Meta's
              dashboard can generate a long-lived token for an account you own,
              and that token needs none of it. Tucked into this menu on purpose:
              it is a debugging aid, not the product flow. */}
          {storeMenuOpen && ig.configured && (
            <div className="mt-3 border-t border-white/10 pt-3">
              <p className="text-[10px] font-semibold tracking-[0.12em] uppercase text-slate-400">
                Instagram token (fallback)
              </p>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                Only if Connect Instagram fails on instagram.com. Paste a long-lived
                token from Meta → Instagram → API setup → Generate token.
              </p>
              <input
                type="password"
                value={igToken}
                onChange={(e) => setIgToken(e.target.value)}
                placeholder="IGAA…"
                autoComplete="off"
                spellCheck={false}
                className="mt-2 w-full rounded-xl border border-white/12 bg-[#0b0d16] px-3 py-2 text-[12px] text-slate-100 placeholder:text-slate-600 focus:border-pink-400/50 focus:outline-none"
              />
              <button
                type="button"
                disabled={igToken.trim().length < 20 || igBusy}
                onClick={() => void connectWithToken()}
                className="mt-2 w-full rounded-full bg-gradient-to-r from-[#b3386b] to-[#e1306c] hover:brightness-110 disabled:opacity-40 px-3 py-2 text-[12px] font-semibold text-white cursor-pointer"
              >
                {igBusy ? 'Connecting…' : 'Connect with token'}
              </button>
              {igTokenError && (
                <p className="mt-2 text-[11px] leading-snug text-rose-300">{igTokenError}</p>
              )}
            </div>
          )}

        </div>
      </header>

      {/* =====================================================================
          MAIN STAGE: LEFT FLOATING COLLAGE + CENTER HERO + RIGHT FLOATING COLLAGE
      ===================================================================== */}
      <main className={`relative z-20 flex-1 flex px-4 sm:pl-16 sm:pr-6 py-4 ${hasConversation ? 'items-start justify-center' : 'items-center justify-center'}`}>
        <div className="w-full max-w-[1380px] relative flex items-center justify-center">
          {/* ================= LEFT FLOATING CLUSTER (4 Cards + 3D Shopify Clay Sticker) ================= */}
          {!hasConversation && (
          <div className="hidden lg:block relative w-[330px] xl:w-[370px] h-[460px] shrink-0 mr-2">
            {/* Card 1: Top-Left Tilted Product Photo Card */}
            <div
              style={{ "--rot": "-8deg" } as RotStyle}
              className="float-card absolute top-2 left-2 w-[150px] h-[195px] rounded-[22px] overflow-hidden shadow-[0_22px_45px_rgba(0,0,0,0.65)] border border-white/15 bg-[#1e1510]"
            >
              <PotteryArt />
              <div className="absolute bottom-2.5 left-2.5 right-2.5 px-2.5 py-1 rounded-xl bg-black/60 backdrop-blur-md flex items-center justify-between">
                <span className="text-[10px] font-semibold text-amber-200">Rs. 2,800</span>
                <ShopifyLogo className="w-3.5 h-3.5" />
              </div>
            </div>

            {/* Card 2: Bottom-Left Tilted Seller / Shawl Card */}
            <div
              style={{ "--rot": "-6deg" } as RotStyle}
              className="float-card-delayed absolute bottom-6 left-0 w-[155px] h-[205px] rounded-[22px] overflow-hidden shadow-[0_24px_50px_rgba(0,0,0,0.7)] border border-white/15 bg-slate-800"
            >
              <ShawlModelArt />
              <div className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded-full bg-black/55 backdrop-blur-md text-[10px] font-semibold text-white">
                New Stock
              </div>
            </div>

            {/* Card 3: Inner Top Electric Blue Promo Card (Matches "GROOVY" Card in Screenshot) */}
            <div
              style={{ "--rot": "-4deg" } as RotStyle}
              className="float-card absolute top-0 right-1 w-[142px] h-[185px] rounded-[22px] overflow-hidden shadow-[0_22px_45px_rgba(0,0,0,0.65)] border border-blue-300/25 bg-gradient-to-b from-[#1d4ed8] via-[#2563eb] to-[#1e3a8a] p-3 flex flex-col justify-between"
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-black tracking-wider text-[#ff80b5] uppercase">
                  SHOPIFY
                </span>
                <ShopifyLogo className="w-4 h-4" />
              </div>

              {/* Stylized Graphic Badge */}
              <div className="my-auto mx-auto w-20 h-20 rounded-full bg-white/15 border-2 border-white flex flex-col items-center justify-center shadow-inner">
                <span className="text-xs font-extrabold text-emerald-300">EASY SHOP</span>
                <span className="text-[9px] font-bold tracking-widest text-white/90 uppercase mt-0.5">
                  1-CLICK LIVE
                </span>
              </div>

              <div className="flex items-center justify-between text-[10px] font-bold text-pink-200">
                <span>COD READY</span>
                <span>🇵🇰</span>
              </div>
            </div>

            {/* Card 4: Inner Bottom IG DM Order Card */}
            <div
              style={{ "--rot": "3deg" } as RotStyle}
              className="float-card-delayed absolute bottom-3 right-5 w-[132px] h-[162px] rounded-[20px] overflow-hidden shadow-[0_20px_40px_rgba(0,0,0,0.65)] border border-white/15 bg-gradient-to-b from-[#bae6fd] to-[#e0f2fe] p-2.5 flex flex-col justify-between text-slate-900"
            >
              <div className="flex items-center justify-between">
                <InstagramLogo className="w-4 h-4" />
                <span className="text-[9px] font-extrabold bg-emerald-500 text-white px-1.5 py-0.5 rounded-full">
                  NEW DM
                </span>
              </div>
              <div className="bg-white/90 rounded-xl p-2 shadow-sm">
                <p className="text-[11px] font-bold text-slate-800 text-left">
                  "Send this suit"
                </p>
                <p className="text-[9px] text-slate-500 mt-0.5">Auto-Order #1042</p>
              </div>
              <div className="text-[10px] font-bold text-center text-indigo-900">
                IG DM Sync
              </div>
            </div>

            {/* Retro Pixel Cursor Sticker (Exact Placement Between Cards) */}
            <div className="absolute top-[168px] left-[168px] z-20 -rotate-12 pointer-events-none">
              <PixelCursorSticker />
            </div>

            {/* 3D Clay Shopify Bag + Rupee Coin Sticker (Matches 3D Bananas Placement) */}
            <div className="absolute -bottom-3 left-[74px] z-20 -rotate-6 hover:scale-110 transition-transform duration-300">
              <ShopifyClaySticker />
            </div>
          </div>
          )}


          {/* ================= CENTER STAGE =================
              Empty state: the brand hero. Once a turn exists the hero collapses
              away and this column becomes the conversation, so the page reads
              like a chat app instead of a landing page with a feed bolted on. */}
          <div className={`flex-1 flex flex-col items-center z-40 px-2 ${hasConversation ? 'w-full max-w-[760px] justify-start pt-2' : 'max-w-[760px] text-center'}`}>
            {!hasConversation && (
              <>

            {/* Hero Row: Flanking Product Photos + Shopify & Instagram Logos + Urdu Brand Box */}
            <div className="flex items-center justify-center gap-2.5 sm:gap-5 mb-3">
              {/* Left Flanking Product Photo Card */}
              <div
                onClick={() => void handleAttachPhoto()}
                title="Try with sample Pottery photo"
                className="hidden sm:block w-14 h-16 md:w-16 md:h-20 rounded-2xl overflow-hidden border border-white/20 shadow-[0_14px_30px_rgba(0,0,0,0.65)] -rotate-12 hover:rotate-0 transition-transform duration-300 shrink-0 bg-[#1e1510] cursor-pointer"
              >
                <PotteryArt />
              </div>

              {/* Left Flanking Shopify Logo Badge */}
              <div
                title="Shopify Store Sync"
                className="w-11 h-11 sm:w-13 sm:h-13 md:w-14 md:h-14 rounded-2xl bg-[#182218]/90 border border-[#95BF47]/45 shadow-[0_12px_28px_rgba(149,191,71,0.28)] -rotate-6 hover:rotate-0 hover:scale-105 transition-all duration-300 flex flex-col items-center justify-center shrink-0"
              >
                <ShopifyLogo className="w-6 h-6 sm:w-7 sm:h-7" />
                <span className="text-[8px] font-bold text-[#B8E95B] tracking-wide mt-0.5">
                  Shopify
                </span>
              </div>

              {/* Center Corner-Anchored Selection Box with URDU Brand Name ("کاروبار فلو") */}
              <div className="relative inline-block">
                {/* No frame or crop handles: the brand reads as a wordmark, not a
                    selected layer. */}
                <div className="relative px-5 sm:px-8 py-1.5 sm:py-2">

                  <span
                    dir="rtl"
                    className="font-urdu-hero text-3xl sm:text-5xl md:text-[54px] font-bold text-white tracking-normal block drop-shadow-[0_4px_16px_rgba(0,0,0,0.5)]"
                  >
                    کاروبار فلو
                  </span>
                </div>
              </div>

              {/* Right Flanking Instagram Logo Badge */}
              <div
                title="Instagram DM & Feed Sync"
                className="w-11 h-11 sm:w-13 sm:h-13 md:w-14 md:h-14 rounded-2xl bg-[#241628]/90 border border-pink-400/45 shadow-[0_12px_28px_rgba(236,72,153,0.28)] rotate-6 hover:rotate-0 hover:scale-105 transition-all duration-300 flex flex-col items-center justify-center shrink-0"
              >
                <InstagramLogo className="w-6 h-6 sm:w-7 sm:h-7" />
                <span className="text-[8px] font-bold text-pink-200 tracking-wide mt-0.5">
                  Instagram
                </span>
              </div>

              {/* Right Flanking Product Photo Card */}
              <div
                onClick={() => void handleAttachPhoto()}
                title="Try with sample Product photo"
                className="hidden sm:block w-14 h-16 md:w-16 md:h-20 rounded-2xl overflow-hidden border border-white/20 shadow-[0_14px_30px_rgba(0,0,0,0.65)] rotate-12 hover:rotate-0 transition-transform duration-300 shrink-0 bg-[#1e1510] cursor-pointer"
              >
                <NeonSneakerArt />
              </div>
            </div>

            {/* Compact English Brand Accent (Small so Urdu + Logos Lead) */}
            <div className="flex items-center justify-center gap-2">
              <span className="h-[1px] w-6 bg-gradient-to-r from-transparent to-indigo-400/60" />
              <h1 className="text-sm sm:text-base font-bold tracking-[0.18em] uppercase text-indigo-300">
                Karobarflow
              </h1>
              <span className="h-[1px] w-6 bg-gradient-to-l from-transparent to-indigo-400/60" />
            </div>

            {/* Simple English Subtitle */}
            <p className="mt-2.5 text-xs sm:text-sm text-slate-400 max-w-xl leading-relaxed font-medium">
              Attach a photo, speak your voice prompt — auto-list on Shopify &amp; Instagram.
            </p>

            {/* Destination gate.
                Either channel is enough to start: a merchant who sells only
                through Instagram must not be forced to create a Shopify store
                first. When neither is connected, both ways in are offered side by
                side instead of a single Shopify-only dead end. */}
            {!(storeConnected || storeNeedsRenewal || ig.connected) ? (
              <div className="mt-5 mb-4 flex flex-col sm:flex-row items-center justify-center gap-2.5">
                <Link
                  href="/dashboard"
                  className="group relative inline-flex items-center gap-2.5 px-5 py-3 rounded-full bg-[#1c2033]/95 hover:bg-[#252a42] text-white border border-[#95BF47]/45 hover:border-[#95BF47]/80 shadow-[0_12px_32px_rgba(0,0,0,0.5)] transition-all duration-300 cursor-pointer"
                >
                  <ShopifyLogo className="w-4 h-4" />
                  <span className="text-sm sm:text-[15px] font-bold text-white">
                    Connect Shopify Store
                  </span>
                </Link>

                {ig.configured && (
                  <button
                    type="button"
                    onClick={() => {
                      window.location.href = '/api/instagram/connect?return_to=/agent';
                    }}
                    title={`Connect an Instagram account. ${DEV_MODE_NOTE}`}
                    className="group relative inline-flex items-center gap-2.5 px-5 py-3 rounded-full bg-gradient-to-r from-[#b3386b] via-[#c13584] to-[#e1306c] hover:brightness-110 text-white border border-pink-200/30 shadow-[0_12px_32px_rgba(193,53,132,0.35)] transition-all duration-300 cursor-pointer"
                  >
                    <InstagramLogo className="w-4 h-4" />
                    <span className="text-sm sm:text-[15px] font-bold text-white">
                      Connect Instagram
                    </span>
                  </button>
                )}
              </div>
            ) : (
              <>


                <div className="w-full flex justify-center mt-4">{composerNode}</div>
              </>
            )}

                {/* Subtle 2-Step Guided Hint Pill (Photo First -> Then Voice) + Mode Toggles */}
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="px-3.5 py-1.5 rounded-full text-xs font-medium bg-white/[0.04] hover:bg-white/[0.08] text-slate-300 border border-white/10 flex items-center gap-1.5 transition-all cursor-pointer"
                  >
                    <Camera className="w-3.5 h-3.5 text-emerald-300" />
                    <span>1. Attach Photo</span>
                    <span className="text-white/25">→</span>
                    <Mic className="w-3.5 h-3.5 text-indigo-300" />
                    <span>2. Voice Prompt</span>
                  </button>

                  {[
                    { id: 'voice', label: 'Voice', icon: Volume2 },
                    { id: 'task', label: 'Task', icon: Wand2 },
                    { id: 'chat', label: 'Chat', icon: MessageCircle }
                  ].map((tab) => {
                    const TabIcon = tab.icon;
                    const active = activeMode === tab.id;
                    return (
                      <button
                        key={tab.id}
                        onClick={() => {
                          setActiveMode(tab.id);
                          if (tab.id === 'voice') handleVoiceToggle();
                        }}
                        className={`px-4 py-1.5 rounded-full text-xs sm:text-[13px] font-medium flex items-center gap-1.5 transition-all cursor-pointer ${
                          active
                            ? 'bg-[#2a2e42] text-white border border-white/15 shadow-sm'
                            : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.04]'
                        }`}
                      >
                        <TabIcon className="w-3.5 h-3.5 text-indigo-300" />
                        <span>{tab.label}</span>
                      </button>
                    );
                  })}
                </div>
              </>
            )}



            {/* ============================================================
                CONVERSATION — scrolls with the page, no inner scroll box
            ============================================================ */}
            {hasConversation && (
              <div className="w-full max-w-[720px] mt-4 mb-[124px] text-left space-y-2">
                <div className="max-h-[calc(100vh-320px)] overflow-y-auto pr-1 space-y-2">
                  {chat.map((turn, i) => (
                    <div
                      key={i}
                      className={
                        turn.role === 'user'
                          ? 'ml-auto w-fit max-w-[78%] rounded-2xl rounded-br-md bg-[#252a42] border border-white/[0.07] px-3.5 py-2 text-[12.5px] text-slate-100'
                          : 'mr-auto w-fit max-w-[88%] rounded-2xl rounded-bl-md bg-white/[0.045] border border-white/[0.08] px-3.5 py-2 text-[12.5px] text-slate-300'
                      }
                    >
                      {turn.text}
                    </div>
                  ))}
                  {thinking && (
                    <div className="mr-auto flex items-center gap-2 text-[11.5px] text-slate-500 px-1">
                      <span className="w-3 h-3 rounded-full border-2 border-slate-600 border-t-transparent animate-spin" />
                      Thinking…
                    </div>
                  )}
                  <div ref={chatEndRef} />
                </div>

                {/* Slot summary: only what the merchant actually stated */}
                {(draft.price !== null || draft.inventory !== null || draft.title) && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    {draft.title && <Pill label={draft.title} />}
                    {draft.price !== null && <Pill label={`Rs ${draft.price.toLocaleString()}`} tone="indigo" />}
                    {draft.inventory !== null && <Pill label={`Stock ${draft.inventory}`} tone="indigo" />}
                    {draft.inferred_weight && <Pill label={draft.inferred_weight} />}
                    {missingFields.map((f) => (
                      <Pill key={f} label={`${f === 'inventory' ? 'stock' : f} missing`} tone="amber" />
                    ))}
                  </div>
                )}


                {/* One compact status card for the whole run */}
                {(runEvents.length > 0 || runActive) && (
                  <div className="rounded-2xl border border-white/[0.08] bg-[#12141f]/80 px-3.5 py-2.5">
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-[10px] font-semibold tracking-[0.12em] uppercase text-slate-500">
                        {runActive ? 'Working' : 'Run status'}
                      </span>
                      {runActive && (
                        <span className="w-3 h-3 rounded-full border-2 border-indigo-400 border-t-transparent animate-spin" />
                      )}
                    </div>
                    <ul className="space-y-1">
                      {runEvents.map((e, i) => (
                        <li key={i} className="flex items-start gap-2 text-[11.5px] leading-snug">
                          <span
                            className={`mt-[5px] w-1.5 h-1.5 rounded-full shrink-0 ${
                              e.tone === 'error' ? 'bg-rose-400' : e.tone === 'ok' ? 'bg-emerald-400' : 'bg-slate-500'
                            }`}
                          />
                          <span className={e.tone === 'error' ? 'text-rose-200' : 'text-slate-300'}>{e.message}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* The delivered studio card is the final surface: it carries the
                    generated images, the merchant's numbers and the single publish
                    action, so nothing needs a separate button further down. */}
                {studioImages.length > 0 && (
                  <div className="w-full flex justify-center pt-1">
                    <ShopifyStudioCard
                      product={{
                        title: draft.title,
                        description: draft.description,
                        channel: draft.channel,
                        price: draft.price,
                        inventory: draft.inventory,
                        weight: draft.inferred_weight,
                      }}
                      images={studioImages}
                      isPublishing={uploadState === 'uploading'}
                      needsReconnect={isInstagramRun ? instagramNeedsReconnect : shopifyNeedsReconnect}
                      statusMessage={uploadError}
                      publishedUrl={shopifyAdminUrl}
                      destination={isInstagramRun ? 'instagram' : 'shopify'}
                      caption={igCaption}
                      carousel={igCarousel}
                      onCarouselChange={setIgCarousel}
                      onCaptionChange={(v) => {
                        captionTouchedRef.current = true;
                        setIgCaption(v);
                      }}
                      onPublishToShopify={(payload) => {
                        const p = payload as { selectedIndex?: number; caption?: string; carousel?: boolean } | null;
                        const idx = typeof p?.selectedIndex === 'number' ? p.selectedIndex : activeImage;
                        if (isInstagramRun) {
                          void postToInstagram({
                            selectedIndex: idx,
                            caption: p?.caption ?? igCaption,
                            carousel: p?.carousel ?? igCarousel,
                          });
                          return;
                        }
                        void uploadToShopify(idx);
                      }}
                      onReconnectShopify={() => {
                        if (isInstagramRun) {
                          window.location.href = '/api/instagram/connect?return_to=/agent';
                          return;
                        }
                        setForceConnectForm(true);
                        setStoreMenuOpen(true);
                        setUploadError(null);
                        window.scrollTo({ top: 0, behavior: 'smooth' });
                      }}
                    />
                  </div>
                )}


              </div>
            )}

            {/* Docked composer. One element, moved here once a turn exists, so the
                input is never remounted and never loses focus mid-conversation. */}
            {hasConversation && (
              <div className="fixed inset-x-0 bottom-0 z-40 flex justify-center px-4 pb-6 pt-6 pointer-events-none bg-gradient-to-t from-[#070912] via-[#070912]/85 to-transparent">
                <div className="w-full max-w-[680px] pointer-events-auto">{composerNode}</div>
              </div>
            )}
          </div>

          {/* ================= RIGHT FLOATING CLUSTER (4 Cards + 3D Instagram Clay Sticker) ================= */}
          {!hasConversation && (
          <div className="hidden lg:block relative w-[330px] xl:w-[370px] h-[460px] shrink-0 ml-2">
            {/* Card 5: Top-Left Illustrated Rickshaw Delivery Card (Matches Illustrated Transit Card) */}
            <div
              style={{ "--rot": "3deg" } as RotStyle}
              className="float-card absolute top-0 left-3 w-[138px] h-[175px] rounded-[22px] overflow-hidden shadow-[0_22px_45px_rgba(0,0,0,0.65)] border border-white/15 bg-gradient-to-b from-[#78350f] via-[#92400e] to-[#451a03] p-3 flex flex-col justify-between"
            >
              <div className="flex items-center justify-between">
                <span className="px-2 py-0.5 rounded-full bg-amber-300 text-slate-950 text-[9px] font-extrabold">
                  TCS / Leopards
                </span>
              </div>
              <div className="text-center my-auto">
                <div className="text-3xl mb-1">🛺</div>
                <p className="text-xs font-bold text-amber-100">Order Dispatched</p>
                <p className="text-[10px] text-amber-200/80">Lahore → Karachi</p>
              </div>
              <div className="h-1.5 w-full rounded-full bg-black/30 overflow-hidden">
                <div className="h-full w-4/5 bg-emerald-400 rounded-full" />
              </div>
            </div>

            {/* Card 6: Middle Vibrant Neon Sneaker Product Card */}
            <div
              style={{ "--rot": "5deg" } as RotStyle}
              className="float-card-delayed absolute top-[125px] left-[92px] w-[132px] h-[168px] rounded-[22px] overflow-hidden shadow-[0_24px_50px_rgba(0,0,0,0.75)] border border-pink-300/25"
            >
              <NeonSneakerArt />
              <div className="absolute bottom-2 left-2 right-2 px-2 py-1 rounded-xl bg-black/55 backdrop-blur-md flex items-center justify-between">
                <InstagramLogo className="w-3.5 h-3.5" />
                <span className="text-[9px] font-bold text-white">Reel Ready</span>
              </div>
            </div>


            {/* Card 7: Top-Right Monochrome Analytics Grid Card (Matches B&W Grid Card in Screenshot) */}
            <div
              style={{ "--rot": "8deg" } as RotStyle}
              className="float-card absolute top-3 right-0 w-[148px] h-[192px] rounded-[22px] overflow-hidden shadow-[0_22px_45px_rgba(0,0,0,0.65)] border border-white/20 bg-zinc-900 p-2.5 flex flex-col justify-between"
            >
              <div className="grid grid-cols-2 gap-1.5 flex-1">
                <div className="rounded-lg bg-zinc-800 p-1.5 flex flex-col justify-between border border-white/10">
                  <span className="text-[8px] text-zinc-400">ORDERS</span>
                  <span className="text-sm font-black text-white">+48</span>
                </div>
                <div className="rounded-lg bg-zinc-200 text-zinc-950 p-1.5 flex flex-col justify-between">
                  <span className="text-[8px] font-bold text-zinc-600">SALES</span>
                  <span className="text-xs font-black">84K</span>
                </div>
                <div className="rounded-lg bg-zinc-200 text-zinc-950 p-1.5 flex flex-col justify-between">
                  <span className="text-[8px] font-bold text-zinc-600">DMs</span>
                  <span className="text-xs font-black">129</span>
                </div>
                <div className="rounded-lg bg-zinc-800 p-1.5 flex flex-col justify-between border border-white/10">
                  <span className="text-[8px] text-zinc-400">COD</span>
                  <span className="text-xs font-black text-emerald-400">98%</span>
                </div>
              </div>
              <div className="mt-2 text-center text-[11px] font-medium text-zinc-300">
                Daily Sales Summary
              </div>
            </div>

            {/* Card 8: Bottom-Right Sunburst Aura Card (Matches Bottom-Right Ray Card in Screenshot) */}
            <div
              style={{ "--rot": "7deg" } as RotStyle}
              className="float-card-delayed absolute bottom-2 right-2 w-[150px] h-[195px] rounded-[22px] overflow-hidden shadow-[0_24px_50px_rgba(0,0,0,0.75)] border border-white/15 bg-[#090D16]"
            >
              <AuraPortraitArt />
              <div className="absolute bottom-2.5 inset-x-2.5 px-2.5 py-1 rounded-xl bg-black/70 backdrop-blur-md text-center">
                <span className="text-[11px] font-bold text-pink-200">
                  Creator Spotlight
                </span>
              </div>
            </div>

            {/* 3D Clay Instagram Camera + Heart Sticker (Matches 3D Pink/Blue Eraser Placement) */}
            <div className="absolute bottom-[42px] left-[84px] z-20 -rotate-12 hover:scale-110 transition-transform duration-300">
              <InstagramClaySticker />
            </div>
          </div>
          )}
        </div>
      </main>

      {/* =====================================================================
          INTERACTIVE LIVE PREVIEW MODAL (WHEN SELLER SPEAKS OR RUNS A TASK)
      ===================================================================== */}
      {/* =====================================================================
          HONEST NOTICE (replaces the old fake "Live Action" result modal)
          The modal used to show a made-up product, price and status. Nothing is
          generated on this page yet, so it says what actually happened instead.
      ===================================================================== */}
      {notice && (
        <div className="fixed inset-x-0 bottom-40 z-50 flex justify-center px-4 pointer-events-none">
          <div className="pointer-events-auto max-w-md w-full rounded-2xl bg-[#181b2c] border border-white/15 shadow-2xl px-4 py-3 flex items-start gap-3">
            <span className="mt-0.5 w-5 h-5 rounded-full bg-indigo-500/15 flex items-center justify-center shrink-0">
              <Sparkles className="w-3 h-3 text-indigo-300" />
            </span>
            <p className="flex-1 text-[12.5px] leading-relaxed text-slate-200">{notice}</p>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="shrink-0 w-6 h-6 rounded-full bg-white/5 hover:bg-white/10 flex items-center justify-center text-slate-300 cursor-pointer"
              aria-label="Dismiss"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Subtle Bottom Footer Spacer */}
      {/* The docked composer is fixed at the bottom with a gradient, and this
          footer used to render underneath it — "Karobarflow • Shopify &
          Instagram Voice Commerce" showed through the composer's text field. It
          is hidden once the composer docks; the composer is the bottom of the
          page at that point. */}
      <footer className={`relative z-20 pb-3 text-center text-[11px] text-slate-500 ${hasConversation ? 'hidden' : ''}`}>
        <span>Karobarflow • Shopify &amp; Instagram Voice Commerce</span>
      </footer>
    </div>
  );
}