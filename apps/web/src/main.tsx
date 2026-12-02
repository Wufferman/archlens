import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';

function App() {
  const [health, setHealth] = useState<string>('checking…');
  useEffect(() => {
    fetch('api/health')
      .then((r) => r.json())
      .then((j) => setHealth(JSON.stringify(j)))
      .catch(() => setHealth('API unreachable'));
  }, []);
  return (
    <main className="p-8">
      <h1 className="text-2xl font-semibold">archlens</h1>
      <p>API: {health}</p>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
