/**
 * Route-level feedback: clicking through to /agent paints this immediately, so a
 * click never looks ignored while the server renders the surface.
 */
export default function AgentLoading() {
  return (
    <div className="agent-scope min-h-screen bg-[#070912]">
      <div className="h-[3px] w-full overflow-hidden bg-white/[0.06]">
        <div className="h-full w-[38%] bg-indigo-400 animate-pulse" />
      </div>
      <div className="mx-auto flex max-w-[520px] flex-col items-center gap-4 pt-24">
        <div className="h-9 w-56 rounded-xl bg-white/[0.06] animate-pulse" />
        <div className="h-3 w-72 rounded-full bg-white/[0.04] animate-pulse" />
        <div className="mt-4 h-12 w-full rounded-2xl bg-white/[0.05] animate-pulse" />
      </div>
    </div>
  );
}
