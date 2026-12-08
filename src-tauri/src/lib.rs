use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use serde::Serialize;
use std::{
    fs,
    io::{Read, Write},
    path::PathBuf,
    sync::{Arc, Mutex},
    thread,
};
use tauri::{Emitter, State};

struct TerminalState {
    writer: Arc<Mutex<Option<Box<dyn Write + Send>>>>,
    master: Arc<Mutex<Option<Box<dyn portable_pty::MasterPty + Send>>>>,
    child: Arc<Mutex<Option<Box<dyn portable_pty::Child + Send>>>>,
}

impl Default for TerminalState {
    fn default() -> Self {
        Self {
            writer: Arc::new(Mutex::new(None)),
            master: Arc::new(Mutex::new(None)),
            child: Arc::new(Mutex::new(None)),
        }
    }
}

#[derive(Serialize, Clone)]
struct FsEntry {
    name: String,
    path: String,
    is_dir: bool,
}

#[derive(Serialize)]
struct OpenFileResult {
    path: String,
    content: String,
}

fn normalize_path(path: &str) -> Result<PathBuf, String> {
    let expanded = if path.starts_with("~/") {
        if let Ok(home) = std::env::var("HOME") {
            format!("{}{}", home, &path[1..])
        } else {
            path.to_string()
        }
    } else {
        path.to_string()
    };
    let p = PathBuf::from(expanded);
    if p.is_absolute() {
        Ok(p)
    } else {
        std::env::current_dir()
            .map(|cwd| cwd.join(p))
            .map_err(|e| format!("Falha ao resolver diretório atual: {e}"))
    }
}

#[derive(Serialize)]
struct CommandResult {
    ok: bool,
    code: i32,
    stdout: String,
    stderr: String,
    output: String,
}

#[tauri::command]
fn get_launch_cwd() -> Result<String, String> {
    // Permite que o launcher "coff ." informe o diretório alvo
    if let Ok(p) = std::env::var("COFFCODE_OPEN_PATH") {
        if !p.trim().is_empty() {
            let resolved = normalize_path(&p)?;
            return Ok(resolved.to_string_lossy().to_string());
        }
    }
    // Também aceita argumento simples: coffcode /path
    let args: Vec<String> = std::env::args().collect();
    if args.len() > 1 {
        let candidate = args[1].clone();
        if !candidate.starts_with('-') {
            if let Ok(resolved) = normalize_path(&candidate) {
                return Ok(resolved.to_string_lossy().to_string());
            }
        }
    }
    let cwd = std::env::current_dir().map_err(|e| e.to_string())?;
    Ok(cwd.to_string_lossy().to_string())
}

#[tauri::command]
fn list_dir(path: String) -> Result<Vec<FsEntry>, String> {
    let dir = normalize_path(&path)?;
    if !dir.exists() {
        return Err(format!("Caminho não existe: {}", dir.display()));
    }
    if !dir.is_dir() {
        return Err(format!("Não é uma pasta: {}", dir.display()));
    }

    let mut entries: Vec<FsEntry> = Vec::new();
    let read = fs::read_dir(&dir).map_err(|e| e.to_string())?;
    for item in read {
        let item = item.map_err(|e| e.to_string())?;
        let p = item.path();
        let name = item.file_name().to_string_lossy().to_string();
        if name == ".git" || name == "node_modules" || name == "target" || name == ".DS_Store" {
            continue;
        }
        let meta = item.metadata().map_err(|e| e.to_string())?;
        entries.push(FsEntry {
            name,
            path: p.to_string_lossy().to_string(),
            is_dir: meta.is_dir(),
        });
    }

    entries.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });

    Ok(entries)
}

#[tauri::command]
fn read_text_file(path: String) -> Result<OpenFileResult, String> {
    let p = normalize_path(&path)?;
    let meta = fs::metadata(&p).map_err(|e| e.to_string())?;
    if meta.is_dir() {
        return Err("O caminho é uma pasta".to_string());
    }
    if meta.len() > 2_000_000 {
        return Err("Arquivo muito grande para abrir no editor (limite 2MB)".to_string());
    }
    let bytes = fs::read(&p).map_err(|e| e.to_string())?;
    // Evita abrir binários no editor
    if bytes.iter().take(8000).any(|b| *b == 0) {
        return Err("Arquivo binário não suportado no editor".to_string());
    }
    let content = String::from_utf8_lossy(&bytes).to_string();
    Ok(OpenFileResult {
        path: p.to_string_lossy().to_string(),
        content,
    })
}

