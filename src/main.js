/**
 * CoffCode - editor simples com terminal embutido
 * Foco: Ruby/Rails, Python, C++
 */
(function () {
  'use strict';

  const TAURI = window.__TAURI__ || null;
  const invoke = TAURI && TAURI.core ? TAURI.core.invoke : null;
  const listen = TAURI && TAURI.event ? TAURI.event.listen : null;

  // -------------------------
  // Estado
  // -------------------------
  const STORAGE_KEY = 'coffcode.state.v1';
  let workspacePath = '';
  let tree = []; // flat list of visible nodes
  let expandedDirs = new Set();
  let openFiles = []; // {path, name, content, savedContent, language}
  let activeFilePath = null;
  let terminalReady = false;
  let activeTheme = 'green';
  let activeMode = 'dark';

  // -------------------------
  // Elementos
  // -------------------------
  const appEl = document.getElementById('app');
  const workspaceNameEl = document.getElementById('workspace-name');
  const workspacePathEl = document.getElementById('workspace-path');
  const terminalCwdEl = document.getElementById('terminal-cwd');
  const fileTreeEl = document.getElementById('file-tree');
  const tabsEl = document.getElementById('tabs');
  const editorEl = document.getElementById('editor');
  const gutterEl = document.getElementById('gutter');
  const breadcrumbsEl = document.getElementById('breadcrumbs');
  const cursorPosEl = document.getElementById('cursor-pos');
  const fileLangPillEl = document.getElementById('file-lang-pill');
  const langBadgeTextEl = document.getElementById('lang-badge-text');
  const langHintEl = document.getElementById('lang-hint');
  const fileStatusEl = document.getElementById('file-status');
  const statusProjectEl = document.getElementById('status-project');
  const statusFileEl = document.getElementById('status-file');
  const statusLangEl = document.getElementById('status-lang');
  const terminalOutputEl = document.getElementById('terminal-output');
  const terminalInputEl = document.getElementById('terminal-input');
  const toastEl = document.getElementById('toast');

  const btnRefreshTree = document.getElementById('btn-refresh-tree');
  const btnNewFile = document.getElementById('btn-new-file');
  const btnSave = document.getElementById('btn-save');
  const btnRun = document.getElementById('btn-run');
  const btnTerminalSend = document.getElementById('btn-terminal-send');
  const btnClearTerminal = document.getElementById('btn-clear-terminal');
  const btnRestartTerminal = document.getElementById('btn-restart-terminal');

  // -------------------------
  // Utilitários
  // -------------------------
  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => toastEl.classList.remove('show'), 2000);
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function basename(p) {
    if (!p) return '';
    const parts = p.replace(/\\/g, '/').split('/');
    return parts[parts.length - 1] || parts[parts.length - 2] || p;
  }

  function dirname(p) {
    if (!p) return '';
    const norm = p.replace(/\\/g, '/');
    const idx = norm.lastIndexOf('/');
    return idx <= 0 ? '/' : norm.slice(0, idx);
  }

  function extname(name) {
    const i = name.lastIndexOf('.');
    return i >= 0 ? name.slice(i + 1).toLowerCase() : '';
  }

  function relPath(abs) {
    if (!workspacePath) return abs;
    const a = abs.replace(/\\/g, '/');
    const b = workspacePath.replace(/\\/g, '/').replace(/\/$/, '');
    if (a === b) return basename(a);
    if (a.startsWith(b + '/')) return a.slice(b.length + 1);
    return a;
  }

  function languageFromPath(path) {
    const ext = extname(basename(path));
    const map = {
      rb: 'ruby', rake: 'ruby', gemspec: 'ruby',
      py: 'python',
      cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', h: 'cpp', c: 'c',
      js: 'javascript', ts: 'typescript', html: 'html', css: 'css', json: 'json',
      md: 'markdown', toml: 'toml', yml: 'yaml', yaml: 'yaml', sh: 'shell', sql: 'sql'
    };
    return map[ext] || 'plain';
  }

  function languageLabel(lang) {
    const map = {
      ruby: 'Ruby', python: 'Python', cpp: 'C++', c: 'C',
      javascript: 'JavaScript', typescript: 'TypeScript',
      html: 'HTML', css: 'CSS', json: 'JSON', markdown: 'Markdown',
      toml: 'TOML', yaml: 'YAML', shell: 'Shell', sql: 'SQL', plain: 'Texto'
    };
    return map[lang] || lang;
  }

  function langHint(lang) {
    switch (lang) {
      case 'ruby': return 'Tema quente para Ruby/Rails. Use o terminal para rodar `ruby` ou `rails`.';
      case 'python': return 'Perfeito para Python. Rode scripts com `python3 arquivo.py`.';
      case 'cpp': return 'Modo C++. Compile com `g++ arquivo.cpp -o app` e execute `./app`.';
      case 'c': return 'Modo C. Compile com `gcc arquivo.c -o app`.';
      default: return 'Editor pronto. O terminal abaixo aceita seus comandos.';
    }
  }

  function preferredThemeForLang(lang) {
    if (lang === 'python') return 'purple';
    if (lang === 'cpp' || lang === 'c') return 'blue';
    if (lang === 'ruby') return 'red';
    return null;
  }

  function fileIcon(name, isDir, expanded) {
    if (isDir) return expanded ? '▾' : '▸';
    const ext = extname(name);
    if (ext === 'rb' || ext === 'rake') return '◆';
    if (ext === 'py') return '◎';
    if (ext === 'cpp' || ext === 'cc' || ext === 'hpp' || ext === 'h' || ext === 'c') return '⬡';
    if (ext === 'html') return '◇';
    if (ext === 'json' || ext === 'toml' || ext === 'yml' || ext === 'yaml') return '⚙';
    if (ext === 'md') return '✎';
    return '•';
  }

  function getActiveFile() {
    return openFiles.find(f => f.path === activeFilePath) || null;
  }

  function isDirty(file) {
    return !!file && file.content !== file.savedContent;
  }

  function setStatusDirty(dirty) {
    fileStatusEl.textContent = dirty ? 'Alterações não salvas' : 'Sem alterações';
    fileStatusEl.classList.toggle('is-dirty', dirty);
  }
  // -------------------------
  // Persistência
  // -------------------------
  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return {};
      const s = JSON.parse(raw);
      return s && typeof s === 'object' ? s : {};
    } catch (e) { return {}; }
  }
  function saveState() {
    try {
      const state = {
        mode: activeMode,
        theme: activeTheme,
        lastWorkspace: workspacePath,
        openFiles: openFiles.map(f => ({ path: f.path })),
        activeFilePath
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) { /* ignore */ }
  }

  // -------------------------
  // Tema
  // -------------------------
  function setMode(mode) {
    activeMode = mode === 'light' ? 'light' : 'dark';
    appEl.setAttribute('data-mode', activeMode);
    document.querySelectorAll('.mini-pill[data-mode]').forEach(btn => {
      btn.classList.toggle('is-active', btn.dataset.mode === activeMode);
    });
    saveState();
  }
  function setTheme(theme) {
    const allowed = ['green', 'blue', 'purple', 'red'];
    activeTheme = allowed.includes(theme) ? theme : 'green';
    appEl.setAttribute('data-theme', activeTheme);
    document.querySelectorAll('.theme-dot-btn[data-theme]').forEach(btn => {
      btn.classList.toggle('is-active', btn.dataset.theme === activeTheme);
    });
    saveState();
  }
  function syncThemeWithFile(file) {
    if (!file) return;
    const suggested = preferredThemeForLang(file.language);
    if (suggested) setTheme(suggested);
  }

  // -------------------------
  // Arquivos / árvore
  // -------------------------
  async function tauriInvoke(cmd, args) {
    if (!invoke) throw new Error('Tauri API indisponível');
    return invoke(cmd, args);
  }

  async function loadWorkspace() {
    if (!invoke) {
      workspacePath = '(modo navegador)';
      workspaceNameEl.textContent = 'CoffCode (preview)';
      workspacePathEl.textContent = 'Abra via Tauri para usar arquivos e terminal';
      terminalCwdEl.textContent = '~';
      statusProjectEl.textContent = 'Preview';
      renderTreeMessage('Execute no app Tauri para acessar o sistema de arquivos.');
      return;
    }
    try {
      workspacePath = await tauriInvoke('get_launch_cwd');
    } catch (e) {
      workspacePath = '.';
    }
    const name = basename(workspacePath) || 'projeto';
    workspaceNameEl.textContent = name;
    workspacePathEl.textContent = workspacePath;
    terminalCwdEl.textContent = workspacePath;
    statusProjectEl.textContent = name;
    document.title = `CoffCode — ${name}`;
    expandedDirs.add(workspacePath);
    await refreshTree();
  }

  function renderTreeMessage(msg) {
    fileTreeEl.innerHTML = `<div class="tree-empty">${escapeHtml(msg)}</div>`;
  }

  async function readDir(path) {
    return await tauriInvoke('list_dir', { path });
  }

  async function buildTree(root) {
    const out = [];
    async function walk(dir, depth) {
      let entries = [];
      try {
        entries = await readDir(dir);
      } catch (e) {
        if (depth === 0) throw e;
        return;
      }
      for (const entry of entries) {
        out.push({ ...entry, depth });
        if (entry.is_dir && expandedDirs.has(entry.path)) {
          await walk(entry.path, depth + 1);
        }
      }
    }
    await walk(root, 0);
    return out;
  }

  async function refreshTree() {
    if (!invoke) return;
    try {
      tree = await buildTree(workspacePath);
      renderTree();
    } catch (e) {
      renderTreeMessage('Não foi possível ler a pasta do projeto.');
      console.error(e);
    }
  }

  function renderTree() {
    if (!tree.length) {
      renderTreeMessage('Pasta vazia.');
      return;
    }
    fileTreeEl.innerHTML = '';
    tree.forEach(node => {
      const row = document.createElement('div');
      row.className = 'tree-item ' + (node.is_dir ? 'is-dir' : 'is-file') + (activeFilePath === node.path ? ' is-active' : '');
      row.style.paddingLeft = (10 + node.depth * 14) + 'px';
      row.dataset.path = node.path;
      row.dataset.dir = node.is_dir ? '1' : '0';

      const icon = document.createElement('span');
      icon.className = 'tree-icon';
      icon.textContent = fileIcon(node.name, node.is_dir, expandedDirs.has(node.path));

      const label = document.createElement('span');
      label.className = 'tree-label';
      label.textContent = node.name;
      label.title = node.path;

      row.appendChild(icon);
      row.appendChild(label);

      row.addEventListener('click', async () => {
        if (node.is_dir) {
          if (expandedDirs.has(node.path)) expandedDirs.delete(node.path);
          else expandedDirs.add(node.path);
          await refreshTree();
        } else {
          await openFile(node.path);
        }
      });

      fileTreeEl.appendChild(row);
    });
  }
  // -------------------------
  // Editor / tabs
  // -------------------------
  function makeFileEntry(path, content) {
    const name = basename(path);
    const language = languageFromPath(path);
    return { path, name, content, savedContent: content, language };
  }

  async function openFile(path) {
    if (!invoke) {
      showToast('Disponível no app Tauri.');
      return;
    }
    const existing = openFiles.find(f => f.path === path);
    if (existing) {
      setActiveFile(existing.path);
      return;
    }
    try {
      const res = await tauriInvoke('read_text_file', { path });
      const file = makeFileEntry(res.path || path, res.content || '');
      openFiles.push(file);
      setActiveFile(file.path);
      syncThemeWithFile(file);
      saveState();
    } catch (e) {
      showToast(String(e).replace(/^Error:\s*/,'') || 'Não foi possível abrir o arquivo.');
    }
  }

  function setActiveFile(path) {
    activeFilePath = path;
    renderTabs();
    renderEditor();
    renderTree();
    saveState();
  }

  function closeFile(path) {
    const idx = openFiles.findIndex(f => f.path === path);
    if (idx === -1) return;
    const file = openFiles[idx];
    if (isDirty(file)) {
      const ok = window.confirm(`O arquivo "${file.name}" tem alterações não salvas. Fechar mesmo assim?`);
      if (!ok) return;
    }
    openFiles.splice(idx, 1);
    if (activeFilePath === path) {
      const next = openFiles[idx] || openFiles[idx - 1] || null;
      activeFilePath = next ? next.path : null;
    }
    renderTabs();
    renderEditor();
    renderTree();
    saveState();
  }

  function renderTabs() {
    tabsEl.innerHTML = '';
    if (openFiles.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'tab is-active';
      empty.innerHTML = '<span class="tab-dot"></span><span class="tab-label">Bem-vindo</span>';
      tabsEl.appendChild(empty);
      return;
    }
    openFiles.forEach(file => {
      const tab = document.createElement('div');
      tab.className = 'tab' + (file.path === activeFilePath ? ' is-active' : '') + (isDirty(file) ? ' is-dirty' : '');
      tab.title = file.path;

      const dot = document.createElement('span');
      dot.className = 'tab-dot';

      const label = document.createElement('span');
      label.className = 'tab-label';
      label.textContent = file.name;

      const close = document.createElement('button');
      close.className = 'tab-close';
      close.type = 'button';
      close.textContent = '×';
      close.title = 'Fechar';
      close.addEventListener('click', (e) => {
        e.stopPropagation();
        closeFile(file.path);
      });

      tab.appendChild(dot);
      tab.appendChild(label);
      tab.appendChild(close);
      tab.addEventListener('click', () => setActiveFile(file.path));
      tabsEl.appendChild(tab);
    });
  }

  function renderGutter() {
    const value = editorEl.value || '';
    const lines = Math.max(1, value.split('\n').length);
    let html = '';
    for (let i = 1; i <= lines; i++) html += `<span>${i}</span>`;
    gutterEl.innerHTML = html;
  }

  function updateCursorPos() {
    const value = editorEl.value || '';
    const pos = editorEl.selectionStart || 0;
    const before = value.slice(0, pos);
    const lines = before.split('\n');
    const line = lines.length;
    const col = lines[lines.length - 1].length + 1;
    cursorPosEl.textContent = `Ln ${line}, Col ${col}`;
  }

  function renderBreadcrumbs(file) {
    breadcrumbsEl.innerHTML = '';
    if (!file) {
      breadcrumbsEl.innerHTML = '<span class="crumb muted">Nenhum arquivo aberto</span>';
      return;
    }
    const rel = relPath(file.path);
    const parts = rel.split('/').filter(Boolean);
    parts.forEach((part, i) => {
      if (i > 0) {
        const sep = document.createElement('span');
        sep.className = 'crumb-sep';
        sep.textContent = '/';
        breadcrumbsEl.appendChild(sep);
      }
      const crumb = document.createElement('span');
      crumb.className = 'crumb' + (i === parts.length - 1 ? '' : ' muted');
      crumb.textContent = part;
      breadcrumbsEl.appendChild(crumb);
    });
  }

  function renderEditor() {
    const file = getActiveFile();
    if (!file) {
      editorEl.value = '';
      editorEl.disabled = true;
      editorEl.placeholder = 'Abra um arquivo pelo explorador ou crie um novo...\n\nDica: use o terminal abaixo para rodar seus comandos (ruby, rails, python, g++, etc.).';
      renderGutter();
      renderBreadcrumbs(null);
      fileLangPillEl.textContent = 'plain';
      langBadgeTextEl.textContent = 'Texto';
      langHintEl.textContent = 'Abra um arquivo para começar.';
      statusFileEl.textContent = 'Nenhum arquivo';
      statusLangEl.textContent = 'plain text';
      setStatusDirty(false);
      updateCursorPos();
      return;
    }

    editorEl.disabled = false;
    editorEl.value = file.content;
    renderGutter();
    renderBreadcrumbs(file);
    const label = languageLabel(file.language);
    fileLangPillEl.textContent = file.language;
    langBadgeTextEl.textContent = label;
    langHintEl.textContent = langHint(file.language);
    statusFileEl.textContent = relPath(file.path);
    statusLangEl.textContent = label.toLowerCase();
    setStatusDirty(isDirty(file));
    updateCursorPos();
  }

  async function saveActiveFile() {
    const file = getActiveFile();
    if (!file) { showToast('Nenhum arquivo aberto.'); return; }
    if (!invoke) { showToast('Salvar disponível no app Tauri.'); return; }
    try {
      file.content = editorEl.value;
      await tauriInvoke('write_text_file', { path: file.path, content: file.content });
      file.savedContent = file.content;
      setStatusDirty(false);
      renderTabs();
      showToast('Arquivo salvo');
      saveState();
    } catch (e) {
      showToast('Erro ao salvar: ' + String(e));
    }
  }

  async function createNewFile() {
    if (!invoke) { showToast('Disponível no app Tauri.'); return; }
    const name = window.prompt('Nome do novo arquivo (ex: main.py, app.rb, main.cpp):');
    if (!name) return;
    const clean = name.trim().replace(/\\/g, '/');
    if (!clean) return;
    const base = workspacePath || '.';
    const path = base.replace(/\/$/, '') + '/' + clean.replace(/^\//, '');
    try {
      await tauriInvoke('create_file', { path });
      await refreshTree();
      await openFile(path);
      showToast('Arquivo criado');
    } catch (e) {
      showToast('Não foi possível criar: ' + String(e));
    }
  }
  // -------------------------
  // Terminal
  // -------------------------
  function appendTerminal(text, cls) {
    const span = document.createElement('span');
    if (cls) span.className = cls;
    span.textContent = text;
    terminalOutputEl.appendChild(span);
    terminalOutputEl.scrollTop = terminalOutputEl.scrollHeight;
  }

  function appendTerminalHtmlSafe(text) {
    // Terminal recebe ANSI em alguns casos; para manter simples, removemos sequências comuns.
    const cleaned = String(text).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
    appendTerminal(cleaned);
  }

  function clearTerminal() {
    terminalOutputEl.innerHTML = '';
  }

  async function startTerminal() {
    if (!invoke) {
      appendTerminal('Terminal disponível ao rodar no Tauri.\n', 'term-dim');
      appendTerminal('Dica: você ainda pode usar a interface para editar arquivos no modo app.\n', 'term-dim');
      return;
    }
    clearTerminal();
    appendTerminal('Iniciando terminal...', 'term-dim');
    appendTerminal('\n');
    try {
      await tauriInvoke('terminal_start', {
        cwd: workspacePath || null,
        cols: 100,
        rows: 24
      });
      terminalReady = true;
      clearTerminal();
      appendTerminal('CoffCode terminal pronto. ', 'term-accent');
      appendTerminal('Use Ruby, Python, C++/g++ à vontade.\n\n', 'term-dim');
      fitTerminal();
    } catch (e) {
      terminalReady = false;
      appendTerminal('\nFalha ao iniciar terminal: ' + String(e) + '\n', 'term-error');
      appendTerminal('Verifique se o app tem permissão para abrir PTY no sistema.\n', 'term-dim');
    }
  }

  async function fitTerminal() {
    if (!invoke || !terminalReady) return;
    // cálculo aproximado com base no tamanho do container
    const style = window.getComputedStyle(terminalOutputEl);
    const fontSize = parseFloat(style.fontSize) || 13;
    const lineHeight = fontSize * 1.65;
    const charWidth = fontSize * 0.6;
    const paddingX = 32;
    const paddingY = 28;
    const cols = Math.max(40, Math.floor((terminalOutputEl.clientWidth - paddingX) / charWidth));
    const rows = Math.max(10, Math.floor((terminalOutputEl.clientHeight - paddingY) / lineHeight));
    try {
      await tauriInvoke('terminal_resize', { cols, rows });
    } catch (e) {
      // ignore
    }
  }

  async function sendTerminalInput(text) {
    if (!invoke) {
      appendTerminal(`$ ${text}\n`, 'term-dim');
      appendTerminal('Terminal indisponível no modo navegador.\n', 'term-error');
      return;
    }
    if (!terminalReady) {
      await startTerminal();
      if (!terminalReady) return;
    }
    try {
      await tauriInvoke('terminal_write', { data: text + '\n' });
    } catch (e) {
      appendTerminal('\nErro ao enviar comando: ' + String(e) + '\n', 'term-error');
    }
  }

  async function sendRawTerminalInput(data) {
    if (!invoke || !terminalReady) return;
    try {
      await tauriInvoke('terminal_write', { data });
    } catch (e) {
      // ignore
    }
  }

  async function restartTerminal() {
    if (!invoke) { showToast('Disponível no app Tauri.'); return; }
    try { await tauriInvoke('terminal_kill'); } catch (e) {}
    terminalReady = false;
    await startTerminal();
  }

  // -------------------------
  // Execução rápida
  // -------------------------
  function commandForFile(file) {
    if (!file) return '';
    const rel = relPath(file.path);
    const quoted = rel.includes(' ') ? `"${rel}"` : rel;
    const base = basename(file.path);
    const baseNoExt = base.replace(/\.[^.]+$/, '');
    switch (file.language) {
      case 'python': return `python3 ${quoted}`;
      case 'ruby': return `ruby ${quoted}`;
      case 'cpp': return `g++ ${quoted} -o ${baseNoExt} && ./${baseNoExt}`;
      case 'c': return `gcc ${quoted} -o ${baseNoExt} && ./${baseNoExt}`;
      case 'javascript': return `node ${quoted}`;
      case 'shell': return `bash ${quoted}`;
      default: return '';
    }
  }

  async function runActiveFile() {
    const file = getActiveFile();
    if (!file) { showToast('Abra um arquivo para rodar.'); return; }
    if (isDirty(file)) {
      await saveActiveFile();
    }
    const cmd = commandForFile(file);
    if (!cmd) {
      showToast('Sem comando automático para este tipo de arquivo. Use o terminal.');
      terminalInputEl.focus();
      return;
    }
    terminalInputEl.value = cmd;
    await sendTerminalInput(cmd);
    terminalInputEl.value = '';
  }
  // -------------------------
  // Eventos
  // -------------------------
  function bindEvents() {
    // Mode/theme
    document.querySelectorAll('.mini-pill[data-mode]').forEach(btn => {
      btn.addEventListener('click', () => setMode(btn.dataset.mode));
    });
    document.querySelectorAll('.theme-dot-btn[data-theme]').forEach(btn => {
      btn.addEventListener('click', () => setTheme(btn.dataset.theme));
    });

    // File actions
    btnRefreshTree.addEventListener('click', refreshTree);
    btnNewFile.addEventListener('click', createNewFile);
    btnSave.addEventListener('click', saveActiveFile);
    btnRun.addEventListener('click', runActiveFile);

    // Editor
    editorEl.addEventListener('input', () => {
      const file = getActiveFile();
      if (!file) return;
      file.content = editorEl.value;
      setStatusDirty(isDirty(file));
      renderTabs();
      renderGutter();
      updateCursorPos();
    });
    editorEl.addEventListener('click', updateCursorPos);
    editorEl.addEventListener('keyup', updateCursorPos);
    editorEl.addEventListener('scroll', () => {
      gutterEl.scrollTop = editorEl.scrollTop;
    });
    editorEl.addEventListener('keydown', (e) => {
      // Tab inserts spaces
      if (e.key === 'Tab') {
        e.preventDefault();
        const start = editorEl.selectionStart;
        const end = editorEl.selectionEnd;
        const val = editorEl.value;
        editorEl.value = val.substring(0, start) + '  ' + val.substring(end);
        editorEl.selectionStart = editorEl.selectionEnd = start + 2;
        editorEl.dispatchEvent(new Event('input'));
      }
      // Ctrl/Cmd+S
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        saveActiveFile();
      }
      // Ctrl/Cmd+Enter run
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        runActiveFile();
      }
    });

    // Terminal
    btnTerminalSend.addEventListener('click', async () => {
      const value = terminalInputEl.value;
      if (!value.trim()) return;
      await sendTerminalInput(value);
      terminalInputEl.value = '';
      terminalInputEl.focus();
    });
    terminalInputEl.addEventListener('keydown', async (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const value = terminalInputEl.value;
        if (!value.trim()) return;
        await sendTerminalInput(value);
        terminalInputEl.value = '';
      }
      // Ctrl+C envia interrupt
      if (e.ctrlKey && e.key.toLowerCase() === 'c' && terminalInputEl.value === '') {
        e.preventDefault();
        sendRawTerminalInput('\x03');
      }
    });

    // Clique no output foca input (experiência simples)
    terminalOutputEl.addEventListener('click', () => terminalInputEl.focus());

    btnClearTerminal.addEventListener('click', clearTerminal);
    btnRestartTerminal.addEventListener('click', restartTerminal);

    document.querySelectorAll('.preset-btn[data-cmd]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const cmd = btn.dataset.cmd;
        terminalInputEl.value = cmd;
        await sendTerminalInput(cmd);
        terminalInputEl.value = '';
        terminalInputEl.focus();
      });
    });

    window.addEventListener('resize', () => {
      clearTimeout(bindEvents._resizeT);
      bindEvents._resizeT = setTimeout(fitTerminal, 120);
    });

    // Global shortcuts
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        // handled in editor too, but prevent browser save
        e.preventDefault();
      }
    });
  }

  async function setupTauriListeners() {
    if (!listen) return;
    await listen('terminal-data', (event) => {
      appendTerminalHtmlSafe(event.payload || '');
    });
    await listen('terminal-exit', () => {
      terminalReady = false;
      appendTerminal('\n[processo do terminal terminou]\n', 'term-dim');
    });
  }
  // -------------------------
  // Init
  // -------------------------
  async function restoreOpenFiles() {
    const state = loadState();
    if (state.mode) setMode(state.mode);
    if (state.theme) setTheme(state.theme);

    if (!invoke) return;

    // Abre arquivos anteriores (melhor esforço)
    const files = Array.isArray(state.openFiles) ? state.openFiles : [];
    for (const item of files) {
      if (item && item.path) {
        try {
          const res = await tauriInvoke('read_text_file', { path: item.path });
          openFiles.push(makeFileEntry(res.path || item.path, res.content || ''));
        } catch (e) {
          // ignora arquivo que não existe mais
        }
      }
    }

    if (state.activeFilePath && openFiles.some(f => f.path === state.activeFilePath)) {
      activeFilePath = state.activeFilePath;
    } else if (openFiles.length > 0) {
      activeFilePath = openFiles[0].path;
    }
  }

  async function init() {
    bindEvents();

    // Estado visual inicial
    const state = loadState();
    setMode(state.mode || 'dark');
    setTheme(state.theme || 'green');

    await loadWorkspace();
    await restoreOpenFiles();

    // Se nenhum arquivo foi restaurado, tenta abrir algo útil
    if (invoke && openFiles.length === 0 && tree.length > 0) {
      const firstFile = tree.find(n => !n.is_dir);
      if (firstFile) {
        await openFile(firstFile.path);
      }
    }

    renderTabs();
    renderEditor();

    await setupTauriListeners();
    await startTerminal();

    // Se arquivo ativo define linguagem, sugere tema (só se usuário não tinha salvo tema? mantemos salvo)
    // Mas aplicamos sugestão inicial se não houver preferência explícita.
    const saved = loadState();
    if (!saved.theme) {
      const f = getActiveFile();
      if (f) syncThemeWithFile(f);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();
