import { Icon } from "../icons";
import { go } from "../main";

// The two places: Mixes (home) and Songs (library). Desktop: top bar; phone: bottom tab bar.
export function AppNav({ current }: { current: "mixes" | "songs" }) {
  const link = (to: string) => (e: React.MouseEvent) => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); go(to); };
  return (
    <nav className="appnav" aria-label="Main">
      <a className="appnav-brand" href="/" onClick={link("/")}><span className="appnav-mark"><Icon name="wave" size={18} /></span>Mixer</a>
      <div className="appnav-tabs">
        <a className="appnav-tab" href="/" onClick={link("/")} aria-current={current === "mixes" ? "page" : undefined}><Icon name="layers" />Mixes</a>
        <a className="appnav-tab" href="/library" onClick={link("/library")} aria-current={current === "songs" ? "page" : undefined}><Icon name="music" />Songs</a>
      </div>
    </nav>
  );
}
