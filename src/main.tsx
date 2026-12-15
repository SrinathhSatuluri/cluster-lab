import { StrictMode, Suspense, lazy, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';

// Each simulator loads on its own, so the landing page's 3D scenes never
// slow it down and it never slows them.
const RaftLab = lazy(() => import('./lab/RaftLab.tsx'));
const GossipLab = lazy(() => import('./lab/GossipLab.tsx'));
const KvLab = lazy(() => import('./lab/KvLab.tsx'));

const LABS = [
  { route: '#/raft', Lab: RaftLab },
  { route: '#/gossip', Lab: GossipLab },
  { route: '#/kv', Lab: KvLab },
];

/** Show a simulator at its #/ route and the landing page everywhere else. */
function Root() {
  const [hash, setHash] = useState(() => location.hash);

  useEffect(() => {
    const onChange = () => {
      setHash(location.hash);
      if (location.hash.startsWith('#/')) window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);

  const lab = LABS.find((l) => hash === l.route || hash.startsWith(`${l.route}?`));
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
