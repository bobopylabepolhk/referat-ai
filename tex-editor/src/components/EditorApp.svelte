<script lang="ts">
  import { onDestroy, onMount, type Snippet } from 'svelte';
  import cn from 'classnames';
  import 'katex/dist/katex.min.css';
  import type { Diagnostic } from '@referat-ai/document-model';
  import type { IExampleTemplate, PersistenceStatus } from '../schemas.ts';
  import type { IEditorController } from '../editor/interfaces.ts';
  import styles from './EditorApp.module.scss';
  import Toolbar from './Toolbar.svelte';
  import OutlinePanel from './OutlinePanel.svelte';
  import TitlePagePanel from './TitlePagePanel.svelte';
  import SourcesPanel from './SourcesPanel.svelte';
  import ValidationPanel from './ValidationPanel.svelte';
  import ExportPanel from './ExportPanel.svelte';
  import Dialogs from './Dialogs.svelte';

  type TabId = 'outline' | 'title' | 'sources' | 'validation' | 'export';

  interface IProps {
    controller: IEditorController;
    exampleTemplate?: IExampleTemplate;
  }

  interface IPersistenceStatusMeta {
    className: string;
    formatLabel: (savedRevision: number) => string;
  }

  const TABS: ReadonlyArray<{ id: TabId; label: string }> = [
    { id: 'outline', label: 'Структура' },
    { id: 'title', label: 'Титул' },
    { id: 'sources', label: 'Источники' },
    { id: 'validation', label: 'Проверка' },
    { id: 'export', label: 'Экспорт' },
  ];

  const TAB_KEY_DELTA: Record<string, number> = {
    ArrowRight: 1,
    ArrowLeft: -1,
  };

  const PERSISTENCE_META: Record<PersistenceStatus, IPersistenceStatusMeta> = {
    unsaved: {
      className: styles.statusUnsaved,
      formatLabel: () => 'Несохраненные изменения',
    },
    saving: {
      className: styles.statusUnsaved,
      formatLabel: () => 'Сохранение...',
    },
    saved_local: {
      className: styles.statusSaved,
      formatLabel: (rev) => `Сохранено локально (рев. ${rev})`,
    },
    saved_server: {
      className: styles.statusSaved,
      formatLabel: (rev) => `Сохранено на сервере (рев. ${rev})`,
    },
    save_failed: {
      className: styles.statusError,
      formatLabel: () => 'Ошибка сохранения',
    },
    conflict: {
      className: styles.statusError,
      formatLabel: () => 'Конфликт ревизий',
    },
  };

  let { controller, exampleTemplate }: IProps = $props();

  let editorHostEl = $state<HTMLDivElement | undefined>();
  let tick = $state(0);
  let activeTab = $state<TabId>('outline');
  let mobilePanelsOpen = $state(false);
  let unsubscribe: (() => void) | null = null;

  onMount(() => {
    if (exampleTemplate && !controller.hasExampleTemplate()) {
      controller.setExampleTemplate(exampleTemplate);
    }
    unsubscribe = controller.subscribe(() => {
      tick++;
    });
    if (editorHostEl) {
      void controller.initializeWithEditor(editorHostEl);
    }
  });

  onDestroy(() => {
    unsubscribe?.();
    controller.destroy();
  });

  const vm = $derived.by(() => {
    void tick;
    const persistence = controller.getPersistenceState();
    const persistenceMeta = PERSISTENCE_META[persistence.status];

    return {
      editor: controller.getEditor(),
      snapshot: controller.getSnapshot(),
      profile: controller.getActiveProfile(),
      profileUpdate: controller.getNewerProfileUpdate(),
      diagnostics: controller.getDiagnostics(),
      outline: controller.getOutline(),
      numbers: controller.getNumbers(),
      persistence,
      persistenceLabel: persistenceMeta.formatLabel(persistence.savedRevision),
      statusClass: persistenceMeta.className,
      renderState: controller.getRenderState(),
      pasteWarnings: controller.getPasteWarnings(),
      dialog: controller.getDialog(),
      readOnly: controller.isReadOnly(),
      hasErrors: controller.hasErrors(),
    };
  });

  const tabItems = $derived(
    TABS.map((tab) => ({
      ...tab,
      displayLabel:
        tab.id === 'validation' && vm.diagnostics.length > 0
          ? `${tab.label} (${vm.diagnostics.length})`
          : tab.label,
    })),
  );

  function focusElementById(id: string): void {
    queueMicrotask(() => document.getElementById(id)?.focus());
  }

  function handleTabKeydown(e: KeyboardEvent, idx: number): void {
    const delta = TAB_KEY_DELTA[e.key];
    if (!delta) return;
    e.preventDefault();
    activeTab = TABS[(idx + delta + TABS.length) % TABS.length].id;
  }

  function handleNavigateTarget(diag: Diagnostic): void {
    switch (diag.target.kind) {
      case 'title_field':
        activeTab = 'title';
        focusElementById(`title-field-${diag.target.fieldKey}`);
        return;
      case 'abstract':
        activeTab = 'title';
        focusElementById(`abstract-field-${diag.target.field}`);
        return;
      case 'source':
        activeTab = 'sources';
        return;
      case 'node':
        if (diag.target.nodeId) {
          controller.navigateToNode(diag.target.nodeId);
        }
        return;
    }
  }
