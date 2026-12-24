import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'frontend', 'node_modules', 'echarts', 'dist', 'echarts.min.js');
const destDir = path.join(root, 'backend', 'app', 'static', 'sandbox', 'vendor');
const dest = path.join(destDir, 'echarts.min.js');

if (fs.existsSync(src)) {
  fs.mkdirSync(destDir, { recursive: true });
  fs.copyFileSync(src, dest);
  console.log('[sync-vendor] echarts.min.js copied to sandbox vendor');
} else {
  console.warn('[sync-vendor] frontend/node_modules/echarts not found; run pnpm install first');
}
