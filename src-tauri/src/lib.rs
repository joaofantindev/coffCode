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
    let p = PathBuf::from(path);
    if p.is_absolute() {
        Ok(p)
    } else {
        std::env::current_dir()
            .map(|cwd| cwd.join(p))
            .map_err(|e| format!("Falha ao resolver diretório atual: {e}"))
    }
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
fn exec_command(cwd: Option<String>, program: String, args: Vec<String>) -> Result<String, String> {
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
    if output.status.success() {
        Ok(combined)
    } else {
        Err(format!("Comando falhou (código {}): {}", code, combined.trim()))
    }
}

#[tauri::command]
fn terminal_start(app: tauri::AppHandle, state: State<'_, TerminalState>, cwd: Option<String>, cols: Option<u16>, rows: Option<u16>) -> Result<(), String> {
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

    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".to_string());
    let mut cmd = CommandBuilder::new(shell);
    if let Some(cwd) = cwd {
        let dir = normalize_path(&cwd)?;
        cmd.cwd(dir);
    } else if let Ok(current) = std::env::current_dir() {
        cmd.cwd(current);
    }
    // Ambiente básico
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");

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

    Ok(())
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
            list_dir,
            read_text_file,
            write_text_file,
            create_file,
            create_dir,
            exec_command,
            terminal_start,
            terminal_write,
            terminal_resize,
            terminal_kill
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
