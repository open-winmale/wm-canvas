import { spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isWin = process.platform === 'win32';
const pyBin = path.join(root, '.venv', isWin ? 'Scripts/python.exe' : 'bin/python');
const mode = process.argv[2] || 'all';

function run(label, cmd, args, cwd) {
  console.log(`\n=== ${label} ===`);
  const r = spawnSync(cmd, args, { cwd, stdio: 'inherit', shell: isWin });
  if (r.status !== 0) {
    console.error(`[verify] ${label} failed with code ${r.status}`);
    process.exit(r.status || 1);
  }
}

if (!fs.existsSync(pyBin)) {
  console.error('[verify] 缺少后端虚拟环境 .venv，请先完成初始化安装');
  process.exit(1);
}

run('Backend pytest', pyBin, ['-m', 'pytest', 'tests', '-q'], path.join(root, 'backend'));
run('Frontend Vitest', isWin ? 'pnpm.cmd' : 'pnpm', ['--dir', path.join(root, 'frontend'), 'test'], root);
run('Frontend build (tsc + vite)', isWin ? 'pnpm.cmd' : 'pnpm', ['--dir', path.join(root, 'frontend'), 'build'], root);

if (mode !== 'unit') {
  console.log('\n=== Manual browser smoke skipped in daily check (run pnpm test:e2e manually if needed) ===');
}
console.log('\n[verify] ALL PASSED');
