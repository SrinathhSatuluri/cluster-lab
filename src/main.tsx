import { StrictMode, Suspense, lazy, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { pageWipe } from './pageWipe';
import './index.css';

// Each simulator loads on its own, so the landing page's 3D scenes never
// slow it down and it never slows them.
const LABS = [
  { route: '#/raft', load: () => import('./lab/RaftLab.tsx') },
  { route: '#/gossip', load: () => import('./lab/GossipLab.tsx') },
  { route: '#/kv', load: () => import('./lab/KvLab.tsx') },
].map((l) => ({ ...l, Lab: lazy(l.load) }));

const labFor = (hash: string) =>
  LABS.find((l) => hash === l.route || hash.startsWith(`${l.route}?`)) ?? null;
const painted = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));

/** Show a simulator at its #/ route and the landing page everywhere else. */
function Root() {
  const [lab, setLab] = useState(() => labFor(location.hash));
  const shown = useRef(lab);

  useEffect(() => {
    let busy = false;
    const onChange = async () => {
      if (busy) return;
      busy = true;
      // Loop, in case Back is pressed while a transition is still running.
      while (labFor(location.hash) !== shown.current) {
        const next = labFor(location.hash);
        await pageWipe(async () => {
          await next?.load().catch(() => {});
          shown.current = next;
          setLab(next);
          await painted();
          window.scrollTo(0, 0);
        }, next !== null);
      }
      busy = false;
    };
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);

  if (lab) {
    return (
      <Suspense fallback={null}>
        <lab.Lab key={lab.route} />
      </Suspense>
    );
  }
  return <App />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>
);
