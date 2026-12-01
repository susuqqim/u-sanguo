import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';

function App() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-950 text-amber-100">
      <div className="text-center space-y-2">
        <h1 className="text-3xl font-bold tracking-wider">U三国 · 数字桌游</h1>
        <p className="text-slate-400 text-sm">Phase 0 工程骨架初始化中...</p>
      </div>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
