import { colorForId } from "../colors";
import { Icon } from "../icons";

// Square cover art: the image when there is one, else a generated cover: a gradient in the song's colour with a
// waveform drawn from the song's id, so every song has its own recognisable look everywhere.
function seeded(id: string) { let h = 2166136261; for (const c of id) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return () => ((h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0) / 4294967296); }
function bars(id: string, n = 15) {
  const r = seeded(id); let prev = 0.5;
  return Array.from({ length: n }, (_, i) => { prev = Math.min(1, Math.max(0.12, prev + (r() - 0.5) * 0.7)); const env = Math.sin(Math.PI * (i + 0.5) / n) * 0.55 + 0.45; return prev * env; });
}
export function Cover({ src, title, id, size = 48, radius, className = "", color }:
  { src?: string | null; title: string; id: string; size?: number | string; radius?: number; className?: string; color?: string }) {
  const s = typeof size === "number" ? `${size}px` : size;
  const style = { width: s, height: s, borderRadius: radius ?? (typeof size === "number" ? Math.max(6, Math.round(size / 6)) : 12) } as React.CSSProperties;
  if (src) return <img className={`cover ${className}`} src={src} alt="" loading="lazy" style={style} />;
  const c = color || colorForId(id), r = seeded(id + "a"), angle = Math.round(r() * 360), b = bars(id);
  return (
    <span className={`cover cover-blank ${className}`} aria-hidden="true" title={title}
      style={{ ...style, background: `linear-gradient(${angle}deg, color-mix(in srgb, ${c} 92%, white 8%), color-mix(in srgb, ${c} 40%, #120d0a 60%))` }}>
      <svg className="cover-wave" viewBox="0 0 30 30" preserveAspectRatio="none">
        {b.map((v, i) => <rect key={i} x={1 + i * 1.9} y={15 - v * 10} width={1.1} height={v * 20} rx={0.55} />)}
      </svg>
    </span>
  );
}

// 2x2 mosaic of song covers for a mix (1 song fills, 2-3 tile, 4 = grid). Falls back to a music note.
export function Mosaic({ items, size = "100%", radius = 14 }: { items: { id: string; title: string; src?: string | null; color?: string }[]; size?: number | string; radius?: number }) {
  const s = typeof size === "number" ? `${size}px` : size;
  const four = items.slice(0, 4);
  if (!four.length) return <span className="mosaic mosaic-empty" style={{ width: s, height: s, borderRadius: radius }}><Icon name="music" size={28} /></span>;
  return (
    <span className={`mosaic mosaic-${four.length}`} style={{ width: s, height: s, borderRadius: radius }}>
      {four.map((it, i) => <Cover key={i} src={it.src} title={it.title} id={it.id} size="100%" radius={0} color={it.color} />)}
    </span>
  );
}
