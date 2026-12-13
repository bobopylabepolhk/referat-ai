<script lang="ts">
  import cn from 'classnames';
  import { draggable, droppable, type DragDropState } from '@thisux/sveltednd';
  import type { OutlineItem } from '@referat-ai/document-model';
  import type { IEditorController } from '../editor/interfaces.ts';
  import styles from './Panels.module.scss';

  interface IProps {
    controller: IEditorController;
    outline: OutlineItem[];
    readOnly: boolean;
  }

  let { controller, outline, readOnly }: IProps = $props();

  function levelClass(level: 1 | 2 | 3): string {
    if (level === 2) return styles.outlineLevel2;
    if (level === 3) return styles.outlineLevel3;
    return '';
  }

  function containerGroupFor(item: OutlineItem, idx: number): string {
    let parentId = 'root';
    for (let i = idx - 1; i >= 0; i--) {
      if (outline[i].level < item.level) {
        parentId = outline[i].id;
        break;
      }
    }
    return `outline-lvl-${item.level}-${parentId}`;
  }

  function handleDrop(state: DragDropState<OutlineItem>) {
    if (readOnly || !state.draggedItem || !state.targetContainer) return;
    const pos = state.dropPosition ?? 'after';
    controller.moveSectionTo(state.draggedItem.id, state.targetContainer, pos);
  }
</script>

<div>
  <h2 class={styles.sectionTitle}>Структура документа</h2>

  {#if outline.length === 0}
    <p class={styles.helpText}>Заголовки пока не добавлены.</p>
  {:else}
    <ul class={styles.outlineList} aria-label="Структура разделов">
      {#each outline as item, idx (item.id)}
        {@const group = containerGroupFor(item, idx)}
        <li
          class={cn(styles.outlineItem, levelClass(item.level))}
          data-heading-id={item.id}
          use:draggable={{
            container: item.id,
            containerGroup: group,
            dragData: item,
            disabled: readOnly,
            keyboard: true,
          }}
          use:droppable={{
            container: item.id,
            containerGroup: group,
            disabled: readOnly,
            callbacks: {
              onDrop: handleDrop,
            },
          }}
        >
          <span class={styles.dragHandle} aria-hidden="true" title="Перетащите раздел">⋮⋮</span>
          <span
            class={styles.outlineNavBtn}
            role="presentation"
            onclick={() => controller.navigateToNode(item.id)}
          >
            {#if item.displayNumber}
              <strong>{item.displayNumber}</strong>{' '}
            {/if}
            {item.title}
          </span>
          <button
            type="button"
            class={styles.miniBtn}
            aria-label={`Перейти к разделу ${item.displayNumber ? item.displayNumber + ' ' : ''}${item.title}`}
            onclick={() => controller.navigateToNode(item.id)}
          >
            ↵
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</div>