#[tauri::command]
fn write_text_file(path: String, content: String) -> Result<(), String> {
    let p = normalize_path(&path)?;
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(&p, content).map_err(|e| e.to_string())
}

#[tauri::command]
fn create_file(path: String) -> Result<(), String> {
    let p = normalize_path(&path)?;
    if p.exists() {
        return Err("Arquivo já existe".to_string());
    }
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(&p, "").map_err(|e| e.to_string())
}

#[tauri::command]
fn create_dir(path: String) -> Result<(), String> {
    let p = normalize_path(&path)?;
    fs::create_dir_all(&p).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_home_dir() -> Result<String, String> {
    std::env::var("HOME").map_err(|_| "Não foi possível obter o diretório HOME".to_string())
}

#[tauri::command]
fn path_exists(path: String) -> Result<bool, String> {
    let p = normalize_path(&path)?;
    Ok(p.exists())
}

#[tauri::command]
fn exec_command(cwd: Option<String>, program: String, args: Vec<String>) -> Result<CommandResult, String> {
    let mut cmd = std::process::Command::new(&program);
    if let Some(cwd) = cwd {
        let dir = normalize_path(&cwd)?;
        cmd.current_dir(dir);
    }
    cmd.args(&args);
    let output = cmd.output().map_err(|e| format!("Falha ao executar '{}': {}", program, e))?;
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    let code = output.status.code().unwrap_or(-1);
    let mut combined = String::new();
    if !stdout.trim().is_empty() { combined.push_str(&stdout); }
    if !stderr.trim().is_empty() {
        if !combined.is_empty() { combined.push_str("\n"); }
        combined.push_str(&stderr);
    }
    Ok(CommandResult { ok: output.status.success(), code, stdout, stderr, output: combined })
}

fn default_shell() -> String {
    std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".to_string())
}

fn shell_command_args(script: &str) -> Vec<String> {
    let shell = default_shell();
    let name = std::path::Path::new(&shell)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    // fish usa -c, bash/zsh/sh usam -lc para carregar contexto de login
    if name == "fish" {
        vec!["-c".to_string(), script.to_string()]
    } else {
        vec!["-lc".to_string(), script.to_string()]
    }
}

fn run_shell(cwd: Option<String>, script: &str) -> Result<CommandResult, String> {
    let shell = default_shell();
    exec_command(cwd, shell, shell_command_args(script))
}

#[derive(Serialize)]
struct ScaffoldResult {
    project_path: String,
    main_file: Option<String>,
    command_output: String,
}

#[tauri::command]
fn scaffold_project(kind: String, name: String, parent_dir: String) -> Result<ScaffoldResult, String> {
    let safe_name = name.trim();
    if safe_name.is_empty() { return Err("Nome do projeto é obrigatório".to_string()); }
    if safe_name.contains('/') || safe_name.contains('\\') { return Err("Nome do projeto inválido".to_string()); }

    let parent = normalize_path(&parent_dir)?;
    fs::create_dir_all(&parent).map_err(|e| e.to_string())?;
    let project_path = parent.join(safe_name);
    if project_path.exists() { return Err("Já existe uma pasta com esse nome".to_string()); }

    let command_output: String;
    let mut main_file: Option<String> = None;

    match kind.as_str() {
        "rails" => {
            let script = format!("rails new {}", shell_escape(safe_name));
            let res = run_shell(Some(parent.to_string_lossy().to_string()), &script)?;
            command_output = res.output.clone();
            if !res.ok { return Err(format!("Falha ao criar projeto Rails: {}", res.output.trim())); }
            let mf = project_path.join("app").join("controllers").join("application_controller.rb");
            if mf.exists() { main_file = Some(mf.to_string_lossy().to_string()); }
            else {
                let readme = project_path.join("README.md");
                if readme.exists() { main_file = Some(readme.to_string_lossy().to_string()); }
            }
        }
        "ruby" => {
            let script = format!("mkdir -p {}", shell_escape(safe_name));
            let res = run_shell(Some(parent.to_string_lossy().to_string()), &script)?;
            command_output = res.output.clone();
            if !res.ok { return Err(format!("Falha ao criar projeto Ruby: {}", res.output.trim())); }
            fs::create_dir_all(project_path.join("lib")).map_err(|e| e.to_string())?;
            let main = project_path.join("main.rb");
            fs::write(&main, "puts \"Olá, Ruby!\"\n").map_err(|e| e.to_string())?;
            let gemfile = project_path.join("Gemfile");
            fs::write(&gemfile, "source \"https://rubygems.org\"\n\n# gem \"rails\"\n").map_err(|e| e.to_string())?;
            main_file = Some(main.to_string_lossy().to_string());
        }
        "python" => {
            let script = format!("mkdir -p {}", shell_escape(safe_name));
            let res = run_shell(Some(parent.to_string_lossy().to_string()), &script)?;
            command_output = res.output.clone();
            if !res.ok { return Err(format!("Falha ao criar projeto Python: {}", res.output.trim())); }
            let main = project_path.join("main.py");
            fs::write(&main, "def main():\n    print(\"Olá, Python!\")\n\n\nif __name__ == \"__main__\":\n    main()\n").map_err(|e| e.to_string())?;
            let req = project_path.join("requirements.txt");
            fs::write(&req, "# dependências\n").map_err(|e| e.to_string())?;
            main_file = Some(main.to_string_lossy().to_string());
        }
        "cpp" => {
            let script = format!("mkdir -p {}", shell_escape(safe_name));
            let res = run_shell(Some(parent.to_string_lossy().to_string()), &script)?;
            command_output = res.output.clone();
            if !res.ok { return Err(format!("Falha ao criar projeto C++: {}", res.output.trim())); }
            let main = project_path.join("main.cpp");
            fs::write(&main, "#include <iostream>\n\nint main() {\n    std::cout << \"Olá, C++!\" << std::endl;\n    return 0;\n}\n").map_err(|e| e.to_string())?;
            let cmake = project_path.join("CMakeLists.txt");
            let cmake_content = format!("cmake_minimum_required(VERSION 3.16)\nproject({} LANGUAGES CXX)\n\nset(CMAKE_CXX_STANDARD 17)\nadd_executable(app main.cpp)\n", safe_name);
            fs::write(&cmake, cmake_content).map_err(|e| e.to_string())?;
            main_file = Some(main.to_string_lossy().to_string());
        }
        _ => return Err("Tipo de projeto inválido. Use: ruby, rails, python ou cpp".to_string()),
    }

    Ok(ScaffoldResult {
        project_path: project_path.to_string_lossy().to_string(),
        main_file,
        command_output,
    })
}

fn shell_escape(s: &str) -> String {
    // escape simples para uso em bash -lc com aspas simples
    format!("'{}'", s.replace("'", "'\''"))
}

#[tauri::command]
fn scaffold_file(kind: String, name: String, dir: String) -> Result<String, String> {
    let safe_name = name.trim();
    if safe_name.is_empty() { return Err("Nome do arquivo é obrigatório".to_string()); }
    let base = normalize_path(&dir)?;
    fs::create_dir_all(&base).map_err(|e| e.to_string())?;

    let filename = match kind.as_str() {
        "ruby" => if safe_name.ends_with(".rb") { safe_name.to_string() } else { format!("{}.rb", safe_name) },
        "python" => if safe_name.ends_with(".py") { safe_name.to_string() } else { format!("{}.py", safe_name) },
        "cpp" => if safe_name.ends_with(".cpp") || safe_name.ends_with(".cc") || safe_name.ends_with(".h") || safe_name.ends_with(".hpp") { safe_name.to_string() } else { format!("{}.cpp", safe_name) },
        "rails" => if safe_name.ends_with(".rb") { safe_name.to_string() } else { format!("{}.rb", safe_name) },
        _ => safe_name.to_string(),
    };

    let path = base.join(&filename);
    if path.exists() { return Err("Arquivo já existe".to_string()); }

    let content = match kind.as_str() {
        "ruby" | "rails" => "puts \"Olá, Ruby!\"\n",
        "python" => "print(\"Olá, Python!\")\n",
        "cpp" => "#include <iostream>\n\nint main() {\n    std::cout << \"Olá, C++!\" << std::endl;\n    return 0;\n}\n",
        _ => "",
    };

    fs::write(&path, content).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
fn terminal_start(app: tauri::AppHandle, state: State<'_, TerminalState>, cwd: Option<String>, cols: Option<u16>, rows: Option<u16>) -> Result<String, String> {
    // encerra sessão anterior se houver
    {
        let mut child_guard = state.child.lock().map_err(|_| "Lock do terminal falhou")?;
        if let Some(mut child) = child_guard.take() {
            let _ = child.kill();
        }
    }
    {
        let mut writer_guard = state.writer.lock().map_err(|_| "Lock do terminal falhou")?;
        *writer_guard = None;
    }
    {
        let mut master_guard = state.master.lock().map_err(|_| "Lock do terminal falhou")?;
        *master_guard = None;
    }

    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows: rows.unwrap_or(24),
            cols: cols.unwrap_or(90),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| e.to_string())?;

    let shell = default_shell();
    let mut cmd = CommandBuilder::new(shell.clone());
    // Sessão interativa de login (carrega perfil do usuário)
    cmd.arg("-l");
    if let Some(cwd) = cwd {
        let dir = normalize_path(&cwd)?;
        cmd.cwd(dir);
    } else if let Ok(current) = std::env::current_dir() {
        cmd.cwd(current);
    }
    // Ambiente básico para terminal interativo
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    if std::env::var("LANG").is_err() {
        cmd.env("LANG", "C.UTF-8");
    }

    let child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    drop(pair.slave);

    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;

    {
        let mut writer_guard = state.writer.lock().map_err(|_| "Lock do terminal falhou")?;
        *writer_guard = Some(writer);
    }
    {
        let mut master_guard = state.master.lock().map_err(|_| "Lock do terminal falhou")?;
        *master_guard = Some(pair.master);
    }
    {
        let mut child_guard = state.child.lock().map_err(|_| "Lock do terminal falhou")?;
        *child_guard = Some(child);
    }

    let app_handle = app.clone();
    thread::spawn(move || {
        let mut buf = [0u8; 8192];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let chunk = String::from_utf8_lossy(&buf[..n]).to_string();
                    let _ = app_handle.emit("terminal-data", chunk);
                }
                Err(_) => break,
            }
        }
        let _ = app_handle.emit("terminal-exit", "exit");
    });

    Ok(shell)
}

