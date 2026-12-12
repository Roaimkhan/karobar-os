'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

/**
 * One shared busy signal for the whole surface.
 *
 * Every click that leads to work (publish, connect, disconnect, a run) claims the
 * top chrome immediately, with a progress bar and the action's own words. The
 * merchant should never press something and then sit there wondering whether the
 * press registered.
 */

type Tone = 'busy' | 'ok' | 'error';
type State = { label: string | null; tone: Tone };

const StatusContext = createContext<{
  state: State;
  start: (label: string) => void;
  finish: (label?: string, tone?: Exclude<Tone, 'busy'>) => void;
  clear: () => void;
}>({
  state: { label: null, tone: 'busy' },
  start: () => {},
  finish: () => {},
  clear: () => {},
});

export function StatusProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<State>({ label: null, tone: 'busy' });
  const doneTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clear = useCallback(() => {
    if (doneTimer.current) clearTimeout(doneTimer.current);
    setState({ label: null, tone: 'busy' });
  }, []);

  const start = useCallback((label: string) => {
    if (doneTimer.current) clearTimeout(doneTimer.current);
    setState({ label, tone: 'busy' });
  }, []);

  const finish = useCallback((label?: string, tone: Exclude<Tone, 'busy'> = 'ok') => {
    if (!label) {
      clear();
      return;
    }
    setState({ label, tone });
    if (doneTimer.current) clearTimeout(doneTimer.current);
    doneTimer.current = setTimeout(() => setState({ label: null, tone: 'busy' }), 2600);
  }, [clear]);

  const value = useMemo(() => ({ state, start, finish, clear }), [state, start, finish, clear]);

  return (
    <StatusContext.Provider value={value}>
      {children}
      <TopChrome state={state} />
    </StatusContext.Provider>
  );
}

export function useStatus() {
  return useContext(StatusContext);
}

/**
 * The bar itself: a hairline at the very top of the viewport plus a small pill,
 * so it is visible over the chrome without stealing the layout.
 */
function TopChrome({ state }: { state: State }) {
  // A slow action should not look frozen: after a moment the bar stops sweeping
  // and settles, but the pill keeps its label.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (state.tone !== 'busy') {
      setSlow(false);
      return;
    }
    const t = setTimeout(() => setSlow(true), 6000);
    return () => clearTimeout(t);
  }, [state.tone, state.label]);

  if (!state.label) return null;

  const colour =
    state.tone === 'error' ? 'bg-rose-400' : state.tone === 'ok' ? 'bg-emerald-400' : 'bg-indigo-400';

  return (
    <div className="fixed inset-x-0 top-0 z-[100] pointer-events-none" aria-live="polite">
      <div className="h-[3px] w-full bg-white/[0.06] overflow-hidden">
        <div
          className={`h-full ${colour} ${
            state.tone === 'busy' && !slow ? 'animate-[kf-sweep_1.4s_ease-in-out_infinite]' : ''
          }`}
          style={
            state.tone === 'busy' && !slow
              ? { width: '38%' }
              : { width: '100%', transition: 'width 260ms ease-out' }
          }
        />
      </div>
            {/* pt-12 clears the header row (brand pill, Dashboard, store buttons):
          the pill used to be drawn straight on top of the Dashboard button, so
          two controls occupied the same pixels. */}
      <div className="flex justify-center pt-12">
        <span className="pointer-events-auto inline-flex items-center gap-2 rounded-full border border-white/12 bg-[#12141f]/95 px-3 py-1 text-[11.5px] font-medium text-slate-200 shadow-[0_10px_30px_rgba(0,0,0,0.5)] backdrop-blur-md">
          {state.tone === 'busy' ? (
            <span className="w-2.5 h-2.5 rounded-full border-2 border-indigo-300 border-t-transparent animate-spin" />
          ) : (
            <span className={`w-1.5 h-1.5 rounded-full ${colour}`} />
          )}
          {state.label}
        </span>
      </div>
    </div>
  );
}
