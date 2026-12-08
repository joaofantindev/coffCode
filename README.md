# CoffCode

Editor de código minimalista com **terminal embutido**, feito com Tauri v2 + frontend web.

Focado para fluxo com:
- **Ruby / Rails** (tema vermelho)
- **Python** (tema roxo)
- **C++** (tema azul)
- **Geral** (tema verde)

A identidade visual segue a base do CozyBlock (arredondada, minimalista, botões com relevo/3D suave), em uma versão mais voltada para dev.

## Recursos (MVP)

- Explorador de arquivos do projeto
- Editor com abas, numeração de linhas e salvamento (`Ctrl/Cmd + S`)
- Terminal embutido (PTY) para rodar comandos reais
- Botão **Rodar** (comando automático para Ruby/Python/C++/C/JS/Shell)
- Presets rápidos no terminal (`ruby`, `python`, `g++`, `rails`)
- Temas claro/escuro + cores de destaque

## Rodar em desenvolvimento

```bash
cd /home/jao/Desktop/code/deskop/coffCode
npm install
npm run dev
```

## Abrir como `coff .`

O launcher está em `bin/coff`.

### Opção 1: usar direto
```bash
/home/jao/Desktop/code/deskop/coffCode/bin/coff .
```

### Opção 2: instalar no PATH (recomendado)
```bash
mkdir -p ~/.local/bin
ln -sf /home/jao/Desktop/code/deskop/coffCode/bin/coff ~/.local/bin/coff
```

Depois (com `~/.local/bin` no PATH):

```bash
cd ~/seu-projeto
coff .
```

## Observações

- O terminal embutido usa PTY no backend (Rust). Para apps interativos completos, o comportamento pode ser limitado (MVP).
- O comando `Rodar` salva o arquivo antes de executar.
- No modo navegador (sem Tauri) a UI abre, mas acesso a arquivos/terminal fica desabilitado.
