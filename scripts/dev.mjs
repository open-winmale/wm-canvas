import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isWin = process.platform === 'win32';
const pyBin = path.join(root, '.venv', isWin ? 'Scripts/python.exe' : 'bin/python');

if (!fs.existsSync(pyBin)) {
  console.error('[dev] 未找到后端虚拟环境：', pyBin, '\n请先运行: python -m venv .venv && .venv/Scripts/python -m pip install -e ../wmshare fastapi "uvicorn[standard]" "pydantic>=2" pydantic-settings "sqlalchemy>=2" python-dotenv cryptography httpx pandas');
  process.exit(1);
}

const children = [];
function run(name, cmd, args, cwd) {
  const p = spawn(cmd, args, { cwd, stdio: 'inherit', shell: isWin });
  children.push(p);
  p.on('exit', (code) => {
    if (code && !shuttingDown) shutdown(code);
  });
}

let shuttingDown = false;
function killTrees() {
  for (const p of children) {
    if (!p.pid) continue;
    try {
      if (isWin) {
        spawnSync('taskkill', ['/pid', String(p.pid), '/T', '/F'], { stdio: 'ignore' });
      } else {
        p.kill('SIGTERM');
      }
    } catch {}
  }
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  killTrees();
  process.exit(code);
}

process.on('exit', killTrees);
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

const syncScript = path.join(root, 'scripts', 'sync-vendor.mjs');
spawnSync(process.execPath, [syncScript], { cwd: root, stdio: 'inherit' });

run('backend', pyBin, ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', '8000'], path.join(root, 'backend'));
run('frontend', isWin ? 'pnpm.cmd' : 'pnpm', ['--dir', path.join(root, 'frontend'), 'dev'], root);
