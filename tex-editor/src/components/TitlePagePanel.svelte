<script lang="ts">
  import cn from 'classnames';
  import type {
    Diagnostic,
    DocumentNumbers,
    DocumentSnapshot,
    FormattingProfile,
    PaperType,
  } from '@referat-ai/document-model';
  import type { IDocumentSessionController } from '../editor/interfaces.ts';
  import styles from './Panels.module.scss';

  interface IProps {
    controller: IDocumentSessionController;
    snapshot: DocumentSnapshot;
    profile: FormattingProfile;
    diagnostics: Diagnostic[];
    numbers: DocumentNumbers;
    readOnly: boolean;
  }

  let { controller, snapshot, profile, diagnostics, numbers, readOnly }: IProps = $props();

  function fieldError(fieldKey: string): Diagnostic | undefined {
    return diagnostics.find(
      (d) => d.target.kind === 'title_field' && d.target.fieldKey === fieldKey,
    );
  }
</script>

<div>
  <h2 class={styles.sectionTitle}>Параметры и титульный лист</h2>

  <div class={styles.fieldGroup}>
    <label class={styles.fieldLabel} for="meta-paper-type">Тип работы</label>
    <select
      id="meta-paper-type"
      class={styles.selectInput}
      disabled={readOnly}
      value={snapshot.paperType}
      onchange={(e) =>
        controller.updatePaperMeta({ paperType: e.currentTarget.value as PaperType })
      }
    >
      <option value="referat">Реферат</option>
      <option value="report">Отчет</option>
      <option value="coursework">Курсовая работа</option>
      <option value="thesis">Выпускная квалификационная работа</option>
      <option value="article">Научная статья</option>
    </select>
  </div>

  <div class={styles.fieldGroup}>
    <label class={styles.fieldLabel} for="meta-language">Язык документа</label>
    <select
      id="meta-language"
      class={styles.selectInput}
      disabled={readOnly}
      value={snapshot.language}
      onchange={(e) =>
        controller.updatePaperMeta({ language: e.currentTarget.value as 'ru' | 'en' })
      }
    >
      <option value="ru">Русский (babel: russian)</option>
      <option value="en">Английский (babel: english)</option>
    </select>
  </div>

  {#each profile.titlePageSchema as field (field.key)}
    {@const err = fieldError(field.key)}
    {#if field.type === 'boolean'}
      <label class={styles.checkboxRow}>
        <input
          id={`title-field-${field.key}`}
          type="checkbox"
          disabled={readOnly}
          checked={Boolean(snapshot.titlePage[field.key])}
          onchange={(e) => controller.updateTitleField(field.key, e.currentTarget.checked)}
        />
        <span>{field.label}</span>
      </label>
    {:else}
      <div class={styles.fieldGroup}>
        <label class={styles.fieldLabel} for={`title-field-${field.key}`}>
          <span>
            {field.label}
            {#if field.required}
              <span class={styles.requiredMark} aria-hidden="true">*</span>
            {/if}
          </span>
        </label>
        <input
          id={`title-field-${field.key}`}
          type="text"
          class={styles.textInput}
          disabled={readOnly}
          placeholder={field.placeholder ?? ''}
          value={String(snapshot.titlePage[field.key] ?? '')}
          aria-required={field.required}
          aria-invalid={err?.severity === 'error'}
          oninput={(e) => controller.updateTitleField(field.key, e.currentTarget.value)}
        />
        {#if err}
          <span class={cn(styles.badge, err.severity === 'error' ? styles.badgeError : styles.badgeWarning)}>
            {err.severity === 'error' ? 'Ошибка:' : 'Совет:'} {err.message}
          </span>
        {/if}
      </div>
    {/if}
  {/each}

  <hr />
  <h2 class={styles.sectionTitle}>Реферат (Аннотация)</h2>
  <p class={styles.helpText}>
    Сводка по документу: ~{numbers.stats.estimatedPages} с., {numbers.stats.figureCount} рис.,{' '}
    {numbers.stats.tableCount} табл., {numbers.stats.sourceCount} источников.
  </p>

  <label class={styles.checkboxRow}>
    <input
      id="abstract-field-enabled"
      type="checkbox"
      disabled={readOnly}
      checked={snapshot.abstract.enabled}
      onchange={(e) => controller.updateAbstract({ enabled: e.currentTarget.checked })}
    />
    <span>Включить раздел «Реферат» в документ</span>
  </label>

  {#if snapshot.abstract.enabled}
    <div class={styles.fieldGroup}>
      <label class={styles.fieldLabel} for="abstract-field-keywords">
        Ключевые слова (через запятую)
      </label>
      <input
        id="abstract-field-keywords"
        type="text"
        class={styles.textInput}
        disabled={readOnly}
        value={snapshot.abstract.keywords.join(', ')}
        oninput={(e) =>
          controller.updateAbstract({
            keywords: e.currentTarget.value
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean),
          })
        }
      />
    </div>

    <div class={styles.fieldGroup}>
      <label class={styles.fieldLabel} for="abstract-field-object">Объект исследования</label>
      <input
        id="abstract-field-object"
        type="text"
        class={styles.textInput}
        disabled={readOnly}
        value={snapshot.abstract.objectOfStudy}
        oninput={(e) => controller.updateAbstract({ objectOfStudy: e.currentTarget.value })}
      />
    </div>

    <div class={styles.fieldGroup}>
      <label class={styles.fieldLabel} for="abstract-field-goal">Цель работы</label>
      <input
        id="abstract-field-goal"
        type="text"
        class={styles.textInput}
        disabled={readOnly}
        value={snapshot.abstract.goal}
        oninput={(e) => controller.updateAbstract({ goal: e.currentTarget.value })}
      />
    </div>

    <div class={styles.fieldGroup}>
      <label class={styles.fieldLabel} for="abstract-field-summary">Краткое содержание</label>
      <textarea
        id="abstract-field-summary"
        rows="3"
        class={styles.textareaInput}
        disabled={readOnly}
        value={snapshot.abstract.summary}
        oninput={(e) => controller.updateAbstract({ summary: e.currentTarget.value })}
      ></textarea>
    </div>
  {/if}
</div>
