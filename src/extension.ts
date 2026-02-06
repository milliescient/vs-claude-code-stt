import * as vscode from 'vscode';
import * as path from 'path';
import { ChildProcess, spawn, exec, execSync } from 'child_process';

let sttProcess: ChildProcess | null = null;
let statusBarItem: vscode.StatusBarItem;
let outputChannel: vscode.OutputChannel;
let cmdQueue: Promise<void> = Promise.resolve();
let textBuffer: string[] = [];
let claudeFocused = false;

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

    // Focus Claude Code command
    const focusCmd = vscode.commands.registerCommand('vscode-stt.focusClaude', async () => {
        if (!await focusClaudeEditorTab()) {
            await vscode.commands.executeCommand('claude-vscode.focus');
        }
    });
    context.subscriptions.push(focusCmd);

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
    const submitPhrase = config.get<string>('submitPhrase') || 'over';
    const liveType = config.get<boolean>('liveType') || false;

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

    // Clear buffer on start
    textBuffer = [];

    // Set sttProcess IMMEDIATELY to block re-entry
    const proc = spawn(pythonPath, ['-u', scriptPath], {
        env: {
            ...process.env,
            PYTHONUNBUFFERED: '1',
            WHISPER_MODEL: whisperModel,
            STT_LANGUAGE: language,
            STT_AUTO_SUBMIT: autoSubmit ? '1' : '0',
            STT_SUBMIT_PHRASE: submitPhrase,
        }
    });
    sttProcess = proc;
    updateStatusBar('loading');

    let ready = false;
    proc.stdout?.on('data', (data) => {
        const text = data.toString();

        for (const line of text.split('\n')) {
            if (line.startsWith('STT_TYPE: ')) {
                const payload = line.slice('STT_TYPE: '.length);
                textBuffer.push(payload);
                if (liveType) {
                    queueCmd(() => typeFragment(payload));
                }
                updateStatusBar('buffering');
                continue;
            }
            if (line.trim() === 'STT_ENTER') {
                queueCmd(() => liveType ? submitInput() : flushBuffer());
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
        textBuffer = [];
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

function getSubmitKey(): string {
    const claudeConfig = vscode.workspace.getConfiguration('claudeCode');
    return claudeConfig.get<boolean>('useCtrlEnterToSend') ? 'ctrl+Return' : 'Return';
}

// Flush buffered text into Claude Code: focus + xdotool type + Enter
async function flushBuffer(): Promise<void> {
    if (textBuffer.length === 0) return;

    const fullText = textBuffer.join('');
    textBuffer = [];

    // Focus Claude Code: editor tab first, sidebar fallback
    if (!await focusClaudeEditorTab()) {
        await vscode.commands.executeCommand('claude-vscode.focus');
    }
    await new Promise(r => setTimeout(r, 150));

    const escaped = fullText.replace(/'/g, "'\\''");
    await execAsync(`xdotool type --delay 10 '${escaped}'`);
    await new Promise(r => setTimeout(r, 50));
    await execAsync(`xdotool key ${getSubmitKey()}`);

    claudeFocused = false;
    updateStatusBar('listening');
}

// Type a single fragment into the focused Claude Code input (liveType mode)
async function typeFragment(fragment: string): Promise<void> {
    if (!claudeFocused) {
        if (!await focusClaudeEditorTab()) {
            await vscode.commands.executeCommand('claude-vscode.focus');
        }
        await new Promise(r => setTimeout(r, 150));
        claudeFocused = true;
    }
    const escaped = fragment.replace(/'/g, "'\\''");
    await execAsync(`xdotool type --delay 10 '${escaped}'`);
}

// Submit already-typed input by pressing Enter (liveType mode)
async function submitInput(): Promise<void> {
    textBuffer = [];
    await new Promise(r => setTimeout(r, 50));
    await execAsync(`xdotool key ${getSubmitKey()}`);
    claudeFocused = false;
    updateStatusBar('listening');
}

// Find Claude Code in editor area by viewType and activate it directly
async function focusClaudeEditorTab(): Promise<boolean> {
    for (const group of vscode.window.tabGroups.all) {
        for (let i = 0; i < group.tabs.length; i++) {
            const tab = group.tabs[i];
            const viewType = (tab.input as any)?.viewType || '';
            if (viewType.toLowerCase().includes('claude')) {
                // Focus the editor group
                if (group.viewColumn === vscode.ViewColumn.One) {
                    await vscode.commands.executeCommand('workbench.action.focusFirstEditorGroup');
                } else if (group.viewColumn === vscode.ViewColumn.Two) {
                    await vscode.commands.executeCommand('workbench.action.focusSecondEditorGroup');
                } else if (group.viewColumn === vscode.ViewColumn.Three) {
                    await vscode.commands.executeCommand('workbench.action.focusThirdEditorGroup');
                }
                // Switch to the tab
                const pos = i + 1;
                if (pos >= 1 && pos <= 9) {
                    await vscode.commands.executeCommand(`workbench.action.openEditorAtIndex${pos}`);
                }
                return true;
            }
        }
    }
    return false;
}

function updateStatusBar(state: 'off' | 'loading' | 'listening' | 'buffering') {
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
        case 'buffering':
            const wordCount = textBuffer.join('').split(/\s+/).filter(Boolean).length;
            statusBarItem.text = `$(pulse) STT [${wordCount}w]`;
            statusBarItem.tooltip = 'Buffering speech... say "over" to send';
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
