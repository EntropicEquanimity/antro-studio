import { useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { useLoad } from "./hooks";
import { Taste } from "./taste";
import { References, ReferencePage } from "./extras";
import { Ideas } from "./ideas";
import { Home, Library, NewVideo, ProjectPage, Projects, Settings } from "./pages";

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

const NAV: [string, string][] = [["", "Home"], ["projects", "Videos"], ["ideas", "Ideas"], ["library", "Library"], ["references", "References"], ["taste", "Taste"], ["settings", "Settings"]];

function TopBar({ route }: { route: string[] }) {
  const { data } = useLoad<any>("/status");
  const update = data?.update;
  const antroOk = data?.antro?.connected;
  return (
    <header className="top">
      <a className="logo" href="#/">antro studio</a>
      <nav>
        {NAV.map(([k, label]) => (
          <a key={k} href={`#/${k}`} className={(route[0] ?? "") === k || (k === "projects" && route[0] === "project") ? "on" : ""}>{label}</a>
        ))}
      </nav>
      <span className="grow" />
      {update?.updateReady && <a className="pill warn" href="#/settings">Update ready</a>}
      <a href="#/settings" className={`pill ${antroOk ? "ok" : "off"}`} title="Link to antro, where videos get published">
        {antroOk ? "antro connected" : "antro not connected"}
      </a>
      <a className="btn primary" href="#/new">New video</a>
    </header>
  );
}

function App() {
  const [route] = useRoute();
  let page: ReactNode;
  switch (route[0] ?? "") {
    case "": page = <Home />; break;
    case "projects": page = <Projects />; break;
    case "project": page = <ProjectPage id={route[1]} tab={route[2]} key={route[1]} />; break;
    case "new": page = <NewVideo />; break;
    case "ideas": page = <Ideas section={route[1]} />; break;
    case "library": page = <Library />; break;
    case "taste": page = <Taste />; break;
    case "references": page = <References />; break;
    case "reference": page = <ReferencePage id={route[1]} key={route[1]} />; break;
    case "settings": page = <Settings />; break;
    default: page = <p className="empty">That page does not exist. <a href="#/">Go home</a></p>;
  }
  return (
    <>
      <TopBar route={route} />
      <main>{page}</main>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
