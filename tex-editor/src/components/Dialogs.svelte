<script lang="ts">
  import { untrack } from 'svelte';
  import cn from 'classnames';
  import katex from 'katex';
  import {
    diffProfiles,
    validateMathExpression,
    type AllowedImageMimeType,
    type DocumentSnapshot,
    type FormattingProfile,
    type OutlineItem,
  } from '@referat-ai/document-model';
  import type {
    IActiveDialogState,
    IEditorController,
  } from '../editor/interfaces.ts';
  import styles from './Panels.module.scss';

  interface IProps {
    controller: IEditorController;
    dialog: IActiveDialogState;
    snapshot: DocumentSnapshot;
    activeProfile: FormattingProfile;
    outline: OutlineItem[];
  }

  let { controller, dialog, snapshot, activeProfile, outline }: IProps = $props();

  // Form states initialized whenever dialog opens
  let linkHref = $state('');
  let mathLatex = $state('');
  let footnoteText = $state('');
  let tableRows = $state(3);
  let tableCols = $state(3);
  let tableCaption = $state('');
  let figCaption = $state('');
  let figWidth = $state(80);
  let figFileError = $state('');
  let figCurrentAttachmentId = $state('');
  let figPreviewUrl = $state<string | undefined>(undefined);
  let figSelectedFile = $state<{ bytes: Uint8Array; mimeType: AllowedImageMimeType; name: string } | null>(null);
  let crossRefKind = $state<'figure' | 'table' | 'heading' | 'equation'>('figure');
  let crossRefTargetId = $state('');
  let selectedProfileKey = $state('');

  $effect(() => {
    if (dialog.kind === 'link') {
      linkHref = String(dialog.initialAttrs?.href ?? 'https://');
    } else if (dialog.kind === 'inlineMath' || dialog.kind === 'displayMath') {
      mathLatex = String(dialog.initialAttrs?.latex ?? '');
    } else if (dialog.kind === 'footnote') {
      footnoteText = String(dialog.initialAttrs?.text ?? '');
    } else if (dialog.kind === 'table') {
      tableRows = Number(dialog.initialAttrs?.rows ?? 3);
      tableCols = Number(dialog.initialAttrs?.cols ?? 3);
      tableCaption = String(dialog.initialAttrs?.caption ?? '');
    } else if (dialog.kind === 'figure') {
      figCaption = String(dialog.initialAttrs?.caption ?? '');
      figWidth = Number(dialog.initialAttrs?.widthPercent ?? 80);
      figCurrentAttachmentId = String(dialog.initialAttrs?.attachmentId ?? '');
      figFileError = '';
      figSelectedFile = null;
      const prevUrl = untrack(() => figPreviewUrl);
      if (prevUrl) {
        URL.revokeObjectURL(prevUrl);
        figPreviewUrl = undefined;
      }
    } else if (dialog.kind === 'crossRef') {
      crossRefKind = 'figure';
      const firstTarget = availableTargetsFor('figure')[0]?.id ?? '';
      crossRefTargetId = firstTarget;
    } else if (dialog.kind === 'profile') {
      selectedProfileKey = `${activeProfile.id}@${activeProfile.version}`;
    }
  });

  let mathCheck = $derived(validateMathExpression(mathLatex));

  function renderMathPreview(node: HTMLElement, latexValue: string) {
    const update = (val: string) => {
      const check = validateMathExpression(val);
      if (!check.valid) {
        node.textContent = check.error ?? 'Ошибка синтаксиса';
        return;
      }
      try {
        katex.render(val, node, {
          displayMode: dialog.kind === 'displayMath',
          throwOnError: true,
        });
      } catch (e) {
        node.textContent = e instanceof Error ? e.message : String(e);
      }
    };
    update(latexValue);
    return { update };
  }

  function collectNodesByType(nodeType: string): Array<{ id: string; label: string }> {
    const items: Array<{ id: string; label: string }> = [];
    const walk = (n: { type: string; attrs?: Record<string, unknown>; content?: unknown[] }) => {
      if (n.type === nodeType && typeof n.attrs?.id === 'string') {
        const label =
          nodeType === 'displayMath'
            ? String(n.attrs.latex ?? n.attrs.id).slice(0, 40)
            : String(n.attrs.caption ?? n.attrs.id);
        items.push({ id: n.attrs.id, label: label || n.attrs.id });
      }
      if (Array.isArray(n.content)) {
        for (const c of n.content) {
          walk(c as typeof n);
        }
      }
    };
    walk(snapshot.content);
    return items;
  }

  function availableTargetsFor(kind: 'figure' | 'table' | 'heading' | 'equation') {
    if (kind === 'heading') {
      return outline.map((o) => ({
        id: o.id,
        label: `${o.displayNumber ? o.displayNumber + ' ' : ''}${o.title}`,
      }));
    }
    if (kind === 'figure') return collectNodesByType('figure');
    if (kind === 'table') return collectNodesByType('table');
    return collectNodesByType('displayMath');
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && dialog.kind !== 'none') {
      e.preventDefault();
      controller.closeDialog(true);
    }
  }

  async function handleFileChange(e: Event) {
    figFileError = '';
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    if (file.type !== 'image/png' && file.type !== 'image/jpeg') {
      figFileError = 'Поддерживаются только изображения PNG и JPEG.';
      figSelectedFile = null;
      return;
    }
    const buf = new Uint8Array(await file.arrayBuffer());
    figSelectedFile = {
      bytes: buf,
      mimeType: file.type,
      name: file.name,
    };
    if (figPreviewUrl) {
      URL.revokeObjectURL(figPreviewUrl);
    }
    figPreviewUrl = URL.createObjectURL(new Blob([buf], { type: file.type }));
  }

  async function submitFigure(e: Event) {
    e.preventDefault();
    const description = figCaption.trim();
    if (dialog.nodeId) {
      if (figSelectedFile) {
        await controller.replaceFigureImageAttachment(dialog.nodeId, {
          bytes: figSelectedFile.bytes,
          mimeType: figSelectedFile.mimeType,
          originalFilename: figSelectedFile.name,
          caption: description,
          widthPercent: figWidth,
        });
      } else {
        controller.updateNodeAttrs(dialog.nodeId, {
          caption: description,
          altText: description,
          widthPercent: figWidth,
        });
      }
      if (figPreviewUrl) {
        URL.revokeObjectURL(figPreviewUrl);
        figPreviewUrl = undefined;
      }
      controller.closeDialog(true);
      return;
    }
    if (!figSelectedFile) {
      figFileError = 'Выберите файл PNG или JPEG.';
      return;
    }
    await controller.addImageAttachmentAndInsertFigure({
      bytes: figSelectedFile.bytes,
      mimeType: figSelectedFile.mimeType,
      originalFilename: figSelectedFile.name,
      caption: description,
      widthPercent: figWidth,
    });
    if (figPreviewUrl) {
      URL.revokeObjectURL(figPreviewUrl);
      figPreviewUrl = undefined;
    }
    controller.closeDialog(true);
  }

  let selectedCandidateProfile = $derived.by(() => {
    const [id, version] = selectedProfileKey.split('@');
    return controller
      .getProfileCatalog()
      .find((p) => p.id === id && p.version === version);
  });

  let profileDiff = $derived.by(() => {
    if (!selectedCandidateProfile) return [];
    return diffProfiles(activeProfile, selectedCandidateProfile);
  });
