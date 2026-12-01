import { useEffect } from 'react';
import { useGameStore } from './stores/gameStore.js';
import LobbyPage from './pages/LobbyPage.js';
import TablePage from './pages/TablePage.js';
import SandboxPage from './pages/SandboxPage.js';

export function App() {
  const activePage = useGameStore((s) => s.activePage);
  const setActivePage = useGameStore((s) => s.setActivePage);

  // Sync URL path (/sandbox, /table, /) with store activePage
  useEffect(() => {
    const syncFromUrl = () => {
      const path = window.location.pathname.toLowerCase();
      if (path.startsWith('/sandbox')) {
        setActivePage('sandbox');
      } else if (path.startsWith('/table')) {
        setActivePage('table');
      }
    };
    syncFromUrl();
    window.addEventListener('popstate', syncFromUrl);
    return () => window.removeEventListener('popstate', syncFromUrl);
  }, [setActivePage]);

  useEffect(() => {
    const targetPath =
      activePage === 'sandbox' ? '/sandbox' : activePage === 'table' ? '/table' : '/';
    if (window.location.pathname !== targetPath) {
      window.history.pushState(null, '', targetPath);
    }
  }, [activePage]);

  if (activePage === 'sandbox') {
    return <SandboxPage />;
  }
  if (activePage === 'table') {
    return <TablePage />;
  }
  return <LobbyPage />;
}

export default App;
