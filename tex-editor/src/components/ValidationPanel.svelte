<script lang="ts">
  import cn from 'classnames';
  import type { Diagnostic, RuleSourceKind } from '@referat-ai/document-model';
  import type { IDocumentSessionController } from '../editor/interfaces.ts';
  import styles from './Panels.module.scss';

  interface IProps {
    controller: IDocumentSessionController;
    diagnostics: Diagnostic[];
    onNavigateTarget: (diag: Diagnostic) => void;
  }

  let { controller, diagnostics, onNavigateTarget }: IProps = $props();

  let errorCount = $derived(diagnostics.filter((d) => d.severity === 'error').length);
  let warningCount = $derived(diagnostics.filter((d) => d.severity === 'warning').length);

  function sourceKindLabel(kind: RuleSourceKind): string {
    if (kind === 'standard') return 'Стандарт';
    if (kind === 'university_guideline') return 'Требование вуза';
    return 'По умолчанию';
  }
</script>

<div>
  <h2 class={styles.sectionTitle}>Проверка профиля</h2>
  <p class={styles.helpText}>
    Ошибки (блокируют экспорт): <strong>{errorCount}</strong> · Предупреждения:{' '}
    <strong>{warningCount}</strong>
  </p>

  {#if diagnostics.length === 0}
    <div class={styles.card} role="status">
      <span class={cn(styles.badge, styles.badgeAck)}>✓ Проблем не найдено</span>
      <p class={styles.helpText} style="margin-top: 6px; margin-bottom: 0;">
        Документ соответствует всем правилам выбранного профиля.
      </p>
    </div>
  {:else}
    {#each diagnostics as diag (diag.id)}
      <div
        class={cn(styles.card, diag.severity === 'error' ? styles.cardError : styles.cardWarning)}
        role="region"
        aria-label={diag.ruleTitle}
      >
        <div>
          <span
            class={cn(styles.badge, diag.severity === 'error' ? styles.badgeError : styles.badgeWarning)}
          >
            {diag.severity === 'error' ? '✕ Ошибка' : '⚠ Предупреждение'}
          </span>
          {#if diag.acknowledged}
            <span class={cn(styles.badge, styles.badgeAck)}>Подтверждено</span>
          {/if}
        </div>

        <p style="margin: 6px 0 4px;">{diag.message}</p>

        <div class={styles.ruleMeta}>
          Правило: <strong>{diag.ruleTitle}</strong> ({sourceKindLabel(diag.ruleSource.kind)}:{' '}
          {diag.ruleSource.citation})
        </div>

        <div class={styles.cardFooter}>
          <button
            type="button"
            class={styles.miniBtn}
            aria-label={`Перейти к проблеме: ${diag.message}`}
            onclick={() => onNavigateTarget(diag)}
          >
            Перейти
          </button>
          {#if diag.severity === 'warning' && !diag.acknowledged}
            <button
              type="button"
              class={styles.miniBtn}
              aria-label={`Подтвердить предупреждение: ${diag.ruleTitle}`}
              onclick={() => controller.acknowledgeWarning(diag.id)}
            >
              Подтвердить
            </button>
          {/if}
        </div>
      </div>
    {/each}
  {/if}
</div>
