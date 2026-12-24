import { test, expect } from '@playwright/test';

// 唯一的手动冒烟用例：只验证真实跨源 iframe Bridge 能握手渲染、坏卡异常被隔离。
// 不模拟鼠标键盘、不发起外部行情网络请求，不纳入日常验收（日常用根目录 pnpm test）。
test('沙箱冒烟：跨源 Bridge 握手渲染与异常隔离', async ({ page, request }) => {
  test.setTimeout(20_000);

  try {
    const health = await request.get('http://127.0.0.1:8010/health', { timeout: 3000 });
    expect(health.ok()).toBeTruthy();
  } catch (err: any) {
    throw new Error(`沙箱 8010 不可达，请先完整启动后端（8000 + 8010 沙箱）再手动运行 pnpm test:e2e：${err?.message || err}`);
  }

  const created = await request.post('/api/pages', {
    data: { name: 'SMOKE-沙箱冒烟临时页', description: '自动创建并清理' },
  });
  expect(created.ok()).toBeTruthy();
  const p = await created.json();

  try {
    const good = await request.post(`/api/pages/${p.id}/cards`, {
      data: {
        name: 'SmokeGood',
        sourceHtml: '<div id="box" style="width:120px;height:44px;color:#eee;padding:6px;box-sizing:border-box">boot</div><script>WmWidget.onData(function(){ document.getElementById("box").textContent = "SMOKE-OK"; });</script>',
      },
    });
    expect(good.ok()).toBeTruthy();

    const bad = await request.post(`/api/pages/${p.id}/cards`, {
      data: {
        name: 'SmokeBad',
        sourceHtml: '<div>bad</div><script>throw new Error("smoke-boom");</script>',
      },
    });
    expect(bad.ok()).toBeTruthy();

    await page.goto(`/p/${p.id}`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('grid-card')).toHaveCount(2, { timeout: 8000 });

    const goodFrame = page.frameLocator('iframe[title*="SmokeGood"]');
    await expect(goodFrame.locator('#box')).toHaveText('SMOKE-OK', { timeout: 8000 });
    const boxRect = await goodFrame.locator('#box').boundingBox();
    expect(boxRect && boxRect.height).toBeGreaterThan(20);

    await expect(page.getByText('smoke-boom').first()).toBeVisible({ timeout: 8000 });
  } finally {
    await request.delete(`/api/pages/${p.id}`, { timeout: 5000 });
  }
});
