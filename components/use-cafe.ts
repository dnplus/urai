import {useEffect, useState} from "react";

type Cafe = {origin: string; dispatch: boolean; card: boolean};

export function cafeOrigin(site: string, referrer: string) {
  if (!referrer) return null;
  const origin = new URL(referrer).origin;
  if (site === "https://urai.dnplus.dev" && origin === "https://pacafe.dnplus.dev") return origin;
  if (site === "https://agent-mbti-staging.dnplus.workers.dev" && origin === "https://agent-house-sites-api-staging.dnplus.workers.dev") return origin;
  if (site === "http://127.0.0.1:5188" && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) return origin;
  return null;
}

export function useCafe() {
  const [cafe, setCafe] = useState<Cafe | null>(null);
  const [sent, setSent] = useState("");
  const [linked, setLinked] = useState("");
  useEffect(() => {
    if (window.parent === window) return;
    const origin = cafeOrigin(location.origin, document.referrer);
    if (!origin) return;
    function receive(event: MessageEvent) {
      if (!origin || event.source !== window.parent || event.origin !== origin) return;
      const data = event.data;
      if (data?.type === "pa-cafe:connected") setCafe({origin, dispatch: data.dispatch === true, card: data.card === true});
      if (data?.type === "pa-cafe:sent" && typeof data.sessionId === "string") setSent(data.sessionId);
      if (data?.type === "pa-cafe:linked" && typeof data.id === "string") setLinked(data.id);
    }
    window.addEventListener("message", receive);
    window.parent.postMessage({type: "urai:ready"}, origin);
    return () => window.removeEventListener("message", receive);
  }, []);
  const post = (data: object) => { if (cafe) window.parent.postMessage(data, cafe.origin); };
  return {cafe, sent, linked, post};
}
