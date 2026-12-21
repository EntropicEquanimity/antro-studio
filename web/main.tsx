import { useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { useLoad } from "./hooks";
import logo from "./logo.svg"; // swap web/logo.svg to change the sidebar logo and the browser tab icon

import { BrandCtx, useBrand } from "./brand";
import { Taste } from "./taste";
import { Eval } from "./eval";
import { References, ReferencePage } from "./extras";
import { Ideas } from "./ideas";
import { HomeBoard, VideosPage } from "./board";
import { Library } from "./library";
import { NewVideo, ProjectPage, Projects, Settings } from "./pages";

// Browser tab icon comes from the same logo file.
{
  const link = document.querySelector<HTMLLinkElement>("link[rel=icon]") ?? document.head.appendChild(Object.assign(document.createElement("link"), { rel: "icon" }));
  link.type = "image/svg+xml";
  link.href = logo;
}


function useRoute(): [string[], (h: string) => void] {
  const parse = () => location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  const [r, setR] = useState(parse);
  useEffect(() => {
    const f = () => setR(parse());
    addEventListener("hashchange", f);
    return () => removeEventListener("hashchange", f);
  }, []);
  return [r, (h) => { location.hash = h; }];
}

const NAV: [string, string, string][] = [["", "Home", "⌂"], ["projects", "Videos", "▶"], ["ideas", "Ideas", "✦"], ["library", "Library", "▤"], ["references", "References", "◎"], ["taste", "Taste", "♥"], ["eval", "Eval", "⚖"], ["settings", "Settings", "⚙"]];

function useStored(key: string, initial: string): [string, (v: string) => void] {
  const [v, setV] = useState(() => localStorage.getItem(key) ?? initial);
  return [v, (x) => { localStorage.setItem(key, x); setV(x); }];
}

function useWide(px: number): boolean {
  const [w, setW] = useState(() => matchMedia(`(min-width:${px}px)`).matches);
  useEffect(() => {
    const mq = matchMedia(`(min-width:${px}px)`);
    const f = () => setW(mq.matches);
    mq.addEventListener("change", f);
    return () => mq.removeEventListener("change", f);
  }, [px]);
  return w;
}

function Sidebar({ route, collapsed, toggle }: { route: string[]; collapsed: boolean; toggle: () => void }) {
  const { data: meta } = useLoad<any>("/meta");
  const brand = useBrand();
  return (
    <aside className="side">
      <a className="logo" href="#/" title="antro studio"><img src={logo} alt="" />{!collapsed && <span>antro studio</span>}</a>
      <a className="btn primary newvideo" href="#/new" title="New video">{collapsed ? "+" : "+ New video"}</a>
      <nav>
        {NAV.map(([k, label, icon]) => (
          <a key={k} href={`#/${k}`} title={label} className={(route[0] ?? "") === k || (k === "projects" && route[0] === "project") ? "on" : ""}>
            <span className="ico">{icon}</span>{!collapsed && <span>{label}</span>}
          </a>
        ))}
      </nav>
      {!collapsed && meta?.brands?.length > 1 && (
        <div className="brandchips" title="Show one brand or both">
          {["", ...meta.brands].map((b: string) => (
            <button key={b} className={`chip ${brand.value === b ? "on" : ""} ${b ? "brand-" + b : ""}`} onClick={() => brand.set(b)}>{b || "Both"}</button>
          ))}
        </div>
      )}
      <span className="grow" />
      <button className="btn small" onClick={toggle} title="Collapse or expand the menu">{collapsed ? "»" : "« Collapse"}</button>
    </aside>
  );
}

function Rail() {
  const { data } = useLoad<any>("/status");
  const inbox = useLoad<any>("/inbox").data;
  const antroOk = data?.antro?.connected;
  return (
    <aside className="rail">
      <h3>Status</h3>
      <a href="#/settings" className={`pill ${antroOk ? "ok" : "off"}`} title="Link to antro, where videos get published">{antroOk ? "antro connected" : "antro not connected"}</a>
      {data?.update?.ready && <p><a className="pill warn" href="#/settings" title="Open Settings to install it">Update ready: {data.update.ready.version}</a></p>}
      {!data?.update?.ready && data?.update?.lastError && <p><a className="pill off" href="#/settings" title={data.update.lastError}>Update check failed</a></p>}
      {inbox && (
        <>
          <h3>Right now</h3>
          <p><a href="#/">{inbox.waiting.length} waiting for you</a></p>
          <p className="muted">{inbox.running} in progress</p>
          <p><a href="#/ideas">{inbox.ideas} new ideas</a></p>
        </>
      )}
    </aside>
  );
}

function App() {
  const [route] = useRoute();
  const [stored, setBrand] = useStored("studio.brand", "");
  const known: string[] | undefined = useLoad<any>("/meta").data?.brands;
  // A filter saved for a brand that no longer exists (A and B were renamed EMG and BLS) shows both.
  const brand = known && !known.includes(stored) ? "" : stored;
  const [side, setSide] = useStored("studio.side", "open");
  const [rail, setRail] = useStored("studio.rail", "auto");
  const wide = useWide(1500);
  const railOn = rail === "auto" ? wide : rail === "open";
  let page: ReactNode;
  switch (route[0] ?? "") {
    case "": page = <HomeBoard />; break;
    case "projects": page = <VideosPage />; break;
    case "project": page = <ProjectPage id={route[1]} tab={route[2]} key={route[1]} />; break;
    case "new": page = <NewVideo />; break;
    case "ideas": page = <Ideas />; break;
    case "library": page = <Library />; break;
    case "taste": page = <Taste />; break;
    case "eval": page = <Eval />; break;
    case "references": page = <References />; break;
    case "reference": page = <ReferencePage id={route[1]} key={route[1]} />; break;
    case "settings": page = <Settings />; break;
    default: page = <p className="empty">That page does not exist. <a href="#/">Go home</a></p>;
  }
  return (
    <BrandCtx.Provider value={{ value: brand, set: setBrand }}>
      <div className={`shell ${side === "open" ? "" : "slim"} ${railOn ? "withrail" : ""} ${brand ? "brand-" + brand : ""}`}>
        <Sidebar route={route} collapsed={side !== "open"} toggle={() => setSide(side === "open" ? "closed" : "open")} />
        <main>
          <div className="row"><span className="grow" /><button className="btn small" onClick={() => setRail(railOn ? "closed" : "open")}>{railOn ? "Hide info ›" : "‹ Info"}</button></div>
          {page}
        </main>
        {railOn && <Rail />}
      </div>
    </BrandCtx.Provider>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
