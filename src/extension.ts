import * as vscode from 'vscode';
import * as path from 'path';
import { ChildProcess, spawn, exec, execSync } from 'child_process';

let sttProcess: ChildProcess | null = null;
let statusBarItem: vscode.StatusBarItem;
let outputChannel: vscode.OutputChannel;
let cmdQueue: Promise<void> = Promise.resolve();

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
    const autoSubmit = config.get<boolean>('autoSubmit') || false;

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


    // Set sttProcess IMMEDIATELY to block re-entry
    const proc = spawn(pythonPath, ['-u', scriptPath], {
        env: {
            ...process.env,
            PYTHONUNBUFFERED: '1',
            WHISPER_MODEL: whisperModel,
            STT_LANGUAGE: language,
            STT_AUTO_SUBMIT: autoSubmit ? '1' : '0',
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
                queueCmd(() => focusClaudeAndRun(() => execAsync(`xdotool type --delay 10 '${escaped}'`)));
                continue;
            }
            if (line.trim() === 'STT_ENTER') {
                queueCmd(() => focusClaudeAndRun(() => execAsync('xdotool key Return')));
                continue;
            }
        }

        if (!ready && text.includes('Listening')) {
            ready = true;
            updateStatusBar('listening');
        }
    });

    proc.stderr?.on('data', (data) => {
        const msg = data.toString();
        if (msg.toLowerCase().includes('error')) {
            outputChannel.append(msg);
        }
    });

    proc.on('close', (_code) => {
        if (sttProcess === proc) {
            sttProcess = null;
            updateStatusBar('off');
        }
    });

    proc.on('error', (err) => {
        outputChannel.appendLine(`STT error: ${err.message}`);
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
    }
}

function execAsync(cmd: string): Promise<void> {
    return new Promise((resolve) => {
        exec(cmd, () => resolve());
    });
}

function queueCmd(fn: () => Promise<void>) {
    cmdQueue = cmdQueue.then(fn, fn);
}

// Focus Claude Code's sidebar input, then run the command
function focusClaudeAndRun(cmd: () => Promise<void>): Promise<void> {
    return Promise.resolve(vscode.commands.executeCommand('claude-vscode.focus')).then(cmd, () => {
        // EDH fallback: find main VS Code window via xdotool
        return execAsync(
            `bash -c 'for w in $(xdotool search --class code 2>/dev/null); do xdotool getwindowname "$w" 2>/dev/null | grep -qv "Extension Development Host" && xdotool windowactivate --sync "$w" 2>/dev/null && break; done'`
        ).then(cmd);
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
