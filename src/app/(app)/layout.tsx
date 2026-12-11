import "@/app/globals.css";
import Link from "next/link";
import { requireTenant } from "@/lib/tenancy";
import { signOutAction } from "@/app/actions";
import { AppError } from "@/lib/errors";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  let tenantName = "Workspace";
  let email: string | null = null;
  let hasOrg = true;

  try {
    const tenant = await requireTenant();
    email = tenant.email;
    tenantName = tenant.orgId.slice(0, 8);
  } catch (err) {
    if (err instanceof AppError && err.code === "no_org") hasOrg = false;
    else throw err;
  }

  return (
    <div className="app-theme">
      <header className="topbar">
        <div className="topbar-inner">
          <Link href="/dashboard" className="brand">
            Karobar<span className="dot">.</span>OS
          </Link>
          <span className="badge">{hasOrg ? "workspace" : "no workspace"}</span>
          {/*
            Mode switch. Dashboard and agent are two routes, not two hidden states,
            so the browser back button and deep links behave. The label always names
            the DESTINATION: "Agent" here takes you to the agent surface.
          */}
          <Link href="/agent" className="mode-switch">
            Agent
          </Link>
          <div className="spacer" />
          {email ? <span className="muted small">{email}</span> : null}
          <form action={signOutAction}>
            <button className="ghost" type="submit" style={{ padding: "7px 14px" }}>
              Sign out
            </button>
          </form>
        </div>
      </header>
      <div className="wrap page">{children}</div>
    </div>
  );
}