</script>

{#snippet outlinePanel()}
  <OutlinePanel {controller} outline={vm.outline} readOnly={vm.readOnly} />
{/snippet}

{#snippet titlePanel()}
  <TitlePagePanel
    {controller}
    snapshot={vm.snapshot}
    profile={vm.profile}
    diagnostics={vm.diagnostics}
    numbers={vm.numbers}
    readOnly={vm.readOnly}
  />
{/snippet}

{#snippet sourcesPanel()}
  <SourcesPanel
    {controller}
    sources={vm.snapshot.sources}
    profile={vm.profile}
    readOnly={vm.readOnly}
  />
{/snippet}

{#snippet validationPanel()}
  <ValidationPanel
    {controller}
    diagnostics={vm.diagnostics}
    onNavigateTarget={handleNavigateTarget}
  />
{/snippet}

{#snippet exportPanel()}
  <ExportPanel
    {controller}
    snapshot={vm.snapshot}
    profile={vm.profile}
    hasErrors={vm.hasErrors}
    renderState={vm.renderState}
  />
{/snippet}

{#snippet renderTabPanel(tab: TabId)}
  {@const panels: Record<TabId, Snippet> = {
    outline: outlinePanel,
    title: titlePanel,
    sources: sourcesPanel,
    validation: validationPanel,
    export: exportPanel,
  }}
  {@render panels[tab]()}
{/snippet}

<div class={styles.editorRoot} data-referat-editor-root="true">
  <header class={styles.topBar}>
    <div class={styles.titleGroup}>
      <h1 class={styles.docTitle}>
        {vm.snapshot.titlePage.title.trim() || 'Новый документ'}
      </h1>
      <button
        type="button"
        class={styles.profileBtn}
        aria-label="Выбрать или обновить профиль форматирования"
        disabled={vm.readOnly}
        onclick={() => controller.openDialog({ kind: 'profile' })}
      >
        <span>{vm.profile.name} v{vm.profile.version}</span>
        {#if vm.profileUpdate}
          <span class={styles.updateDot}>Доступна v{vm.profileUpdate.profile.version}</span>
        {/if}
      </button>
    </div>

    <div class={styles.statusActions}>
      <span
        class={cn(styles.statusBadge, vm.statusClass)}
        role="status"
        aria-live="polite"
        data-testid="persistence-status"
      >
        {vm.persistenceLabel}
      </span>

      {#if vm.persistence.hasConflict}
        <button
          type="button"
          class={styles.actionBtn}
          onclick={() => controller.openDialog({ kind: 'conflict' })}
        >
          Разрешить конфликт
        </button>
      {/if}

      <button
        type="button"
        class={styles.actionBtn}
        disabled={vm.readOnly || vm.persistence.status === 'saving'}
        onclick={() => void controller.saveNow()}
      >
        Сохранить
      </button>

      <button
        type="button"
        class={styles.actionBtn}
        disabled={vm.renderState.status === 'rendering'}
        onclick={() => void controller.renderPrintLayout()}
      >
        {vm.renderState.status === 'rendering' ? 'Подготовка PDF...' : 'Скачать PDF'}
      </button>

      <button
        type="button"
        class={cn(styles.actionBtn, styles.primaryBtn)}
        disabled={vm.hasErrors}
        onclick={() => {
          activeTab = 'export';
          mobilePanelsOpen = true;
        }}
      >
        Экспорт {vm.snapshot.attachments.length > 0 ? 'ZIP' : '.tex'}
      </button>
    </div>
  </header>

  <Toolbar {controller} editor={vm.editor} readOnly={vm.readOnly} {tick} />

  {#if vm.persistence.status === 'save_failed' && vm.persistence.errorMessage}
    <div class={cn(styles.alertBanner, styles.errorBanner)} role="alert" data-testid="save-error-banner">
      <div>
        <strong>Ошибка сохранения черновика:</strong> {vm.persistence.errorMessage}
      </div>
    </div>
  {/if}

  {#if vm.pasteWarnings.length > 0}
    <div class={styles.alertBanner} role="alert" data-testid="paste-warning-banner">
      <div>
        <strong>Предупреждение при вставке из буфера обмена:</strong>
        <ul>
          {#each vm.pasteWarnings as warn, i (i)}
            <li>{warn}</li>
          {/each}
        </ul>
      </div>
      <button
        type="button"
        class={styles.actionBtn}
        aria-label="Скрыть предупреждение о вставке"
        onclick={() => controller.dismissPasteWarnings()}
      >
        Понятно
      </button>
    </div>
  {/if}

  <div class={styles.workspace}>
    <aside
      id="referat-sidebar-panels"
      class={cn(styles.sidebar, mobilePanelsOpen && styles.sidebarFloatingOpen)}
      aria-label="Панели документа"
    >
      <div class={styles.tabList} role="tablist" aria-label="Разделы панели">
        {#each tabItems as tab, idx (tab.id)}
          <button
            type="button"
            role="tab"
            id={`tab-${tab.id}`}
            aria-selected={activeTab === tab.id}
            aria-controls={`tabpanel-${tab.id}`}
            class={cn(styles.tabBtn, activeTab === tab.id && styles.tabBtnActive)}
            onclick={() => (activeTab = tab.id)}
            onkeydown={(e) => handleTabKeydown(e, idx)}
          >
            {tab.displayLabel}
          </button>
        {/each}
      </div>

      <div
        class={styles.tabPanel}
        role="tabpanel"
        id={`tabpanel-${activeTab}`}
        aria-labelledby={`tab-${activeTab}`}
      >
        {@render renderTabPanel(activeTab)}
      </div>
    </aside>

    <main class={styles.canvasArea}>
      <div class={styles.paperSheet}>
        <div class={styles.paperHeaderHint}>
          <span>
            Профиль: {vm.profile.name} ({vm.profile.formatting.paperSize.toUpperCase()},
            {vm.profile.formatting.fontSizePt}pt, 1.5 инт.)
          </span>
          <span>Ревизия: {vm.snapshot.revision} · Слов: {vm.numbers.stats.wordCount}</span>
        </div>
        <div class={styles.paperSurface} bind:this={editorHostEl}></div>
      </div>
    </main>
  </div>

  <footer class={styles.footerBar}>
    <span>
      {vm.readOnly ? 'Режим только для чтения' : 'Режим редактирования'} · ID: {vm.snapshot.documentId}
    </span>
    <span>{vm.renderState.summaryText ?? ''}</span>
  </footer>

  <button
    type="button"
    class={styles.floatingPanelsToggle}
    aria-expanded={mobilePanelsOpen}
    aria-controls="referat-sidebar-panels"
    aria-label={mobilePanelsOpen ? 'Скрыть панель документа' : 'Показать панель документа'}
    onclick={() => (mobilePanelsOpen = !mobilePanelsOpen)}
  >
    <span aria-hidden="true">{mobilePanelsOpen ? '▼' : '▲'}</span>
    <span>{mobilePanelsOpen ? 'Скрыть панели' : 'Панели'}</span>
  </button>

  <Dialogs
    {controller}
    dialog={vm.dialog}
    snapshot={vm.snapshot}
    activeProfile={vm.profile}
    outline={vm.outline}
  />
</div>
