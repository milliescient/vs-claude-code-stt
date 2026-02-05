# Claude Code STT for VS Code

Voice-activated dictation for Claude Code using Silero VAD and local Whisper.

## Prerequisites

```bash
# Linux: xdotool for text injection
sudo apt install xdotool
```

## Installation

```bash
# Install Python deps
pip install -r requirements.txt

# Build extension
npm install
npm run compile
```

## Usage

1. Press **F5** to launch Extension Development Host
2. Click **$(mic) STT** in the status bar (or `Ctrl+Shift+;`)
3. Focus Claude Code's input area
4. Speak naturally
5. Pause for ~1.5s - text is transcribed and typed
6. Click again to stop

## How it Works

```
VS Code Extension          Python Script (stt.py)
┌─────────────────┐        ┌─────────────────────────┐
│ Status bar btn  │───────▶│ sounddevice (mic)       │
│ Toggle on/off   │        │ Silero VAD (speech det) │
│ Spawn/kill py   │        │ faster-whisper (STT)    │
└─────────────────┘        │ xdotool (inject text)   │
                           └─────────────────────────┘
```

## Settings

| Setting | Default | Description |
|---------|---------|-------------|
| `vscode-stt.whisperModel` | `base` | Model: `tiny`, `base`, `small`, `medium`, `large-v3` |
| `vscode-stt.language` | `en` | Language code (en, es, fr, de, etc.) |
| `vscode-stt.autoSubmit` | `false` | Press Enter after typing |
| `vscode-stt.pythonPath` | `python3` | Python interpreter path |

### Whisper Models

| Model | Size | Speed | Accuracy |
|-------|------|-------|----------|
| tiny | ~75MB | Fastest | Basic |
| base | ~150MB | Fast | Good |
| small | ~500MB | Medium | Better |
| medium | ~1.5GB | Slow | High |
| large-v3 | ~3GB | Slowest | Best |

First run downloads the model automatically.

## Troubleshooting

**No module 'sounddevice'**
```bash
pip install sounddevice
# May need: sudo apt install libportaudio2
```

**xdotool not working**
```bash
# Check if on X11 (not Wayland)
echo $XDG_SESSION_TYPE  # should be "x11"
```

**Model download fails**
```bash
# Models are cached in ~/.cache/huggingface/
# Try downloading manually or check disk space
```
