import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './styles/permaneo.css';
import './styles/mobile.css';
import { registerServiceWorker } from './utils/pwa';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

registerServiceWorker();
