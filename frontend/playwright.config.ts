import { defineConfig } from '@playwright/test';

const isWin = process.platform === 'win32';
const pyCmd = isWin ? '"..\\.venv\\Scripts\\python.exe"' : '../.venv/bin/python';

export default defineConfig({
  testDir: './e2e',
  timeout: 25_000,
  expect: { timeout: 8_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:5188',
    headless: true,
    channel: 'msedge',
    viewport: { width: 1600, height: 1000 },
    trace: 'retain-on-failure',
  },
  webServer: [
    {
      command: 'pnpm dev',
      url: 'http://127.0.0.1:5188',
      reuseExistingServer: true,
      timeout: 60_000,
    },
    {
      command: `${pyCmd} -m uvicorn app.main:app --host 127.0.0.1 --port 8000`,
      cwd: '../backend',
      url: 'http://127.0.0.1:8000/api/health',
      reuseExistingServer: true,
      timeout: 60_000,
    },
  ],
});
