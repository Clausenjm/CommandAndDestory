import React from 'react';
import ReactDOM from 'react-dom/client';
import { loadContent } from './game/content';

const root = ReactDOM.createRoot(document.getElementById('root')!);

// units and hand-made bases come from public/data/*.json; load them before anything else
loadContent()
    .then(async () => {
        const { default: App } = await import('./App.tsx');
        root.render(
            <React.StrictMode>
                <App />
            </React.StrictMode>,
        );
    })
    .catch(err => {
        console.error(err);
        root.render(<div style={{ color: '#ff8080', padding: 24, fontFamily: 'sans-serif' }}>
            Could not load game data (public/data/units.json): {String(err)}
        </div>);
    });
