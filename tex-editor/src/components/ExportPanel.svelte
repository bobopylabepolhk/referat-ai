<script lang="ts">
  import cn from 'classnames';
  import type { DocumentSnapshot, FormattingProfile } from '@referat-ai/document-model';
  import type { IRenderState } from '../schemas.ts';
  import type { IDocumentSessionController } from '../editor/interfaces.ts';
  import styles from './Panels.module.scss';

  interface IProps {
    controller: IDocumentSessionController;
    snapshot: DocumentSnapshot;
    profile: FormattingProfile;
    hasErrors: boolean;
    renderState: IRenderState;
  }

  let { controller, snapshot, profile, hasErrors, renderState }: IProps = $props();
  let exportError = $state('');

  function triggerDownload(filename: string, bytes: Uint8Array | string, mime: string) {
    const blob =
      typeof bytes === 'string'
        ? new Blob([bytes], { type: mime })
        : new Blob([new Uint8Array(bytes)], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function handleExport(standaloneTexOnly: boolean) {
    exportError = '';
    try {
      const bundle = controller.exportBundle(standaloneTexOnly);
      if (bundle.kind === 'zip' && bundle.zipBytes) {
        triggerDownload(bundle.filename, bundle.zipBytes, 'application/zip');
      } else {
        triggerDownload(bundle.filename, bundle.tex, 'application/x-tex;charset=utf-8');
      }
    } catch (err) {
      exportError = err instanceof Error ? err.message : String(err);
    }
  }
</script>

<div>
  <h2 class={styles.sectionTitle}>Экспорт и макет печати</h2>

  {#if hasErrors}
    <div class={cn(styles.card, styles.cardError)} role="alert">
      <strong>Экспорт заблокирован</strong>
      <p style="margin: 4px 0 0;">
        Устраните ошибки на вкладке «Проверка». Черновик при этом сохраняется в любом состоянии.
      </p>
    </div>
  {/if}

  {#if exportError}
    <div class={cn(styles.card, styles.cardError)} role="alert">{exportError}</div>
  {/if}

  <div class={styles.card}>
    <strong>Экспорт LaTeX-исходников</strong>
    <p class={styles.helpText} style="margin-top: 4px;">
      {#if snapshot.attachments.length > 0}
        Документ содержит рисунки ({snapshot.attachments.length}). Основной формат — ZIP-архив с{' '}
        <code>main.tex</code>, папкой <code>assets/</code> и инструкцией сборки.
      {:else}
        Документ без изображений — формируется автономный <code>main.tex</code> со встроенной преамбулой.
      {/if}
    </p>

    <div class={styles.cardFooter}>
      {#if snapshot.attachments.length > 0}
        <button
          type="button"
          class={styles.btnPrimary}
          disabled={hasErrors}
          onclick={() => handleExport(false)}
        >
          Скачать проект (.zip)
        </button>
        <button
          type="button"
          class={styles.btnSecondary}
          disabled={hasErrors}
          onclick={() => handleExport(true)}
        >
          Только main.tex
        </button>
      {:else}
        <button
          type="button"
          class={styles.btnPrimary}
          disabled={hasErrors}
          onclick={() => handleExport(false)}
        >
          Скачать main.tex
        </button>
      {/if}
    </div>
  </div>

  <div class={styles.card}>
    <strong>Экспорт PDF</strong>
    <p class={styles.helpText} style="margin-top: 4px;">
      Собирает реальный PDF на сервере LaTeX и автоматически скачивает файл после готовности.
    </p>

    <div class={styles.cardFooter}>
      <button
        type="button"
        class={styles.btnSecondary}
        disabled={renderState.status === 'rendering'}
        onclick={() => void controller.renderPrintLayout()}
      >
        {renderState.status === 'rendering' ? 'Подготовка PDF...' : 'Собрать и скачать PDF'}
      </button>
      {#if renderState.status === 'ready' && renderState.pdfUrl}
        <a
          class={styles.miniBtn}
          href={renderState.pdfUrl}
          download={`${snapshot.documentId}-rev${renderState.renderRevision ?? snapshot.revision}.pdf`}
        >
          Скачать снова
        </a>
      {/if}
    </div>

    {#if renderState.summaryText}
      <p
        class={styles.helpText}
        style="margin-top: 8px; margin-bottom: 0;"
        role="status"
        aria-live="polite"
        data-testid="pdf-revision-status"
      >
        {renderState.summaryText}
      </p>
    {/if}
    {#if renderState.status === 'error' && renderState.errorMessage}
      <p style="margin: 8px 0 0; color: #b91c1c; font-size: 12px;" role="alert">
        {renderState.errorMessage}
      </p>
    {/if}
  </div>

  <div class={styles.card}>
    <strong>Закрепленная среда TeX</strong>
    <p class={styles.helpText} style="margin: 4px 0;">
      {profile.texEnvironment.distribution} ({profile.texEnvironment.engine})
    </p>
    <pre class={styles.codeBlock}>{profile.texEnvironment.buildCommand}</pre>
  </div>
</div>
