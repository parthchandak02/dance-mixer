import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import "./styles.css";
import Home from "./Home";
import Editor from "./Editor";
import Library from "./Library";
import ClaudeMix from "./ClaudeMix";

export function go(path: string) {
  history.pushState(null, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
  window.scrollTo(0, 0);
}

// Routes: / (mixes), /m/<id> (editor), /library (songs), /mix/<id> (a mix Claude made). /mixes is an old link to home.
function App() {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const on = () => setPath(location.pathname);
    window.addEventListener("popstate", on);
    return () => window.removeEventListener("popstate", on);
  }, []);
  const m = /^\/m\/([A-Za-z0-9]+)/.exec(path);
  if (m) return <Editor key={m[1]} id={m[1]} />;
  const c = /^\/mix\/([A-Za-z0-9_-]+)/.exec(path);
  if (c) return <ClaudeMix key={c[1]} id={c[1]} />;
  if (path.startsWith("/library")) return <Library />;
  if (path === "/mixes") { history.replaceState(null, "", "/"); }
  return <Home />;
}
createRoot(document.getElementById("root")!).render(<App />);
