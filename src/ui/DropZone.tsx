import { useId, useState, type Ref } from "react";
import { Icon } from "../icons";
import "../styles/songs-panel.css";

// The one way to add songs, used by the Songs page (side card + sheet) and the editor's Songs panel:
// a dashed upload box (files can also be dropped anywhere on the page) and a link field under it.
// `compact` puts both in one row (an Upload button beside the link field) for side panels and sheets.
// Link help shows only after a link fails (`linkError`). Add shows once the field has text.
export function DropZone({ onPick, onLink, linkError, placeholder = "Paste a song link", textLink = false, inputRef, autoFocus, compact }: {
  onPick: () => void;
  onLink: (url: string) => Promise<boolean> | boolean;   // true clears the field
  linkError?: string;
  placeholder?: string;
  textLink?: boolean;            // allow song names, not only links
  inputRef?: Ref<HTMLInputElement>;
  autoFocus?: boolean;
  compact?: boolean;             // one row: Upload button + link field
}) {
  const [url, setUrl] = useState("");
  const [sending, setSending] = useState(false);
  const errId = useId();
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!url.trim() || sending) return;
    setSending(true);
    try { if (await onLink(url.trim())) setUrl(""); } finally { setSending(false); }
  }
  return (
    <div className={`dz${compact ? " dz-compact" : ""}`}>
      {compact ? (
        <button type="button" className="dz-up" onClick={onPick} title="Upload song files (MP3, M4A or WAV)"><Icon name="upload" size={18} />Upload</button>
      ) : (
        <button type="button" className="dz-box" onClick={onPick}>
          <span className="dz-icon"><Icon name="upload" size={20} /></span>
          <span className="dz-text">
            <span className="dz-main">Upload songs</span>
            <span className="dz-sub">MP3, M4A or WAV<span className="dz-desk">, or drop files here</span></span>
          </span>
        </button>
      )}
      <form className={`dz-link${linkError ? " has-error" : ""}`} onSubmit={submit} autoComplete="off">
        <Icon name="link" size={18} />
        <input ref={inputRef} type={textLink ? "text" : "url"} inputMode="url" value={url} placeholder={placeholder} aria-label="Song link"
          autoFocus={autoFocus} enterKeyHint="go" autoCapitalize="off" autoCorrect="off" spellCheck={false}
          aria-invalid={!!linkError} aria-describedby={linkError ? errId : undefined}
          onChange={e => setUrl(e.target.value)} />
        {(url.trim() || sending) && <button className="dz-go" type="submit" disabled={sending}>Add</button>}
      </form>
      {linkError && (
        <p className="dz-error" id={errId} role="alert">
          {linkError}<span className="dz-help">Works with SoundCloud, Instagram, TikTok and X. For YouTube, upload the file.</span>
        </p>
      )}
    </div>
  );
}
