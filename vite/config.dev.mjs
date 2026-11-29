import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import fs from 'node:fs'
import path from 'node:path'

/**
 * Lets the in-game Dev page save units, bases and uploaded images into the project.
 * Only runs with `npm run dev`, and only writes inside public/data/ and public/assets/custom/.
 */
function devSave() {
    const root = process.cwd();
    const allowed = [path.join(root, 'public', 'data'), path.join(root, 'public', 'assets', 'custom')];
    return {
        name: 'shardfall-dev-save',
        configureServer(server) {
            server.middlewares.use('/__dev/ping', (_req, res) => { res.end('ok'); });
            // Vite only serves public files it saw at startup (we don't watch these folders),
            // so serve the data files and uploads ourselves, straight from disk.
            const TYPES = { '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.json': 'application/json' };
            const serveDir = (url, dir) => server.middlewares.use(url, (req, res, next) => {
                const name = decodeURIComponent(new URL(req.url ?? '', 'http://x').pathname);
                const file = path.resolve(dir, '.' + name);
                const type = TYPES[path.extname(file).toLowerCase()];
                if (!file.startsWith(dir + path.sep) || !type || !fs.existsSync(file)) return next();
                res.setHeader('Content-Type', type);
                res.setHeader('Cache-Control', 'no-cache');
                res.end(fs.readFileSync(file));
            });
            serveDir('/data', allowed[0]);
            serveDir('/assets/custom', allowed[1]);
            server.middlewares.use('/__dev/save', (req, res) => {
                const fail = (code, msg) => { res.statusCode = code; res.end(msg); };
                if (req.method !== 'POST') return fail(405, 'POST only');
                const rel = new URL(req.url ?? '', 'http://x').searchParams.get('path') ?? '';
                const file = path.resolve(root, rel);
                if (!allowed.some(dir => file.startsWith(dir + path.sep))) return fail(403, 'Not allowed: ' + rel);
                if (!/\.(json|png|webp|jpg|jpeg|gif)$/i.test(file)) return fail(403, 'Unsupported file type');
                const chunks = [];
                req.on('data', c => chunks.push(c));
                req.on('end', () => {
                    try {
                        fs.mkdirSync(path.dirname(file), { recursive: true });
                        fs.writeFileSync(file, Buffer.concat(chunks));
                        res.end('saved');
                    } catch (e) { fail(500, String(e)); }
                });
            });
        },
    };
}

// https://vitejs.dev/config/
export default defineConfig({
    base: './',
    plugins: [
        react(),
        devSave(),
    ],
    server: {
        port: 8080,
        // the Dev page writes these; don't reload the page every time it saves
        watch: { ignored: ['**/public/data/**', '**/public/assets/custom/**'] },
    }
})
