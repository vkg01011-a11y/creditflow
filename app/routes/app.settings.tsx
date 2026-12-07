import { Link } from "react-router";

const SETTINGS_LINKS = [
  {
    title: "Customer emails",
    description: "Choose how reward and expiry emails look and work.",
    href: "/app/notifications",
    label: "Email settings",
  },
  {
    title: "Plan & billing",
    description: "Manage your plan and view billing details.",
    href: "/app/billing",
    label: "Billing settings",
  },
  {
    title: "Store setup",
    description: "Review Shopify connection and permissions.",
    href: "/app/setup",
    label: "Setup guide",
  },
  {
    title: "Help & support",
    description: "Get help with your rewards and store credit.",
    href: "/app/support",
    label: "Contact support",
  },
] as const;

const ADVANCED_LINKS = [
  ["Reward activity", "/app/automation-history"],
  ["Reward preview", "/app/automation-simulator"],
  ["Refund reviews", "/app/reversals"],
  ["Operations & diagnostics", "/app/operations"],
  ["Privacy requests", "/app/privacy-requests"],
] as const;

export default function SettingsPage() {
  return (
    <s-page heading="Settings">
      <main className="pp-settings">
        <style>{`
          .pp-settings{display:grid;gap:18px;padding:8px 0 40px;color:#29332c;font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
          .pp-settings *{box-sizing:border-box}
          .pps-heading h1{margin:0;color:#25342b;font-size:27px;font-weight:680;letter-spacing:-.05em}
          .pps-heading p{margin:7px 0 0;color:#778179;font-size:12px;line-height:1.6}
          .pps-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
          .pps-card{display:flex;align-items:center;justify-content:space-between;gap:16px;min-width:0;padding:17px;border:1px solid #e4ebe5;border-radius:12px;background:#fff;color:inherit;text-decoration:none;transition:border-color .16s ease,transform .16s ease}
          .pps-card:hover{border-color:#aebfb2;transform:translateY(-1px)}
          .pps-card h2{margin:0;color:#2c3a30;font-size:13px;font-weight:680}
          .pps-card p{margin:5px 0 0;color:#7c887f;font-size:11px;line-height:1.5}
          .pps-card-arrow{flex:0 0 auto;color:#66836d;font-size:19px}
          .pps-advanced{padding:15px 17px;border:1px solid #e4ebe5;border-radius:12px;background:#fff}
          .pps-advanced summary{cursor:pointer;color:#526258;font-size:11px;font-weight:680;list-style:none}
          .pps-advanced summary::-webkit-details-marker{display:none}
          .pps-advanced summary:after{content:"+";float:right;color:#69836f;font-size:16px}
          .pps-advanced[open] summary:after{content:"−"}
          .pps-advanced-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 20px;margin-top:12px;border-top:1px solid #edf1ed}
          .pps-advanced-list a{padding:11px 0;border-bottom:1px solid #f0f3f0;color:#526359;font-size:11px;text-decoration:none}
          .pps-advanced-list a:hover{color:#315b45}
          @media(max-width:620px){.pps-grid,.pps-advanced-list{grid-template-columns:1fr}.pps-heading h1{font-size:24px}}
          @media(prefers-reduced-motion:reduce){.pps-card{transition:none}}
        `}</style>
        <header className="pps-heading">
          <h1>Settings</h1>
          <p>The essentials for running Pikmora Perks. Advanced tools stay tucked away until you need them.</p>
        </header>

        <section className="pps-grid" aria-label="App settings">
          {SETTINGS_LINKS.map((item) => (
            <Link className="pps-card" to={item.href} key={item.href}>
              <div>
                <h2>{item.title}</h2>
                <p>{item.description}</p>
              </div>
              <span className="pps-card-arrow" aria-hidden="true">›</span>
            </Link>
          ))}
        </section>

        <details className="pps-advanced">
          <summary>Advanced tools</summary>
          <nav className="pps-advanced-list" aria-label="Advanced tools">
            {ADVANCED_LINKS.map(([label, href]) => (
              <Link to={href} key={href}>{label}</Link>
            ))}
          </nav>
        </details>
      </main>
    </s-page>
  );
}
