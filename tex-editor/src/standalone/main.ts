import { BUILTIN_PROFILES } from '@referat-ai/document-model';
import { createEnvApiAdapters, mountEditor, type IEditorHandle } from '../index.ts';
import { createDemoPaper } from './mockAdapters.ts';
import styles from './standalone.module.scss';

const root = document.getElementById('app');
if (!root) {
  throw new Error('Missing #app element in index.html');
}

const shell = document.createElement('div');
shell.className = styles.standaloneShell;

const header = document.createElement('div');
header.className = styles.standaloneHeader;
header.innerHTML = `
  <strong>Referat-AI — Standalone Editor Dev Host</strong>
  <div>
    <label>
      <input type="checkbox" id="toggle-readonly" />
      Только для чтения
    </label>
  </div>
`;

const mountPoint = document.createElement('div');
mountPoint.className = styles.standaloneMount;

shell.append(header, mountPoint);
root.appendChild(shell);

const exampleTemplate = createDemoPaper();
const { persistenceAdapter, pdfAdapter } = createEnvApiAdapters();

const handle: IEditorHandle = mountEditor(mountPoint, {
  exampleTemplate,
  profiles: BUILTIN_PROFILES,
  persistenceAdapter,
  pdfAdapter,
});

const readonlyCheckbox = document.getElementById('toggle-readonly') as HTMLInputElement | null;
readonlyCheckbox?.addEventListener('change', (e) => {
  handle.setReadOnly((e.currentTarget as HTMLInputElement).checked);
});

// Expose handle on window solely in standalone dev mode for Playwright inspection
(window as unknown as { __referatEditorHandle?: IEditorHandle }).__referatEditorHandle = handle;
