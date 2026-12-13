<script lang="ts">
  import cn from 'classnames';
  import type { Editor } from '@tiptap/core';
  import type { IEditorController } from '../editor/interfaces.ts';
  import styles from './Toolbar.module.scss';

  interface IProps {
    controller: IEditorController;
    editor: Editor | null;
    readOnly: boolean;
    tick: number;
  }

  let { controller, editor, readOnly, tick }: IProps = $props();

  let inTable = $derived.by(() => {
    void tick;
    return Boolean(editor?.isActive('table'));
  });

  function toggleHeading(level: 1 | 2 | 3, numbered = true) {
    if (!editor || readOnly) return;
    editor
      .chain()
      .focus()
      .setHeading({ level })
      .updateAttributes('heading', { numbered })
      .run();
  }
</script>

<div class={styles.toolbar} role="toolbar" aria-label="Панель форматирования">
  <div class={styles.group}>
    <button
      type="button"
      class={styles.toolBtn}
      aria-label="Отменить (Undo)"
      disabled={readOnly || !editor?.can().undo()}
      onclick={() => editor?.chain().focus().undo().run()}
    >
      ↶ Отмена
    </button>
    <button
      type="button"
      class={styles.toolBtn}
      aria-label="Повторить (Redo)"
      disabled={readOnly || !editor?.can().redo()}
      onclick={() => editor?.chain().focus().redo().run()}
    >
      ↷ Повтор
    </button>
  </div>

  <div class={styles.group}>
    <button
      type="button"
      class={cn(styles.toolBtn, editor?.isActive('paragraph') && styles.toolBtnActive)}
      aria-label="Обычный абзац"
      disabled={readOnly}
      onclick={() => editor?.chain().focus().setParagraph().run()}
    >
      Абзац
    </button>
    <button
      type="button"
      class={cn(styles.toolBtn, editor?.isActive('heading', { level: 1, numbered: true }) && styles.toolBtnActive)}
      aria-label="Глава (нумерованная)"
      disabled={readOnly}
      onclick={() => toggleHeading(1, true)}
    >
      Глава
    </button>
    <button
      type="button"
      class={cn(styles.toolBtn, editor?.isActive('heading', { level: 1, numbered: false }) && styles.toolBtnActive)}
      aria-label="Раздел без номера (Введение / Заключение)"
      disabled={readOnly}
      onclick={() => toggleHeading(1, false)}
    >
      Глава*
    </button>
    <button
      type="button"
      class={cn(styles.toolBtn, editor?.isActive('heading', { level: 2 }) && styles.toolBtnActive)}
      aria-label="Раздел уровня 2"
      disabled={readOnly}
      onclick={() => toggleHeading(2, true)}
    >
      Раздел
    </button>
    <button
      type="button"
      class={cn(styles.toolBtn, editor?.isActive('heading', { level: 3 }) && styles.toolBtnActive)}
      aria-label="Подраздел уровня 3"
      disabled={readOnly}
      onclick={() => toggleHeading(3, true)}
    >
      Подразд.
    </button>
  </div>

  <div class={styles.group}>
    <button
      type="button"
      class={cn(styles.toolBtn, editor?.isActive('bold') && styles.toolBtnActive)}
      aria-label="Полужирный"
      aria-pressed={Boolean(editor?.isActive('bold'))}
      disabled={readOnly}
      onclick={() => editor?.chain().focus().toggleBold().run()}
    >
      <strong>Ж</strong>
    </button>
    <button
      type="button"
      class={cn(styles.toolBtn, editor?.isActive('italic') && styles.toolBtnActive)}
      aria-label="Курсив"
      aria-pressed={Boolean(editor?.isActive('italic'))}
      disabled={readOnly}
      onclick={() => editor?.chain().focus().toggleItalic().run()}
    >
      <em>К</em>
    </button>
    <button
      type="button"
      class={cn(styles.toolBtn, editor?.isActive('bulletList') && styles.toolBtnActive)}
      aria-label="Маркированный список"
      disabled={readOnly}
      onclick={() => editor?.chain().focus().toggleBulletList().run()}
    >
      • Список
    </button>
    <button
      type="button"
      class={cn(styles.toolBtn, editor?.isActive('orderedList') && styles.toolBtnActive)}
      aria-label="Нумерованный список"
      disabled={readOnly}
      onclick={() => editor?.chain().focus().toggleOrderedList().run()}
    >
      1. Список
    </button>
  </div>

  <div class={styles.group}>
    <button
      type="button"
      class={styles.toolBtn}
      aria-label="Вставить ссылку"
      disabled={readOnly}
      onclick={() =>
        controller.openDialog({
          kind: 'link',
          initialAttrs: { href: editor?.getAttributes('link')?.href ?? '' },
        })
      }
    >
      Ссылка
    </button>
    <button
      type="button"
      class={styles.toolBtn}
      aria-label="Вставить сноску"
      disabled={readOnly}
      onclick={() => controller.openDialog({ kind: 'footnote', initialAttrs: { text: '' } })}
    >
      Сноска
    </button>
    <button
      type="button"
      class={styles.toolBtn}
      aria-label="Вставить строчную формулу"
      disabled={readOnly}
      onclick={() =>
        controller.openDialog({ kind: 'inlineMath', initialAttrs: { latex: 'x^2 + y^2' } })
      }
    >
      $x$ Формула
    </button>
    <button
      type="button"
      class={styles.toolBtn}
      aria-label="Вставить выключную формулу"
      disabled={readOnly}
      onclick={() =>
        controller.openDialog({
          kind: 'displayMath',
          initialAttrs: { latex: '\\sum_{i=1}^{n} x_i = S' },
        })
      }
    >
      $$ Формула
    </button>
    <button
      type="button"
      class={styles.toolBtn}
      aria-label="Вставить рисунок"
      disabled={readOnly}
      onclick={() =>
        controller.openDialog({
          kind: 'figure',
          initialAttrs: { caption: '', altText: '', widthPercent: 80 },
        })
      }
    >
      Рисунок
    </button>
    <button
      type="button"
      class={styles.toolBtn}
      aria-label="Вставить таблицу"
      disabled={readOnly}
      onclick={() =>
        controller.openDialog({
          kind: 'table',
          initialAttrs: { rows: 3, cols: 3, caption: '' },
        })
      }
    >
      Таблица
    </button>
    <button
      type="button"
      class={styles.toolBtn}
      aria-label="Вставить перекрестную ссылку"
      disabled={readOnly}
      onclick={() => controller.openDialog({ kind: 'crossRef' })}
    >
      Ссыл. на объект
    </button>
  </div>

  {#if inTable}
    <div class={styles.group}>
      <button
        type="button"
        class={styles.toolBtn}
        aria-label="Добавить строку таблицы"
        disabled={readOnly}
        onclick={() => editor?.chain().focus().addRowAfter().run()}
      >
        +Строка
      </button>
      <button
        type="button"
        class={styles.toolBtn}
        aria-label="Добавить столбец таблицы"
        disabled={readOnly}
        onclick={() => editor?.chain().focus().addColumnAfter().run()}
      >
        +Столбец
      </button>
      <button
        type="button"
        class={styles.toolBtn}
        aria-label="Удалить строку таблицы"
        disabled={readOnly}
        onclick={() => editor?.chain().focus().deleteRow().run()}
      >
        -Строка
      </button>
      <button
        type="button"
        class={styles.toolBtn}
        aria-label="Удалить таблицу"
        disabled={readOnly}
        onclick={() => editor?.chain().focus().deleteTable().run()}
      >
        Удалить табл.
      </button>
    </div>
  {/if}
</div>
