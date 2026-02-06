# Claude Code STT for VS Code

Voice-activated dictation for Claude Code using Silero VAD and local Whisper.

## Prerequisites

- **Linux** with X11 (Wayland not supported)
- **Python 3.10+** with pip
- **xdotool** for text injection

```bash
sudo apt install xdotool libportaudio2
```

## Installation

```bash
# Install Python dependencies
pip install -r requirements.txt

# Build and package the extension
npm install
npm run compile
npx @vscode/vsce package --allow-missing-repository

# Install the .vsix into VS Code
code --install-extension vscode-stt-0.1.0.vsix
```

Alternatively, symlink the project into your extensions folder for development:

```bash
ln -s "$(pwd)" ~/.vscode/extensions/vscode-stt
```

Then reload VS Code (`Ctrl+Shift+P` > "Reload Window") after each `npm run compile`.

## Usage

1. Press `Ctrl+;` to start listening (or click **STT** in the status bar)
2. Speak naturally — speech is buffered as you talk
3. Say **"over"** at the end of your message to submit it to Claude Code
4. Press `Ctrl+;` again to stop listening

## Keybindings

| Shortcut | Mac | Command |
|----------|-----|---------|
| `Ctrl+;` | `Cmd+;` | Toggle listening on/off |
| `Ctrl+'` | `Cmd+'` | Focus Claude Code editor tab |

## Settings

| Setting | Default | Description |
|---------|---------|-------------|
| `vscode-stt.whisperModel` | `base` | Whisper model size: `tiny`, `base`, `small`, `medium`, `large-v3` |
| `vscode-stt.language` | `en` | Language code for transcription (e.g., `en`, `es`, `fr`) |
| `vscode-stt.submitPhrase` | `over` | Spoken phrase that triggers submission to Claude Code |
| `vscode-stt.liveType` | `false` | Type each speech fragment into Claude Code as it arrives (steals focus). When off, text is buffered silently and typed only on submit. |
| `vscode-stt.autoSubmit` | `false` | Automatically submit every speech segment (ignores submit phrase) |
| `vscode-stt.pythonPath` | `python3` | Path to Python interpreter with dependencies installed |

The extension also respects `claudeCode.useCtrlEnterToSend` — if enabled, it sends `Ctrl+Enter` instead of `Enter` to submit.

### Whisper Models

| Model | Size | Speed | Accuracy |
|-------|------|-------|----------|
| tiny | ~75MB | Fastest | Basic |
| base | ~150MB | Fast | Good |
| small | ~500MB | Medium | Better |
| medium | ~1.5GB | Slow | High |
| large-v3 | ~3GB | Slowest | Best |

First run downloads the model automatically to `~/.cache/huggingface/`.

## How it Works

```
VS Code Extension              Python Script (stt.py)
┌──────────────────────┐       ┌──────────────────────────┐
│ Toggle listening     │──────▶│ sounddevice (microphone)  │
│ Status bar UI        │       │ Silero VAD (speech detect) │
│ Buffer / live-type   │◀──────│ faster-whisper (transcribe)│
│ Focus Claude Code    │       └──────────────────────────┘
│ xdotool type + enter │
└──────────────────────┘
```

1. The extension spawns `stt.py` as a child process
2. `stt.py` captures audio, runs VAD to detect speech boundaries, and transcribes with Whisper
3. Transcribed text is sent back to the extension via stdout (`STT_TYPE:` and `STT_ENTER` messages)
4. The extension buffers text (or live-types it if `liveType` is on), then focuses Claude Code and injects the text via `xdotool` when the submit phrase is spoken

## Troubleshooting

**No module 'sounddevice'**
```bash
pip install sounddevice
sudo apt install libportaudio2
```

**xdotool not working**
```bash
# Must be running X11, not Wayland
echo $XDG_SESSION_TYPE  # should print "x11"
```

**Submit phrase not detected on questions**
The submit phrase is matched even when followed by punctuation like `?`, `!`, or `.` — just say "over" naturally at the end.

**Model download fails**
```bash
# Models are cached in ~/.cache/huggingface/
# Check disk space and network connectivity
```