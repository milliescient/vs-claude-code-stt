import * as vscode from 'vscode';
import * as path from 'path';
import { ChildProcess, spawn, exec, execSync } from 'child_process';

let sttProcess: ChildProcess | null = null;
let statusBarItem: vscode.StatusBarItem;
let outputChannel: vscode.OutputChannel;

export function activate(context: vscode.ExtensionContext) {
    outputChannel = vscode.window.createOutputChannel('STT');

    // Status bar
    statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    statusBarItem.command = 'vscode-stt.toggle';
    updateStatusBar('off');
    statusBarItem.show();
    context.subscriptions.push(statusBarItem);

    // Toggle command
    const toggleCmd = vscode.commands.registerCommand('vscode-stt.toggle', () => {
        if (sttProcess) {
            stopSTT();
        } else {
            startSTT(context);
        }
    });
    context.subscriptions.push(toggleCmd);

    // Clean up on deactivate
    context.subscriptions.push({
        dispose: () => stopSTT()
    });
}

function getPythonPath(): string {
    const config = vscode.workspace.getConfiguration('vscode-stt');
    const configuredPath = config.get<string>('pythonPath');
    if (configuredPath && configuredPath !== 'python3') {
        return configuredPath;
    }

    const pythonConfig = vscode.workspace.getConfiguration('python');
    const defaultInterpreter = pythonConfig.get<string>('defaultInterpreterPath');
    if (defaultInterpreter && defaultInterpreter !== 'python') {
        return defaultInterpreter;
    }

    // Fallback: check ~/.venv
    const homeDir = process.env.HOME || '';
    const venvPython = path.join(homeDir, '.venv', 'bin', 'python');
    try {
        require('fs').accessSync(venvPython);
        return venvPython;
    } catch {
        return 'python3';
    }
}

function startSTT(context: vscode.ExtensionContext) {
    // Kill any existing process first
    if (sttProcess) {
        sttProcess.kill('SIGTERM');
        sttProcess = null;
    }

    const config = vscode.workspace.getConfiguration('vscode-stt');
    const whisperModel = config.get<string>('whisperModel') || 'base';
    const language = config.get<string>('language') || 'en';

    const pythonPath = getPythonPath();

    // Check if deps are available
    try {
        execSync(`"${pythonPath}" -c "import faster_whisper"`, { stdio: 'ignore' });
    } catch {
        vscode.window.showErrorMessage(
            `STT: Missing dependencies in ${pythonPath}. Install requirements.txt first.`
        );
        return;
    }

    const scriptPath = path.join(context.extensionPath, 'stt.py');

    outputChannel.appendLine(`Starting STT: ${pythonPath} ${scriptPath} (model: ${whisperModel})`);
    outputChannel.show(true);

    // Set sttProcess IMMEDIATELY to block re-entry
    const proc = spawn(pythonPath, ['-u', scriptPath], {
        env: {
            ...process.env,
            PYTHONUNBUFFERED: '1',
            WHISPER_MODEL: whisperModel,
            STT_LANGUAGE: language,
        }
    });
    sttProcess = proc;
    updateStatusBar('loading');

    let ready = false;
    proc.stdout?.on('data', (data) => {
        const text = data.toString();

        // Handle injection commands from stt.py
        for (const line of text.split('\n')) {
            if (line.startsWith('STT_TYPE: ')) {
                const payload = line.slice('STT_TYPE: '.length);
                const escaped = payload.replace(/'/g, "'\\''");
                focusClaudeAndRun(() => {
                    exec(`xdotool type --delay 10 ' ${escaped}'`);
                });
                continue;
            }
            if (line.trim() === 'STT_ENTER') {
                focusClaudeAndRun(() => {
                    exec('xdotool key Return');
                });
                continue;
            }
        }

        outputChannel.append(text);

        if (!ready && text.includes('Listening')) {
            ready = true;
            updateStatusBar('listening');
        }
    });

    proc.stderr?.on('data', (data) => {
        outputChannel.append(data.toString());
    });

    proc.on('close', (code) => {
        outputChannel.appendLine(`STT process exited with code ${code}`);
        if (sttProcess === proc) {
            sttProcess = null;
            updateStatusBar('off');
        }
    });

    proc.on('error', (err) => {
        outputChannel.appendLine(`STT error: ${err.message}`);
        vscode.window.showErrorMessage(`STT failed: ${err.message}`);
        if (sttProcess === proc) {
            sttProcess = null;
            updateStatusBar('off');
        }
    });
}

function stopSTT() {
    if (sttProcess) {
        sttProcess.kill('SIGTERM');
        sttProcess = null;
        updateStatusBar('off');
        vscode.window.showInformationMessage('STT: Stopped');
    }
}

// Focus Claude Code's sidebar input, then run callback
function focusClaudeAndRun(callback: () => void) {
    vscode.commands.executeCommand('claude-vscode.focus').then(callback, () => {
        // EDH fallback: find main VS Code window via xdotool
        exec(
            `bash -c 'for w in $(xdotool search --class code 2>/dev/null); do xdotool getwindowname "$w" 2>/dev/null | grep -qv "Extension Development Host" && xdotool windowactivate --sync "$w" 2>/dev/null && break; done'`,
            () => callback()
        );
    });
}

function updateStatusBar(state: 'off' | 'loading' | 'listening') {
    switch (state) {
        case 'loading':
            statusBarItem.text = '$(sync~spin) STT Loading';
            statusBarItem.tooltip = 'Loading models...';
            statusBarItem.backgroundColor = undefined;
            break;
        case 'listening':
            statusBarItem.text = '$(pulse) STT Listening';
            statusBarItem.tooltip = 'Click to stop dictation';
            statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
            break;
        default:
            statusBarItem.text = '$(mic) STT';
            statusBarItem.tooltip = 'Click to start dictation';
            statusBarItem.backgroundColor = undefined;
    }
}

export function deactivate() {
    stopSTT();
}
