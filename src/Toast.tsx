import { useEffect, useState } from "react";

type T = { id: number; text: string; action?: { label: string; run: () => void }; error?: boolean };
let push: (t: Omit<T, "id">) => void = () => {};
export const toast = (text: string, action?: T["action"], error = false) => push({ text, action, error });

export function Toasts() {
  const [items, setItems] = useState<T[]>([]);
  useEffect(() => {
    push = t => {
      const id = Date.now() + Math.random();
      setItems(xs => [...xs.slice(-2), { ...t, id }]);
      setTimeout(() => setItems(xs => xs.filter(x => x.id !== id)), t.action ? 7000 : 4000);
    };
  }, []);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {items.map(t => (
        <div key={t.id} className={`toast${t.error ? " toast-error" : ""}`}>
          <span>{t.text}</span>
          {t.action && <button className="toast-action" onClick={() => { t.action!.run(); setItems(xs => xs.filter(x => x.id !== t.id)); }}>{t.action.label}</button>}
        </div>
      ))}
    </div>
  );
}
