import { expect, test, type Page } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';
import { buildSyntheticPdfBytes } from '../../src/standalone/mockAdapters.ts';

function base64ToUint8(b64: string): Uint8Array {
  const NodeBuffer = (globalThis as unknown as {
    Buffer: { from(data: string, encoding: string): Uint8Array };
  }).Buffer;
  return NodeBuffer.from(b64, 'base64');
}

async function mockBackendRoutes(page: Page) {
  let serverRevision = 0;
  let issuedSecret = 'test-doc-secret-e2e';
  const renderPollCounts = new Map<string, number>();
  const savedSecretsSeen: Array<string | undefined> = [];

  await page.route('**/save', async (route) => {
    const req = route.request();
    const body = req.postDataJSON();
    savedSecretsSeen.push(req.headers()['x-document-secret']);
    const isFirst = serverRevision === 0;
    serverRevision += 1;

    await route.fulfill({
      status: isFirst ? 201 : 200,
      contentType: 'application/json',
      body: JSON.stringify({
        documentId: body.documentId,
        revision: serverRevision,
        parentRevision: isFirst ? null : serverRevision - 1,
        snapshotHash: `sha256:mock-${serverRevision}`,
        profileId: body.snapshot.profileId,
        profileVersion: body.snapshot.profileVersion,
        savedAt: new Date().toISOString(),
        state: 'saved',
        ...(isFirst ? { documentSecret: issuedSecret } : {}),
      }),
    });
  });

  await page.route('**/render', async (route) => {
    const body = route.request().postDataJSON();
    if (body.action === 'submit') {
      const jobId = `job-rev-${body.revision}`;
      renderPollCounts.set(jobId, 0);
      await route.fulfill({
        status: 202,
        contentType: 'application/json',
        body: JSON.stringify({
          jobId,
          documentId: body.documentId,
          revision: body.revision,
          status: 'queued',
          jobSecret: `job-sec-${jobId}`,
        }),
      });
      return;
    }

    if (body.action === 'status') {
      const count = (renderPollCounts.get(body.jobId) ?? 0) + 1;
      renderPollCounts.set(body.jobId, count);
      const rev = Number(String(body.jobId).replace('job-rev-', '')) || 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          jobId: body.jobId,
          documentId: 'demo-referat-spbstu',
          revision: rev,
          status: count >= 2 ? 'succeeded' : 'processing',
        }),
      });
      return;
    }

    if (body.action === 'result') {
      const rev = Number(String(body.jobId).replace('job-rev-', '')) || 1;
      const pdfBytes = buildSyntheticPdfBytes('Referat-AI E2E', rev);
      await route.fulfill({
        status: 200,
        contentType: 'application/pdf',
        headers: {
          'Content-Disposition': `attachment; filename="demo-referat-spbstu-rev${rev}.pdf"`,
        },
        body: new TextDecoder().decode(pdfBytes),
      });
      return;
    }

    await route.continue();
  });

  return { savedSecretsSeen, issuedSecret };
}

