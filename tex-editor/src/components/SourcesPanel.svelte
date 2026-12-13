<script lang="ts">
  import cn from 'classnames';
  import {
    generateStableId,
    type FormattingProfile,
    type SourceRecord,
    type SourceType,
  } from '@referat-ai/document-model';
  import type { IDocumentSessionController } from '../editor/interfaces.ts';
  import styles from './Panels.module.scss';

  interface IProps {
    controller: IDocumentSessionController;
    sources: SourceRecord[];
    profile: FormattingProfile;
    readOnly: boolean;
  }

  let { controller, sources, profile, readOnly }: IProps = $props();

  let editingId = $state<string | null>(null);
  let formType = $state<SourceType>('book');
  let formAuthors = $state('');
  let formTitle = $state('');
  let formYear = $state('2024');
  let formPublisher = $state('');
  let formCity = $state('');
  let formPages = $state('');
  let formUrl = $state('');

  function resetForm() {
    editingId = null;
    formType = 'book';
    formAuthors = '';
    formTitle = '';
    formYear = '2024';
    formPublisher = '';
    formCity = '';
    formPages = '';
    formUrl = '';
  }

  function startEdit(src: SourceRecord) {
    editingId = src.id;
    formType = src.type;
    formAuthors = src.authors;
    formTitle = src.title;
    formYear = src.year;
    formPublisher = src.publisherOrJournal ?? '';
    formCity = src.city ?? '';
    formPages = src.pages ?? '';
    formUrl = src.url ?? '';
  }

  function saveSource(e: Event) {
    e.preventDefault();
    if (!formTitle.trim() || readOnly) return;
    controller.addOrUpdateSource({
      id: editingId ?? generateStableId('src'),
      type: formType,
      authors: formAuthors.trim(),
      title: formTitle.trim(),
      year: formYear.trim(),
      publisherOrJournal: formPublisher.trim() || undefined,
      city: formCity.trim() || undefined,
      pages: formPages.trim() || undefined,
      url: formUrl.trim() || undefined,
    });
    resetForm();
  }
</script>

<div>
  <h2 class={styles.sectionTitle}>Список источников</h2>
  <p class={styles.helpText}>
    Стиль библиографии профиля: <strong>{profile.formatting.bibliographyStyle}</strong>
  </p>

  <form onsubmit={saveSource} class={styles.card}>
    <div class={styles.fieldGroup}>
      <label class={styles.fieldLabel} for="src-type">Тип источника</label>
      <select id="src-type" class={styles.selectInput} disabled={readOnly} bind:value={formType}>
        <option value="book">Книга</option>
        <option value="article">Статья</option>
        <option value="standard">Стандарт (ГОСТ)</option>
        <option value="web">Веб-ресурс</option>
        <option value="other">Другое</option>
      </select>
    </div>

    <div class={styles.fieldGroup}>
      <label class={styles.fieldLabel} for="src-authors">Авторы</label>
      <input
        id="src-authors"
        type="text"
        class={styles.textInput}
        disabled={readOnly}
        placeholder="Иванов И.И."
        bind:value={formAuthors}
      />
    </div>

    <div class={styles.fieldGroup}>
      <label class={styles.fieldLabel} for="src-title">Название *</label>
      <input
        id="src-title"
        type="text"
        class={styles.textInput}
        required
        disabled={readOnly}
        placeholder="Алгоритмы и структуры данных"
        bind:value={formTitle}
      />
    </div>

    <div class={styles.fieldGroup}>
      <label class={styles.fieldLabel} for="src-year">Год</label>
      <input
        id="src-year"
        type="text"
        class={styles.textInput}
        disabled={readOnly}
        bind:value={formYear}
      />
    </div>

    <div class={styles.fieldGroup}>
      <label class={styles.fieldLabel} for="src-pub">Издательство / Журнал</label>
      <input
        id="src-pub"
        type="text"
        class={styles.textInput}
        disabled={readOnly}
        bind:value={formPublisher}
      />
    </div>

    <div class={styles.fieldGroup}>
      <label class={styles.fieldLabel} for="src-url">URL (если применимо)</label>
      <input
        id="src-url"
        type="url"
        class={styles.textInput}
        disabled={readOnly}
        placeholder="https://example.org"
        bind:value={formUrl}
      />
    </div>

    <div class={styles.cardFooter}>
      <button type="submit" class={styles.miniBtn} disabled={readOnly || !formTitle.trim()}>
        {editingId ? 'Сохранить источник' : 'Добавить источник'}
      </button>
      {#if editingId}
        <button type="button" class={styles.miniBtn} onclick={resetForm}>Отмена</button>
      {/if}
    </div>
  </form>

  {#if sources.length === 0}
    <p class={styles.helpText}>Источники еще не добавлены.</p>
  {:else}
    {#each sources as src, idx (src.id)}
      <div class={styles.card} data-source-id={src.id}>
        <div>
          <strong>[{idx + 1}]</strong>{' '}
          {src.authors ? `${src.authors} ` : ''}{src.title}
          {#if src.year}({src.year}){/if}
        </div>
        <div class={styles.cardFooter}>
          <button
            type="button"
            class={styles.miniBtn}
            disabled={readOnly}
            aria-label={`Вставить ссылку на источник [${idx + 1}]`}
            onclick={() => controller.insertCitation([src.id])}
          >
            Вставить [{idx + 1}]
          </button>
          <button
            type="button"
            class={styles.miniBtn}
            disabled={readOnly}
            aria-label={`Редактировать источник «${src.title}»`}
            onclick={() => startEdit(src)}
          >
            Изм.
          </button>
          <button
            type="button"
            class={cn(styles.miniBtn, styles.miniBtnDanger)}
            disabled={readOnly}
            aria-label={`Удалить источник «${src.title}»`}
            onclick={() => controller.requestDeleteSource(src.id)}
          >
            Удалить
          </button>
        </div>
      </div>
    {/each}
  {/if}
</div>
