import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { Sheet } from "./controls";
import { engine } from "./engine";
import { Icon } from "./icons";
import type { Mix } from "./types";
import { mixLength } from "./types";

export default function ExportSheet({ mix, mode, onClose, onShared }: {
  mix: Mix; mode: "share" | "download"; onClose: () => void; onShared: (id: string, at: number) => void;
}) {
  const [step, setStep] = useState<"render" | "upload" | "done" | "error">("render");
  const [pct, setPct] = useState(0);
  const [err, setErr] = useState("");
  const [url, setUrl] = useState("");
  const [copied, setCopied] = useState("");
  const blob = useRef<Blob | null>(null);
  // A copy of a Claude mix is "<name> (my edit)" here too, like on Home and in the editor's header.
  const tag = /\s*\(Claude v\d+\)\s*$/;
  const title = tag.test(mix.name) ? `${mix.name.replace(tag, "") || mix.name} (my edit)` : mix.name;
  const name = `${title || "Mix"}.mp3`;

  function save() {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob.current!);
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }
  async function run() {
    setStep("render"); setErr(""); setPct(0);
    try {
      blob.current = await engine.render(mix, f => setPct(Math.round(f * 100)));
      if (mode === "download") { save(); setStep("done"); return; }
      setStep("upload");
      const r = await api.share(mix.id, blob.current, mixLength(mix));
      onShared(r.shareId, r.sharedAt);
      setUrl(`${location.origin}${r.url}`);
      setStep("done");
    } catch (e: any) { setErr(e.message || "Could not make the MP3"); setStep("error"); }
  }
  useEffect(() => { run(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function copy(text: string, what: string) {
    try { await navigator.clipboard.writeText(text); setCopied(what); setTimeout(() => setCopied(""), 2500); } catch { /* select fallback */ }
  }

  return (
    <Sheet title={mode === "share" ? "Share mix" : "Download mix"} onClose={onClose} size="short">
      {(step === "render" || step === "upload") && (
        <div className="ex-progress">
          <p className="ed-working"><span className="ed-pulse" />{step === "render" ? `Making the MP3 ${pct}%` : "Uploading"}</p>
          <div className="ex-bar"><span style={{ width: `${step === "upload" ? 100 : pct}%` }} /></div>
        </div>
      )}
      {step === "error" && (
        <>
          <p className="ed-error" role="alert">{err}</p>
          <div className="ex-actions"><button className="ed-btn ed-btn-primary" onClick={run}><Icon name="refresh" size={18} />Try again</button></div>
        </>
      )}
      {step === "done" && mode === "download" && (
        <>
          <p className="ex-done"><span className="ex-check"><Icon name="check" size={18} /></span><span>Saved as <strong>{name}</strong> in your downloads.</span></p>
          <div className="ex-actions"><button className="ed-btn ed-btn-secondary" onClick={save}><Icon name="download" size={18} />Download again</button></div>
        </>
      )}
      {step === "done" && mode === "share" && (
        <>
          <p className="ed-meta">Anyone with the link can listen and download. Sharing again updates the same link.</p>
          <input className="ed-input ex-url" readOnly value={url} aria-label="Share link" onFocus={e => e.target.select()} />
          <div className="ex-actions">
            <a className="ed-btn ed-btn-secondary" href={`https://wa.me/?text=${encodeURIComponent(`${title}: ${url}`)}`} target="_blank" rel="noreferrer"><Icon name="chat" size={18} />WhatsApp</a>
            <button className="ed-btn ed-btn-primary" onClick={() => copy(url, "listen")}><Icon name={copied === "listen" ? "check" : "link"} size={18} />{copied === "listen" ? "Copied" : "Copy link"}</button>
          </div>
          <button className="ed-text-btn ex-edit" onClick={() => copy(location.href, "edit")}>
            <Icon name={copied === "edit" ? "check" : "copy"} size={16} />{copied === "edit" ? "Copied" : "Copy edit link (needs the site password)"}
          </button>
        </>
      )}
    </Sheet>
  );
}
