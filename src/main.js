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
  let modalContext = null; // 'create-project' | 'open-project' | 'create-file' | 'open-file'
  let selectedKind = 'ruby';
  let homeDir = '';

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

  // Welcome / modal / menu
  const welcomeOverlay = document.getElementById('welcome-overlay');
  const btnWelcomeClose = document.getElementById('btn-welcome-close');
  const welcomeNewProject = document.getElementById('welcome-new-project');
  const welcomeOpenProject = document.getElementById('welcome-open-project');
  const welcomeNewFile = document.getElementById('welcome-new-file');
  const welcomeOpenFile = document.getElementById('welcome-open-file');

  const modalOverlay = document.getElementById('modal-overlay');
  const modalTitle = document.getElementById('modal-title');
  const modalSub = document.getElementById('modal-sub');
  const modalKicker = document.getElementById('modal-kicker');
  const modalClose = document.getElementById('modal-close');
  const modalCancel = document.getElementById('modal-cancel');
  const modalConfirm = document.getElementById('modal-confirm');
  const modalStatus = document.getElementById('modal-status');
  const fieldKind = document.getElementById('field-kind');
  const fieldName = document.getElementById('field-name');
  const fieldLocation = document.getElementById('field-location');
  const fieldPath = document.getElementById('field-path');
  const modalName = document.getElementById('modal-name');
  const modalLocation = document.getElementById('modal-location');
  const modalPath = document.getElementById('modal-path');
  const labelName = document.getElementById('label-name');
  const labelLocation = document.getElementById('label-location');
  const labelPath = document.getElementById('label-path');
  const kindChoices = document.getElementById('kind-choices');
  const modalHelp = document.getElementById('modal-help');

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

  async function openWorkspacePath(path) {
    if (!invoke) {
      showToast('Disponível no app Tauri.');
      return;
    }
    const resolved = await tauriInvoke('path_exists', { path }).catch(() => true);
    // path_exists returns bool; if false we still try to open to show error
    if (resolved === false) {
      throw new Error('Caminho não encontrado: ' + path);
    }
    workspacePath = path;
    const name = basename(workspacePath) || 'projeto';
    workspaceNameEl.textContent = name;
    workspacePathEl.textContent = workspacePath;
    terminalCwdEl.textContent = workspacePath;
    statusProjectEl.textContent = name;
    document.title = `CoffCode — ${name}`;
    expandedDirs.clear();
    expandedDirs.add(workspacePath);
    await refreshTree();
    // Reinicia terminal no novo diretório
    if (invoke) {
      await restartTerminal();
    }
    saveState();
  }

  async function loadWorkspace() {
    if (!invoke) {
      workspacePath = '(modo navegador)';
      workspaceNameEl.textContent = 'CoffCode (preview)';
      workspacePathEl.textContent = 'Abra via Tauri para usar arquivos e terminal';
      terminalCwdEl.textContent = '~';
      statusProjectEl.textContent = 'Preview';
      renderTreeMessage('Execute no app Tauri para acessar o sistema de arquivos.');
      return { loaded: false };
    }

    // Não abre pasta automaticamente ao iniciar.
    // Só carrega workspace quando o usuário abrir/criar projeto/pasta.
    workspacePath = '';
    workspaceNameEl.textContent = 'Nenhum projeto aberto';
    workspacePathEl.textContent = 'Abra um projeto para começar';
    terminalCwdEl.textContent = '~';
    statusProjectEl.textContent = 'Sem projeto';
    document.title = 'CoffCode';
    renderTreeMessage('Nenhum projeto aberto. Use a tela inicial para criar ou abrir um projeto.');
    return { loaded: false };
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
    if (!workspacePath || workspacePath === '(modo navegador)') {
      renderTreeMessage('Nenhum projeto aberto. Use a tela inicial para criar ou abrir um projeto.');
      return;
    }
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
  // Welcome / Modal / Menu
  // -------------------------
  function showWelcome(show) {
    welcomeOverlay.classList.toggle('hidden', !show);
  }

  function closeAllMenus() {
    document.querySelectorAll('.menu-dropdown').forEach(el => el.classList.remove('show'));
    document.querySelectorAll('.menu-item').forEach(el => {
      el.classList.remove('is-open');
      el.setAttribute('aria-expanded', 'false');
    });
  }

  function openMenu(menuId, btnId) {
    const menu = document.getElementById(menuId);
    const btn = document.getElementById(btnId);
    const isOpen = menu.classList.contains('show');
    closeAllMenus();
    if (!isOpen) {
      menu.classList.add('show');
      btn.classList.add('is-open');
      btn.setAttribute('aria-expanded', 'true');
    }
  }

  function setModalStatus(msg, type) {
    if (!msg) {
      modalStatus.style.display = 'none';
      modalStatus.textContent = '';
      modalStatus.className = 'modal-status';
      return;
    }
    modalStatus.style.display = 'block';
    modalStatus.textContent = msg;
    modalStatus.className = 'modal-status' + (type ? ' is-' + type : '');
  }

  function setKind(kind) {
    selectedKind = kind;
    kindChoices.querySelectorAll('.choice-card[data-kind]').forEach(btn => {
      btn.classList.toggle('is-active', btn.dataset.kind === kind);
    });
  }

  function updateKindVisibility() {
    const showKind = modalContext === 'create-project' || modalContext === 'create-file';
    fieldKind.style.display = showKind ? 'block' : 'none';
    // rails option only for project creation
    kindChoices.querySelectorAll('[data-kind="rails"]').forEach(el => {
      el.style.display = (modalContext === 'create-project') ? 'block' : 'none';
    });
    if (modalContext === 'create-file' && selectedKind === 'rails') setKind('ruby');
  }

  function openModal(context) {
    modalContext = context;
    setModalStatus('', null);
    modalConfirm.disabled = false;
    modalConfirm.textContent = 'Confirmar';

    updateKindVisibility();

    if (context === 'create-project') {
      modalKicker.textContent = 'Novo projeto';
      modalTitle.textContent = 'Criar projeto';
      modalSub.textContent = 'Escolha a linguagem, o nome e onde o projeto será criado.';
      labelName.textContent = 'Nome do projeto';
      modalName.placeholder = 'meu_projeto';
      modalName.value = '';
      fieldName.style.display = 'block';
      fieldLocation.style.display = 'block';
      fieldPath.style.display = 'none';
      labelLocation.textContent = 'Pasta onde criar';
      modalLocation.value = (workspacePath && workspacePath !== '(modo navegador)') ? dirname(workspacePath) : (homeDir || '');
      modalHelp.textContent = 'O CoffCode vai criar a pasta do projeto automaticamente.';
      setKind(selectedKind || 'ruby');
      modalConfirm.textContent = 'Criar projeto';
    } else if (context === 'open-project') {
      modalKicker.textContent = 'Abrir';
      modalTitle.textContent = 'Abrir projeto';
      modalSub.textContent = 'Informe o caminho da pasta do projeto.';
      fieldName.style.display = 'none';
      fieldLocation.style.display = 'none';
      fieldPath.style.display = 'block';
      labelPath.textContent = 'Caminho da pasta';
      modalPath.placeholder = '/home/usuario/meu-projeto';
      modalPath.value = '';
      modalConfirm.textContent = 'Abrir pasta';
    } else if (context === 'create-file') {
      modalKicker.textContent = 'Novo arquivo';
      modalTitle.textContent = 'Criar arquivo';
      modalSub.textContent = 'Escolha o tipo, o nome e o local do arquivo.';
      labelName.textContent = 'Nome do arquivo';
      modalName.placeholder = 'main';
      modalName.value = '';
      fieldName.style.display = 'block';
      fieldLocation.style.display = 'block';
      fieldPath.style.display = 'none';
      labelLocation.textContent = 'Pasta do arquivo';
      modalLocation.value = workspacePath && workspacePath !== '(modo navegador)' ? workspacePath : (homeDir || '');
      modalHelp.textContent = 'A extensão será adicionada automaticamente se você não informar.';
      if (selectedKind === 'rails') setKind('ruby');
      modalConfirm.textContent = 'Criar arquivo';
    } else if (context === 'open-file') {
      modalKicker.textContent = 'Abrir';
      modalTitle.textContent = 'Abrir arquivo';
      modalSub.textContent = 'Informe o caminho do arquivo para abrir no editor.';
      fieldName.style.display = 'none';
      fieldLocation.style.display = 'none';
      fieldPath.style.display = 'block';
      labelPath.textContent = 'Caminho do arquivo';
      modalPath.placeholder = '/home/usuario/projeto/main.py';
      modalPath.value = '';
      modalConfirm.textContent = 'Abrir arquivo';
    }

    modalOverlay.style.display = 'flex';
    setTimeout(() => {
      const focusEl = (context === 'open-project' || context === 'open-file') ? modalPath : modalName;
      if (focusEl && focusEl.offsetParent !== null) focusEl.focus();
    }, 30);
  }

  function closeModal() {
    modalOverlay.style.display = 'none';
    modalContext = null;
    setModalStatus('', null);
    modalConfirm.disabled = false;
  }

  async function handleModalConfirm() {
    if (!invoke) {
      setModalStatus('Esta ação está disponível no app desktop (Tauri).', 'error');
      return;
    }
    try {
      modalConfirm.disabled = true;
      setModalStatus('Processando...', null);

      if (modalContext === 'create-project') {
        const name = modalName.value.trim();
        const parent = modalLocation.value.trim();
        if (!name) throw new Error('Informe o nome do projeto.');
        if (!parent) throw new Error('Informe a pasta onde criar o projeto.');
        setModalStatus('Criando projeto... isso pode levar alguns segundos.', null);
        const res = await tauriInvoke('scaffold_project', { kind: selectedKind, name, parentDir: parent });
        await openWorkspacePath(res.project_path);
        if (res.command_output && res.command_output.trim()) {
          appendTerminal(`[scaffold] ${res.command_output.trim()}\n\n`, 'term-dim');
        }
        if (res.main_file) {
          await openFile(res.main_file);
        } else {
          await refreshTree();
        }
        closeModal();
        showWelcome(false);
        showToast('Projeto criado com sucesso');
        return;
      }

      if (modalContext === 'open-project') {
        const pth = modalPath.value.trim();
        if (!pth) throw new Error('Informe o caminho da pasta.');
        await openWorkspacePath(pth);
        closeModal();
        showWelcome(false);
        showToast('Projeto aberto');
        return;
      }

      if (modalContext === 'create-file') {
        const name = modalName.value.trim();
        const dir = modalLocation.value.trim();
        if (!name) throw new Error('Informe o nome do arquivo.');
        if (!dir) throw new Error('Informe a pasta do arquivo.');
        const filePath = await tauriInvoke('scaffold_file', { kind: selectedKind, name, dir });
        // se a pasta do arquivo está dentro do workspace, só atualiza; senão abre a pasta do arquivo como workspace
        if (!workspacePath || workspacePath === '(modo navegador)') {
          await openWorkspacePath(dir);
        } else {
          await refreshTree();
        }
        await openFile(filePath);
        closeModal();
        showWelcome(false);
        showToast('Arquivo criado');
        return;
      }

      if (modalContext === 'open-file') {
        const pth = modalPath.value.trim();
        if (!pth) throw new Error('Informe o caminho do arquivo.');
        // abre o diretório pai como workspace para dar contexto
        const parent = dirname(pth);
        if (!workspacePath || workspacePath === '(modo navegador)') {
          await openWorkspacePath(parent);
        } else {
          // se arquivo está fora do workspace, muda o workspace para o pai
          const normWs = workspacePath.replace(/\\/g,'/').replace(/\/$/,'');
          const normP = pth.replace(/\\/g,'/');
          if (!normP.startsWith(normWs + '/')) {
            await openWorkspacePath(parent);
          }
        }
        await openFile(pth);
        closeModal();
        showWelcome(false);
        showToast('Arquivo aberto');
        return;
      }
    } catch (e) {
      const msg = String(e).replace(/^Error:\s*/,'');
      setModalStatus(msg, 'error');
      appendTerminal(`\n[erro] ${msg}\n`, 'term-error');
    } finally {
      modalConfirm.disabled = false;
      if (modalContext === 'create-project') modalConfirm.textContent = 'Criar projeto';
      else if (modalContext === 'open-project') modalConfirm.textContent = 'Abrir pasta';
      else if (modalContext === 'create-file') modalConfirm.textContent = 'Criar arquivo';
      else if (modalContext === 'open-file') modalConfirm.textContent = 'Abrir arquivo';
      else modalConfirm.textContent = 'Confirmar';
    }
  }

  function setupMenuActions() {
    const pairs = [
      ['menu-file-btn', 'menu-file-dropdown'],
      ['menu-edit-btn', 'menu-edit-dropdown'],
      ['menu-view-btn', 'menu-view-dropdown'],
      ['menu-terminal-btn', 'menu-terminal-dropdown'],
      ['menu-help-btn', 'menu-help-dropdown'],
    ];
    pairs.forEach(([btnId, menuId]) => {
      const btn = document.getElementById(btnId);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openMenu(menuId, btnId);
      });
    });
    document.addEventListener('click', () => closeAllMenus());

    document.getElementById('menu-new-file').addEventListener('click', () => { closeAllMenus(); openModal('create-file'); });
    document.getElementById('menu-new-project').addEventListener('click', () => { closeAllMenus(); openModal('create-project'); });
    document.getElementById('menu-open-file').addEventListener('click', () => { closeAllMenus(); openModal('open-file'); });
    document.getElementById('menu-open-project').addEventListener('click', () => { closeAllMenus(); openModal('open-project'); });
    document.getElementById('menu-save').addEventListener('click', () => { closeAllMenus(); saveActiveFile(); });
    document.getElementById('menu-close-tab').addEventListener('click', () => { closeAllMenus(); const f = getActiveFile(); if (f) closeFile(f.path); });
    document.getElementById('menu-welcome').addEventListener('click', () => { closeAllMenus(); showWelcome(true); });

    document.getElementById('menu-select-all').addEventListener('click', () => { closeAllMenus(); editorEl.focus(); editorEl.select(); });
    document.getElementById('menu-toggle-theme').addEventListener('click', () => { closeAllMenus(); setMode(activeMode === 'dark' ? 'light' : 'dark'); });
    document.getElementById('menu-focus-terminal').addEventListener('click', () => { closeAllMenus(); terminalInputEl.focus(); });
    document.getElementById('menu-terminal-new').addEventListener('click', () => { closeAllMenus(); restartTerminal(); });
    document.getElementById('menu-terminal-clear').addEventListener('click', () => { closeAllMenus(); clearTerminal(); });
    document.getElementById('menu-about').addEventListener('click', () => { closeAllMenus(); showToast('CoffCode • editor cozy para Ruby, Python e C++'); });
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
    appendTerminal('Iniciando terminal do sistema...', 'term-dim');
    appendTerminal('\n');
    try {
      const cwd = (workspacePath && workspacePath !== '(modo navegador)') ? workspacePath : null;
      const shell = await tauriInvoke('terminal_start', {
        cwd,
        cols: 100,
        rows: 24
      });
      terminalReady = true;
      clearTerminal();
      appendTerminal('Terminal do sistema conectado', 'term-accent');
      appendTerminal(shell ? ` (${shell})` : '', 'term-dim');
      appendTerminal('\n', 'term-dim');
      appendTerminal('Pronto para usar Ruby, Python, C++ e comandos do seu ambiente.\n\n', 'term-dim');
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
    setupMenuActions();

    // Welcome
    btnWelcomeClose.addEventListener('click', () => showWelcome(false));
    welcomeNewProject.addEventListener('click', () => openModal('create-project'));
    welcomeOpenProject.addEventListener('click', () => openModal('open-project'));
    welcomeNewFile.addEventListener('click', () => openModal('create-file'));
    welcomeOpenFile.addEventListener('click', () => openModal('open-file'));

    // Modal
    modalClose.addEventListener('click', closeModal);
    modalCancel.addEventListener('click', closeModal);
    modalConfirm.addEventListener('click', handleModalConfirm);
    modalOverlay.addEventListener('click', (e) => { if (e.target === modalOverlay) closeModal(); });
    kindChoices.addEventListener('click', (e) => {
      const btn = e.target.closest('.choice-card[data-kind]');
      if (!btn) return;
      setKind(btn.dataset.kind);
      // ajuda visual: tema sugerido pelo tipo
      const t = { ruby: 'red', rails: 'red', python: 'purple', cpp: 'blue' }[btn.dataset.kind];
      if (t) setTheme(t);
    });

    // Mode/theme
    document.querySelectorAll('.mini-pill[data-mode]').forEach(btn => {
      btn.addEventListener('click', () => setMode(btn.dataset.mode));
    });
    document.querySelectorAll('.theme-dot-btn[data-theme]').forEach(btn => {
      btn.addEventListener('click', () => setTheme(btn.dataset.theme));
    });

    // File actions
    btnRefreshTree.addEventListener('click', refreshTree);
    btnNewFile.addEventListener('click', () => openModal('create-file'));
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
      const key = (e.key || '').toLowerCase();
      if ((e.ctrlKey || e.metaKey) && key === 's') {
        e.preventDefault();
        saveActiveFile();
      }
      if ((e.ctrlKey || e.metaKey) && key === 'o') {
        e.preventDefault();
        openModal('open-file');
      }
      if ((e.ctrlKey || e.metaKey) && key === 'n') {
        e.preventDefault();
        openModal('create-file');
      }
      if ((e.ctrlKey || e.metaKey) && key === 'k') {
        e.preventDefault();
        openModal('open-project');
      }
      if (key === 'escape') {
        if (modalOverlay.style.display !== 'none') closeModal();
        closeAllMenus();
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

    if (!invoke) return { restored: false };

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
    return { restored: openFiles.length > 0, lastWorkspace: state.lastWorkspace || null };
  }

  async function init() {
    bindEvents();

    // Estado visual inicial
    const state = loadState();
    setMode(state.mode || 'dark');
    setTheme(state.theme || 'green');
    setKind('ruby');

    if (invoke) {
      try { homeDir = await tauriInvoke('get_home_dir'); } catch (e) { homeDir = ''; }
    }

    await loadWorkspace();
    // Não restaura arquivos automaticamente: a tela inicial decide o fluxo.
    openFiles = [];
    activeFilePath = null;
    renderTabs();
    renderEditor();

    await setupTauriListeners();
    // Terminal inicia no HOME (ou cwd do app) sem forçar projeto
    await startTerminal();

    // Tela inicial ao iniciar
    showWelcome(true);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();