test.describe('Referat-AI TeX Editor Microfrontend E2E', () => {
  test('MVP flow: Cyrillic, equation, figure single description alt, drag-and-drop outline, pagination, IndexedDB reload, ZIP export & async PDF download', async ({
    page,
  }) => {
    const { savedSecretsSeen, issuedSecret } = await mockBackendRoutes(page);

    await page.setViewportSize({ width: 1366, height: 900 });
    await page.goto('/');
    await page.evaluate(async () => {
      await new Promise<void>((resolve) => {
        const req = indexedDB.deleteDatabase('referat-tex-editor');
        req.onsuccess = () => resolve();
        req.onerror = () => resolve();
        req.onblocked = () => resolve();
      });
    });
    await page.reload();

    const editor = page.locator('.ProseMirror');
    await expect(editor).toBeVisible();
    await expect(editor).toContainText('Введение');
    await expect(editor).toContainText('Архитектура системы');
    await expect(editor).toContainText('Заключение');
    await expect(page.locator('.referat-display-math .katex')).toBeVisible();

    // Figure uses single caption description as HTML alt attribute, and dialog has no separate alt input
    const figureImg = page.locator('.referat-figure img').first();
    await expect(figureImg).toBeVisible();
    await expect(figureImg).toHaveAttribute('alt', 'Структура модулей редактора Referat-AI');
    const originalSrc = await figureImg.getAttribute('src');

    // Replace existing image src file inside editor dialog
    await page.locator('.referat-figure button', { hasText: 'Настроить рисунок' }).first().click();
    await expect(page.locator('#dlg-fig-caption')).toBeVisible();
    await expect(page.locator('#dlg-fig-alt')).toHaveCount(0);
    await page.locator('#dlg-fig-file').setInputFiles({
      name: 'replaced.png',
      mimeType: 'image/png',
      buffer: base64ToUint8(
        'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR42mP8z8AARAwMDAwAAgAB/0kW0wAAAABJRU5ErkJggg==',
      ) as never,
    });
    await page.locator('#dlg-fig-caption').fill('Обновленная схема модулей');
    await page.getByRole('dialog').getByRole('button', { name: 'Сохранить' }).click();

    await expect(figureImg).toHaveAttribute('alt', 'Обновленная схема модулей');
    const replacedSrc = await figureImg.getAttribute('src');
    expect(replacedSrc).not.toBe(originalSrc);

    // Insert a brand-new image via Toolbar "Рисунок" button
    await page.getByRole('button', { name: 'Вставить рисунок' }).click();
    await page.locator('#dlg-fig-file').setInputFiles({
      name: 'inserted.png',
      mimeType: 'image/png',
      buffer: base64ToUint8(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
      ) as never,
    });
    await page.locator('#dlg-fig-caption').fill('Новый добавленный рисунок');
    await page.getByRole('dialog').getByRole('button', { name: 'Вставить рисунок' }).click();
    await expect(page.locator('.referat-figure')).toHaveCount(2);
    await expect(page.locator('.referat-figure img').nth(1)).toHaveAttribute(
      'alt',
      'Новый добавленный рисунок',
    );

    await expect(page.locator('.referat-crossref-chip')).toContainText('рис. 1');
    await expect(page.locator('.referat-citation-chip').first()).toContainText('[1]');

    // Verify removed TOC block & removed arrow clarification text
    const outlineTabPanel = page.locator('#tabpanel-outline');
    await expect(outlineTabPanel).not.toContainText('Оглавление (генерируется автоматически в LaTeX)');
    await expect(outlineTabPanel).not.toContainText('Стрелки перемещают раздел');

    // Rearrange sections using @thisux/sveltednd drag-and-drop
    const sourceLi = page.locator('li[data-heading-id="sec-arch"]');
    const targetLi = page.locator('li[data-heading-id="sec-concl"]');
    const srcBox = await sourceLi.boundingBox();
    const tgtBox = await targetLi.boundingBox();
    if (!srcBox || !tgtBox) {
      throw new Error('Expected bounding boxes for outline drag-and-drop elements');
    }

    await page.mouse.move(srcBox.x + 20, srcBox.y + srcBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(tgtBox.x + 20, tgtBox.y + tgtBox.height * 0.8, { steps: 10 });
    await page.mouse.up();

    const outlineItemsAfter = await page
      .locator('[aria-label="Структура разделов"] li > span:nth-of-type(2)')
      .allTextContents();
    expect(outlineItemsAfter.map((s) => s.replace(/\s+/g, ' ').trim())).toEqual([
      'Введение',
      'Заключение',
      '1 Архитектура системы',
      '1.1 Математическая модель',
    ]);

    // Verify real TipTap pagination: pressing Enter repeatedly overflows into page 2+
    await editor.locator('p').last().click();
    await page.keyboard.press('Control+End');
    for (let i = 0; i < 45; i++) {
      await page.keyboard.press('Enter');
    }
    await expect
      .poll(async () => await page.locator('.rm-page-break').count(), { timeout: 5000 })
      .toBeGreaterThan(1);

    // Edit title-page field and save via POST /save
    await page.locator('#tab-title').click();
    await page.locator('#title-field-title').fill('Проверенный отчет после перестановки');
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
    await expect(page.getByTestId('persistence-status')).toContainText('Сохранено на сервере');

    // Reload page and verify draft + X-Document-Secret persisted in IndexedDB
    await page.reload();
    await expect(page.locator('.ProseMirror')).toBeVisible();
    await expect(page.locator('header h1')).toContainText('Проверенный отчет после перестановки');

    // Save again after reload to confirm X-Document-Secret is sent from IndexedDB
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
    await expect(page.getByTestId('persistence-status')).toContainText('Сохранено на сервере');
    expect(savedSecretsSeen.at(-1)).toBe(issuedSecret);

    // Export project ZIP and inspect contents
    await page.locator('#tab-export').click();
    const zipDownloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Скачать проект (.zip)' }).click();
    const zipDownload = await zipDownloadPromise;
    expect(zipDownload.suggestedFilename()).toMatch(/\.zip$/);

    const stream = await zipDownload.createReadStream();
    const chunks: Uint8Array[] = [];
    let totalLen = 0;
    for await (const chunk of stream) {
      const u8 = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
      chunks.push(u8);
      totalLen += u8.byteLength;
    }
    const zipBytes = new Uint8Array(totalLen);
    let offset = 0;
    for (const c of chunks) {
      zipBytes.set(c, offset);
      offset += c.byteLength;
    }
    const unzipped = unzipSync(zipBytes);
    expect(Object.keys(unzipped)).toContain('main.tex');
    expect(Object.keys(unzipped)).toContain('BUILD.md');
    const mainTex = strFromU8(unzipped['main.tex']);
    expect(mainTex).toContain('Проверенный отчет после перестановки');
    expect(mainTex.indexOf('\\chapter*{Заключение}')).toBeLessThan(
      mainTex.indexOf('\\chapter{Архитектура системы}'),
    );

    // Async PDF render via POST /render: shows preparing indication (no progress bar, no preview modal) & auto-downloads PDF
    const pdfDownloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Собрать и скачать PDF' }).click();
    await expect(page.getByTestId('pdf-revision-status')).toContainText('готовится');
    await expect(page.locator('progress')).toHaveCount(0);

    const pdfDownload = await pdfDownloadPromise;
    expect(pdfDownload.suggestedFilename()).toMatch(/\.pdf$/);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByTestId('pdf-revision-status')).toContainText('готов');

    // Edit title after PDF render -> status reflects PDF revision vs current revision
    await page.locator('#tab-title').click();
    await page.locator('#title-field-title').fill('Новая правка после рендера');
    await page.locator('#tab-export').click();
    await expect(page.getByTestId('pdf-revision-status')).toContainText('текущая ревизия:');
  });

  test('Word paste warning, profile upgrade diff, validation, cited-source deletion, and adaptive <=1180px floating panel', async ({
    page,
  }) => {
    await mockBackendRoutes(page);
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.goto('/');
    await expect(page.locator('.ProseMirror')).toBeVisible();

    // Paste MS Word HTML with external styles & merged table cells
    await page.locator('.ProseMirror').click();
    await page.evaluate(() => {
      const pm = document.querySelector('.ProseMirror');
      if (!pm) throw new Error('Missing .ProseMirror root element');
      const dt = new DataTransfer();
      dt.setData(
        'text/html',
        '<p class="MsoNormal" style="font-family: Calibri;">Вставленный <b>жирный</b> текст</p><table><tr><td colspan="2">Ячейка</td></tr></table>',
      );
      dt.setData('text/plain', 'Вставленный жирный текст');
      pm.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    });

    await expect(page.getByTestId('paste-warning-banner')).toBeVisible();
    await expect(page.getByTestId('paste-warning-banner')).toContainText('объединенные ячейки');

    // Profile upgrade diff v1.0.0 -> v1.1.0
    await page.getByRole('button', { name: /Выбрать или обновить профиль/i }).click();
    await page.locator('#dlg-profile-select').selectOption('spbstu-gost-report@1.1.0');
    await expect(page.getByRole('dialog').locator('table')).toContainText('14 pt');
    await page.getByRole('button', { name: 'Применить выбранный профиль' }).click();

    await page.locator('#tab-title').click();
    await page.locator('#title-field-department').fill('');
    await page.locator('#tab-validation').click();
    await expect(page.getByRole('tabpanel')).toContainText('Кафедра');

    await page.locator('#tab-sources').click();
    await page.locator('button[aria-label^="Удалить источник"]').first().click();
    await expect(page.getByRole('dialog')).toContainText('цитируется в тексте');
    await page.getByRole('dialog').getByRole('button', { name: 'Отмена' }).click();

    // Adaptive breakpoint (<= 1180px): sidebar hides, bottom arrow button toggles floating sidebar
    await page.setViewportSize({ width: 1024, height: 800 });
    const sidebar = page.locator('#referat-sidebar-panels');
    await expect(sidebar).toBeHidden();

    const toggleBtn = page.getByRole('button', { name: 'Показать панель документа' });
    await expect(toggleBtn).toBeVisible();
    await toggleBtn.click();
    await expect(sidebar).toBeVisible();

    const hideBtn = page.getByRole('button', { name: 'Скрыть панель документа' });
    await hideBtn.click();
    await expect(sidebar).toBeHidden();
  });
});