#[tauri::command]
fn terminal_write(state: State<'_, TerminalState>, data: String) -> Result<(), String> {
    let mut writer_guard = state.writer.lock().map_err(|_| "Lock do terminal falhou")?;
    if let Some(writer) = writer_guard.as_mut() {
        writer.write_all(data.as_bytes()).map_err(|e| e.to_string())?;
        writer.flush().map_err(|e| e.to_string())?;
        Ok(())
    } else {
        Err("Terminal não iniciado".to_string())
    }
}

#[tauri::command]
fn terminal_resize(state: State<'_, TerminalState>, cols: u16, rows: u16) -> Result<(), String> {
    let master_guard = state.master.lock().map_err(|_| "Lock do terminal falhou")?;
    if let Some(master) = master_guard.as_ref() {
        master
            .resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| e.to_string())?;
        Ok(())
    } else {
        // sem terminal ativo, não é erro crítico
        Ok(())
    }
}

#[tauri::command]
fn terminal_kill(state: State<'_, TerminalState>) -> Result<(), String> {
    let mut child_guard = state.child.lock().map_err(|_| "Lock do terminal falhou")?;
    if let Some(mut child) = child_guard.take() {
        let _ = child.kill();
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(TerminalState::default())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            get_launch_cwd,
            get_home_dir,
            path_exists,
            list_dir,
            read_text_file,
            write_text_file,
            create_file,
            create_dir,
            exec_command,
            scaffold_project,
            scaffold_file,
            terminal_start,
            terminal_write,
            terminal_resize,
            terminal_kill
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