</script>

<svelte:window onkeydown={handleKeydown} />

{#if dialog.kind !== 'none'}
  <div
    class={styles.modalBackdrop}
    role="presentation"
    onclick={(e) => {
      if (e.target === e.currentTarget) controller.closeDialog(true);
    }}
  >
    <div
      class={cn(styles.modalDialog, dialog.kind === 'profile' && styles.modalWide)}
      role="dialog"
      aria-modal="true"
      aria-labelledby="referat-dialog-title"
    >
      {#if dialog.kind === 'link'}
        <div class={styles.modalHeader}>
          <h2 id="referat-dialog-title">Вставить гиперссылку</h2>
          <button type="button" class={styles.miniBtn} aria-label="Закрыть" onclick={() => controller.closeDialog(true)}>✕</button>
        </div>
        <form
          onsubmit={(e) => {
            e.preventDefault();
            const ed = controller.getEditor();
            if (linkHref.trim()) {
              ed?.chain().focus().extendMarkRange('link').setLink({ href: linkHref.trim() }).run();
            } else {
              ed?.chain().focus().unsetLink().run();
            }
            controller.closeDialog(true);
          }}
        >
          <div class={styles.fieldGroup}>
            <label class={styles.fieldLabel} for="dlg-link-url">URL ссылки</label>
            <input id="dlg-link-url" type="url" class={styles.textInput} bind:value={linkHref} />
          </div>
          <div class={styles.modalActions}>
            <button type="button" class={styles.btnSecondary} onclick={() => controller.closeDialog(true)}>Отмена</button>
            <button type="submit" class={styles.btnPrimary}>Применить</button>
          </div>
        </form>

      {:else if dialog.kind === 'inlineMath' || dialog.kind === 'displayMath'}
        <div class={styles.modalHeader}>
          <h2 id="referat-dialog-title">
            {dialog.kind === 'inlineMath' ? 'Строчная формула' : 'Выключная формула'}
          </h2>
          <button type="button" class={styles.miniBtn} aria-label="Закрыть" onclick={() => controller.closeDialog(true)}>✕</button>
        </div>
        <form
          onsubmit={(e) => {
            e.preventDefault();
            if (dialog.nodeId) {
              controller.updateNodeAttrs(dialog.nodeId, { latex: mathLatex });
            } else if (dialog.kind === 'inlineMath') {
              controller.insertInlineMath(mathLatex);
            } else {
              controller.insertDisplayMath(mathLatex);
            }
            controller.closeDialog(true);
          }}
        >
          <div class={styles.fieldGroup}>
            <label class={styles.fieldLabel} for="dlg-math-input">
              Выражение (поддерживаемая математическая грамматика LaTeX)
            </label>
            <textarea
              id="dlg-math-input"
              rows="3"
              class={styles.textareaInput}
              aria-invalid={!mathCheck.valid}
              bind:value={mathLatex}
            ></textarea>
            {#if !mathCheck.valid}
              <span class={cn(styles.badge, styles.badgeError)} role="alert">
                ✕ Ошибка грамматики: {mathCheck.error}
              </span>
            {/if}
          </div>
          <div class={styles.katexPreviewBox} use:renderMathPreview={mathLatex}></div>
          <div class={styles.modalActions}>
            <button type="button" class={styles.btnSecondary} onclick={() => controller.closeDialog(true)}>Отмена</button>
            <button type="submit" class={styles.btnPrimary}>Сохранить формулу</button>
          </div>
        </form>

      {:else if dialog.kind === 'footnote'}
        <div class={styles.modalHeader}>
          <h2 id="referat-dialog-title">Сноска</h2>
          <button type="button" class={styles.miniBtn} aria-label="Закрыть" onclick={() => controller.closeDialog(true)}>✕</button>
        </div>
        <form
          onsubmit={(e) => {
            e.preventDefault();
            if (dialog.nodeId) {
              controller.updateNodeAttrs(dialog.nodeId, { text: footnoteText.trim() });
            } else {
              controller.insertFootnote(footnoteText.trim());
            }
            controller.closeDialog(true);
          }}
        >
          <div class={styles.fieldGroup}>
            <label class={styles.fieldLabel} for="dlg-footnote-text">Текст сноски</label>
            <textarea id="dlg-footnote-text" rows="3" class={styles.textareaInput} bind:value={footnoteText}></textarea>
          </div>
          <div class={styles.modalActions}>
            <button type="button" class={styles.btnSecondary} onclick={() => controller.closeDialog(true)}>Отмена</button>
            <button type="submit" class={styles.btnPrimary}>Сохранить</button>
          </div>
        </form>

      {:else if dialog.kind === 'table'}
        <div class={styles.modalHeader}>
          <h2 id="referat-dialog-title">
            {dialog.nodeId ? 'Настройка подписи таблицы' : 'Вставить простую прямоугольную таблицу'}
          </h2>
          <button type="button" class={styles.miniBtn} aria-label="Закрыть" onclick={() => controller.closeDialog(true)}>✕</button>
        </div>
        <form
          onsubmit={(e) => {
            e.preventDefault();
            if (dialog.nodeId) {
              controller.updateNodeAttrs(dialog.nodeId, { caption: tableCaption.trim() });
            } else {
              controller.insertSimpleTable(tableRows, tableCols, tableCaption.trim());
            }
            controller.closeDialog(true);
          }}
        >
          {#if !dialog.nodeId}
            <div class={styles.fieldGroup}>
              <label class={styles.fieldLabel} for="dlg-table-rows">Строк (включая заголовок)</label>
              <input id="dlg-table-rows" type="number" min="2" max="20" class={styles.textInput} bind:value={tableRows} />
            </div>
            <div class={styles.fieldGroup}>
              <label class={styles.fieldLabel} for="dlg-table-cols">Столбцов</label>
              <input id="dlg-table-cols" type="number" min="1" max="10" class={styles.textInput} bind:value={tableCols} />
            </div>
          {/if}
          <div class={styles.fieldGroup}>
            <label class={styles.fieldLabel} for="dlg-table-caption">Подпись таблицы</label>
            <input id="dlg-table-caption" type="text" class={styles.textInput} bind:value={tableCaption} />
          </div>
          <div class={styles.modalActions}>
            <button type="button" class={styles.btnSecondary} onclick={() => controller.closeDialog(true)}>Отмена</button>
            <button type="submit" class={styles.btnPrimary}>{dialog.nodeId ? 'Сохранить' : 'Вставить таблицу'}</button>
          </div>
        </form>

      {:else if dialog.kind === 'figure'}
        {@const existingAtt = snapshot.attachments.find((a) => a.id === figCurrentAttachmentId)}
        {@const previewSrc = figPreviewUrl ?? (figCurrentAttachmentId ? controller.getAttachmentUrl(figCurrentAttachmentId) : undefined)}
        <div class={styles.modalHeader}>
          <h2 id="referat-dialog-title">{dialog.nodeId ? 'Настройка рисунка' : 'Вставить рисунок (PNG / JPEG)'}</h2>
          <button type="button" class={styles.miniBtn} aria-label="Закрыть" onclick={() => controller.closeDialog(true)}>✕</button>
        </div>
        <form onsubmit={submitFigure}>
          <div class={styles.fieldGroup}>
            <label class={styles.fieldLabel} for="dlg-fig-file">
              {dialog.nodeId ? 'Заменить файл изображения (PNG или JPEG)' : 'Файл изображения (PNG или JPEG)'}
            </label>
            {#if dialog.nodeId && existingAtt && !figSelectedFile}
              <span class={styles.helpText} style="margin-bottom: 4px;">
                Текущий файл: <strong>{existingAtt.originalFilename}</strong>
              </span>
            {/if}
            <input
              id="dlg-fig-file"
              type="file"
              accept="image/png,image/jpeg"
              onchange={handleFileChange}
            />
            {#if figFileError}
              <span class={cn(styles.badge, styles.badgeError)} role="alert">{figFileError}</span>
            {/if}
            {#if previewSrc}
              <div class={styles.katexPreviewBox} style="margin-top: 8px;">
                <img
                  src={previewSrc}
                  alt={figCaption.trim() || 'Предпросмотр рисунка'}
                  style="max-width: 100%; max-height: 160px; object-fit: contain;"
                />
              </div>
            {/if}
          </div>
          <div class={styles.fieldGroup}>
            <label class={styles.fieldLabel} for="dlg-fig-caption">Описание / подпись рисунка</label>
            <input id="dlg-fig-caption" type="text" class={styles.textInput} bind:value={figCaption} />
          </div>
          <div class={styles.fieldGroup}>
            <label class={styles.fieldLabel} for="dlg-fig-width">Ширина (% от текста): {figWidth}%</label>
            <input id="dlg-fig-width" type="range" min="30" max="100" step="5" bind:value={figWidth} />
          </div>
          <div class={styles.modalActions}>
            <button type="button" class={styles.btnSecondary} onclick={() => controller.closeDialog(true)}>Отмена</button>
            <button type="submit" class={styles.btnPrimary}>{dialog.nodeId ? 'Сохранить' : 'Вставить рисунок'}</button>
          </div>
        </form>

      {:else if dialog.kind === 'crossRef'}
        {@const targets = availableTargetsFor(crossRefKind)}
        <div class={styles.modalHeader}>
          <h2 id="referat-dialog-title">Вставить перекрестную ссылку</h2>
          <button type="button" class={styles.miniBtn} aria-label="Закрыть" onclick={() => controller.closeDialog(true)}>✕</button>
        </div>
        <form
          onsubmit={(e) => {
            e.preventDefault();
            if (crossRefTargetId) {
              controller.insertCrossRef(crossRefTargetId, crossRefKind);
            }
            controller.closeDialog(true);
          }}
        >
          <div class={styles.fieldGroup}>
            <label class={styles.fieldLabel} for="dlg-ref-kind">Тип объекта</label>
            <select
              id="dlg-ref-kind"
              class={styles.selectInput}
              bind:value={crossRefKind}
              onchange={() => {
                crossRefTargetId = availableTargetsFor(crossRefKind)[0]?.id ?? '';
              }}
            >
              <option value="figure">Рисунок</option>
              <option value="table">Таблица</option>
              <option value="heading">Раздел</option>
              <option value="equation">Формула</option>
            </select>
          </div>
          <div class={styles.fieldGroup}>
            <label class={styles.fieldLabel} for="dlg-ref-target">Целевой объект (по стабильному ID)</label>
            <select id="dlg-ref-target" class={styles.selectInput} bind:value={crossRefTargetId}>
              {#if targets.length === 0}
                <option value="">Нет доступных объектов</option>
              {:else}
                {#each targets as t (t.id)}
                  <option value={t.id}>{t.label}</option>
                {/each}
              {/if}
            </select>
          </div>
          <div class={styles.modalActions}>
            <button type="button" class={styles.btnSecondary} onclick={() => controller.closeDialog(true)}>Отмена</button>
            <button type="submit" class={styles.btnPrimary} disabled={!crossRefTargetId}>Вставить ссылку</button>
          </div>
        </form>

      {:else if dialog.kind === 'profile'}
        <div class={styles.modalHeader}>
          <h2 id="referat-dialog-title">Профиль форматирования и обновления</h2>
          <button type="button" class={styles.miniBtn} aria-label="Закрыть" onclick={() => controller.closeDialog(true)}>✕</button>
        </div>
        <p class={styles.helpText}>
          Текущий профиль документа: <strong>{activeProfile.name} (v{activeProfile.version})</strong>.
          Обновление профиля никогда не применяется молча — проверьте изменившиеся требования ниже.
        </p>
        <div class={styles.fieldGroup}>
          <label class={styles.fieldLabel} for="dlg-profile-select">Выбрать профиль / версию</label>
          <select id="dlg-profile-select" class={styles.selectInput} bind:value={selectedProfileKey}>
            {#each controller.getProfileCatalog() as p (`${p.id}@${p.version}`)}
              <option value={`${p.id}@${p.version}`}>{p.name} — v{p.version}</option>
            {/each}
          </select>
        </div>

        {#if selectedCandidateProfile && `${selectedCandidateProfile.id}@${selectedCandidateProfile.version}` !== `${activeProfile.id}@${activeProfile.version}`}
          {#if profileDiff.length > 0}
            <table class={styles.diffTable}>
              <thead>
                <tr>
                  <th>Требование / Параметр</th>
                  <th>Было (v{activeProfile.version})</th>
                  <th>Станет (v{selectedCandidateProfile.version})</th>
                </tr>
              </thead>
              <tbody>
                {#each profileDiff as diff (diff.key)}
                  <tr>
                    <td>{diff.label}</td>
                    <td>{diff.before}</td>
                    <td><strong>{diff.after}</strong></td>
                  </tr>
                {/each}
              </tbody>
            </table>
          {:else}
            <p class={styles.helpText}>Правила и параметры совпадают.</p>
          {/if}
        {/if}

        <div class={styles.modalActions}>
          <button type="button" class={styles.btnSecondary} onclick={() => controller.closeDialog(true)}>Закрыть</button>
          <button
            type="button"
            class={styles.btnPrimary}
            disabled={!selectedCandidateProfile || `${selectedCandidateProfile.id}@${selectedCandidateProfile.version}` === `${activeProfile.id}@${activeProfile.version}`}
            onclick={() => {
              if (selectedCandidateProfile) {
                controller.switchProfile(selectedCandidateProfile.id, selectedCandidateProfile.version);
              }
              controller.closeDialog(true);
            }}
          >
            Применить выбранный профиль
          </button>
        </div>

      {:else if dialog.kind === 'deleteSourceConfirm' && dialog.sourceToDelete}
        <div class={styles.modalHeader}>
          <h2 id="referat-dialog-title">Удаление цитируемого источника</h2>
          <button type="button" class={styles.miniBtn} aria-label="Закрыть" onclick={() => controller.closeDialog(false)}>✕</button>
        </div>
        <p role="alert">
          Источник «<strong>{dialog.sourceToDelete.source.title}</strong>» цитируется в тексте{' '}
          <strong>{dialog.sourceToDelete.citationCount}</strong> раз(а). После удаления ссылки останутся как битые в диагностике.
        </p>
        <div class={styles.modalActions}>
          <button type="button" class={styles.btnSecondary} onclick={() => controller.closeDialog(false)}>Отмена</button>
          <button
            type="button"
            class={styles.btnPrimary}
            onclick={() => controller.confirmDeleteSource(dialog.sourceToDelete!.source.id)}
          >
            Удалить источник
          </button>
        </div>

      {:else if dialog.kind === 'conflict'}
        {@const serverSnap = controller.getConflictServerSnapshot()}
        <div class={styles.modalHeader}>
          <h2 id="referat-dialog-title">Конфликт ревизий</h2>
          <button type="button" class={styles.miniBtn} aria-label="Закрыть" onclick={() => controller.closeDialog(false)}>✕</button>
        </div>
        <p role="alert">
          На сервере обнаружена более новая версия документа (ревизия {serverSnap?.revision ?? '?'}).
          Ваша локальная копия (ревизия {snapshot.revision}) сохранена в IndexedDB и не перезаписана.
        </p>
        <div class={styles.modalActions}>
          <button type="button" class={styles.btnSecondary} onclick={() => controller.resolveConflictAcceptServer()}>
            Загрузить версию сервера
          </button>
          <button type="button" class={styles.btnPrimary} onclick={() => controller.resolveConflictKeepLocal()}>
            Сохранить мою копию поверх
          </button>
        </div>

      {/if}
    </div>
  </div>
{/if}
