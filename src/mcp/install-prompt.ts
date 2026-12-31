import { buildAgentPrompt } from "./agent-prompt";

const shellQuote = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'";
const powershellQuote = (value: string) => "'" + value.replaceAll("'", "''") + "'";
const applescriptQuote = (value: string) => '"' + value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\n") + '"';

/** PowerShell's EncodedCommand uses UTF-16LE. Only public setup instructions enter this encoder. */
function encodedCommand(command: string): string {
    let bytes = "";
    for (let index = 0; index < command.length; index++) {
        const code = command.charCodeAt(index);
        bytes += String.fromCharCode(code & 255, code >> 8);
    }
    return btoa(bytes);
}

/** The macOS launcher drives Terminal through AppleScript, which macOS allows only after the person grants
 *  the app running their agent the Automation permission for Terminal. */
export const MAC_AUTOMATION_HELP = "On a Mac, choose OK when macOS asks if the app running your agent can control Terminal. If you see \"Not authorized to send Apple events to Terminal\" (-1743), open System Settings > Privacy & Security > Automation. Turn on Terminal under that app and try again. You can also run your client’s bash command from Client-specific setup yourself without granting access.";

/** These commands never accept a key. The person enters it in their own terminal. */
export function buildSetupCommands(mcpUrl: string) {
    // Re-running setup is how a member replaces a key, so an existing pact entry is removed first: claude mcp add
    // refuses a name that already exists and would keep the old key. Local scope is removed too, because a local
    // entry in the folder the command runs in outranks the user-scope one there. Removal runs only after a key was
    // entered, and a missing entry is not an error. The add is last, so its exit status is the command's.
    const bashAdd = [
        "claude mcp remove pact --scope local >/dev/null 2>&1",
        "claude mcp remove pact --scope user >/dev/null 2>&1",
        `claude mcp add --transport http --scope user pact ${shellQuote(mcpUrl)} --header "Authorization: Bearer $pact_key"`,
    ].join("; ");
    const powershellAdd = [
        "& $pactClaude mcp remove pact --scope local *> $null",
        "& $pactClaude mcp remove pact --scope user *> $null",
        `& $pactClaude mcp add --transport http --scope user pact ${powershellQuote(mcpUrl)} --header "Authorization: Bearer $pactKey"`,
    ].join("; ");
    const bash = (install: string, cli?: "codex" | "gemini") => `bash -c ${shellQuote([
        "set +x",
        ...(cli ? [`command -v ${cli} >/dev/null || { printf '${cli} was not found.\\n' >&2; exit 1; }`] : []),
        "IFS= read -r -s -p 'Paste your PACT key, then press Enter: ' pact_key </dev/tty || exit 1",
        "printf '\\n' >/dev/tty",
        "[ -n \"$pact_key\" ] || { printf 'No key entered.\\n'; exit 1; }",
        install,
        "pact_result=$?",
        "unset pact_key pact_escaped",
        "if [ \"$pact_result\" -ne 0 ]; then printf 'PACT setup failed.\\n' >&2; fi",
        "exit \"$pact_result\"",
    ].join("\n"))}`;
    // One script block, so a console that takes a paste line by line parses all of it before running any
    // of it. Run line by line, Read-Host would take the next pasted line as the key.
    // Find Claude before asking for the key. Many Windows users have only the copy inside the Claude desktop
    // app, which is not on PATH; PACT_CLAUDE lets an agent name the claude.exe it runs as.
    const findClaude = [
        "$pactClaude = $env:PACT_CLAUDE",
        "if (-not $pactClaude) { $pactClaude = Get-Command claude -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source }",
        "if (-not $pactClaude) { $pactClaude = @((Join-Path $HOME '.local\\bin\\claude.exe'), (Join-Path \"$env:APPDATA\" 'npm\\claude.cmd')) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1 }",
        "if (-not $pactClaude) { $pactClaude = Get-ChildItem -LiteralPath (Join-Path \"$env:APPDATA\" 'Claude\\claude-code') -Filter claude.exe -Recurse -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName }",
        "if (-not $pactClaude) { Write-Host 'Claude Code was not found. Install it, or set PACT_CLAUDE to the full path of claude.exe, then run this again.'; return }",
    ];
    const findCli = (cli: "codex" | "gemini", name: string) => {
        const override = `PACT_${cli.toUpperCase()}`;
        return [
            `$pactCommand = if ($env:${override}) { $env:${override} } else { '${cli}' }`,
            "$pactCli = Get-Command $pactCommand -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source",
            `if (-not $pactCli -and -not $env:${override}) { $pactCli = Join-Path $env:APPDATA 'npm\\${cli}.cmd' }`,
            `if (-not $pactCli -or -not (Test-Path -LiteralPath $pactCli -PathType Leaf)) { Write-Host '${name} was not found. Install it, or set ${override} to its full path.'; return }`,
        ];
    };
    const powershell = (find: string[], install: string) => [
        "& {",
        ...find,
        "$pactSecret = Read-Host 'Paste your PACT key, then press Enter' -AsSecureString",
        "$pactPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($pactSecret)",
        "try {",
        "  $pactKey = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pactPointer)",
        "  if ([string]::IsNullOrWhiteSpace($pactKey)) { throw 'No key entered.' }",
        install,
        "} finally {",
        "  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pactPointer)",
        "  $pactSecret.Dispose()",
        "  Remove-Variable pactKey,pactSecret,pactPointer -ErrorAction SilentlyContinue",
        "}",
        "}",
    ].join("\n");
    const claudeBash = bash(bashAdd);
    const claudePowerShell = powershell(findClaude, `  ${powershellAdd}\n  if ($LASTEXITCODE -ne 0) { throw 'PACT setup failed. Check the terminal message.' }`);
    const t3Bash = bash([
        "pact_found=false",
        "pact_result=0",
        "for pact_home in \"$HOME\"/.claude-homes/*/; do",
        "  [ -d \"$pact_home\" ] || continue",
        "  pact_found=true",
        // A prefix assignment would reach only the first command, so each home's commands share one subshell.
        `  ( export CLAUDE_CONFIG_DIR="$pact_home"; ${bashAdd} ) || { pact_result=$?; break; }`,
        "done",
        "if [ \"$pact_found\" = false ]; then printf 'No Claude subscription homes found.\\n'; pact_result=1; fi",
        "(exit \"$pact_result\")",
    ].join("\n"));
    const t3PowerShell = powershell(findClaude, [
        "  $pactPreviousHome = $env:CLAUDE_CONFIG_DIR",
        "  try {",
        "    $pactHomes = @(Get-ChildItem -LiteralPath (Join-Path $HOME '.claude-homes') -Directory -ErrorAction Stop)",
        "    if ($pactHomes.Count -eq 0) { throw 'No Claude subscription homes found.' }",
        "    foreach ($pactHome in $pactHomes) {",
        "      $env:CLAUDE_CONFIG_DIR = $pactHome.FullName",
        `      ${powershellAdd}`,
        "      if ($LASTEXITCODE -ne 0) { throw 'PACT setup failed. Check the terminal message.' }",
        "    }",
        "  } finally { $env:CLAUDE_CONFIG_DIR = $pactPreviousHome }",
    ].join("\n"));
    // Only the source line belongs in shell startup files. Replace the private file atomically on rotation.
    const codexBash = bash([
        "umask 077",
        'pact_dir="$HOME/.config/pact"',
        'mkdir -p "$pact_dir" || exit 1',
        '[ ! -d "$pact_dir/env" ] || { echo "Expected a file at $pact_dir/env" >&2; exit 1; }',
        'pact_tmp=$(mktemp "$pact_dir/env.XXXXXX") || exit 1',
        "trap 'rm -f \"$pact_tmp\"' EXIT",
        'chmod 600 "$pact_tmp" || exit 1',
        // Close the single-quoted value, emit a literal apostrophe and reopen the quote.
        "pact_escaped=${pact_key//\\'/\"'\\\\''\"}",
        "printf \"export PACT_API_KEY='%s'\\n\" \"$pact_escaped\" >\"$pact_tmp\" || exit 1",
        'mv -f "$pact_tmp" "$pact_dir/env" || exit 1',
        "trap - EXIT",
        'if [ ! -f "$HOME/.zshrc" ] && [ ! -f "$HOME/.bashrc" ]; then',
        '  if [ "$(uname)" = Darwin ]; then touch "$HOME/.zshrc" || exit 1; else touch "$HOME/.bashrc" || exit 1; fi',
        "fi",
        "pact_source='[ -f \"$HOME/.config/pact/env\" ] && . \"$HOME/.config/pact/env\"'",
        'for pact_rc in "$HOME/.zshrc" "$HOME/.bashrc"; do',
        '  [ -f "$pact_rc" ] || continue',
        "  grep -Fqx \"$pact_source\" \"$pact_rc\" || printf '\\n%s\\n' \"$pact_source\" >>\"$pact_rc\" || exit 1",
        "done",
        "codex mcp remove pact >/dev/null 2>&1 || true",
        `codex mcp add pact --url ${shellQuote(mcpUrl)} --bearer-token-env-var PACT_API_KEY`,
    ].join("\n"), "codex");
    const codexPowerShell = powershell(findCli("codex", "Codex CLI"), [
        "  [Environment]::SetEnvironmentVariable('PACT_API_KEY', $pactKey, 'User')",
        "  & $pactCli mcp remove pact *> $null",
        `  & $pactCli mcp add pact --url ${powershellQuote(mcpUrl)} --bearer-token-env-var PACT_API_KEY`,
        "  if ($LASTEXITCODE -ne 0) { throw 'PACT setup failed. Check the terminal message.' }",
    ].join("\n"));

    // Only retry without a scope when the CLI rejects the flag. A missing user entry isn't a reason to remove another scope.
    const scopeRejected = "(unknown|unrecognized|unsupported|invalid|unexpected) (option|argument|flag).*scope";
    const geminiBash = bash([
        'if ! pact_error=$(gemini mcp remove --scope user pact 2>&1); then',
        `  if printf '%s\\n' "$pact_error" | grep -Eiq '${scopeRejected}'; then gemini mcp remove pact >/dev/null 2>&1 || true; fi`,
        "fi",
        `gemini mcp add --scope user --transport http --header "Authorization: Bearer $pact_key" pact ${shellQuote(mcpUrl)} >/dev/null 2>&1`,
    ].join("\n"), "gemini");
    const geminiPowerShell = powershell(findCli("gemini", "Gemini CLI"), [
        "  $pactError = & $pactCli mcp remove --scope user pact 2>&1 | Out-String",
        `  if ($LASTEXITCODE -ne 0 -and $pactError -match '${scopeRejected}') { & $pactCli mcp remove pact *> $null }`,
        `  & $pactCli mcp add --scope user --transport http --header "Authorization: Bearer $pactKey" pact ${powershellQuote(mcpUrl)} *> $null`,
        "  if ($LASTEXITCODE -ne 0) { throw 'Gemini CLI could not add PACT.' }",
    ].join("\n"));
    const macLauncher = (command: string) => `osascript -e ${shellQuote('tell application "Terminal" to activate')} -e ${shellQuote(`tell application "Terminal" to do script ${applescriptQuote(command)}`)}`;
    // The window is deliberately visible: a person must enter the key outside the agent's captured terminal.
    const windowsLauncher = (command: string) => `Start-Process powershell.exe -ArgumentList '-NoProfile', '-NoExit', '-EncodedCommand', '${encodedCommand(command)}'`;
    return { claudeBash, claudePowerShell, t3Bash, t3PowerShell, codexBash, codexPowerShell, geminiBash, geminiPowerShell,
        codexMac: macLauncher(codexBash), codexWindows: windowsLauncher(codexPowerShell),
        geminiMac: macLauncher(geminiBash), geminiWindows: windowsLauncher(geminiPowerShell),
        claudeMac: macLauncher(claudeBash), claudeWindows: windowsLauncher(claudePowerShell),
        t3Mac: macLauncher(t3Bash), t3Windows: windowsLauncher(t3PowerShell) };
}

export function buildInstallPrompt(mcpUrl: string): string {
    const commands = buildSetupCommands(mcpUrl);
    return [
        "Connect my PACT workspace over MCP, then work through it.",
        "",
        `MCP endpoint (Streamable HTTP): ${mcpUrl}`,
        "This prompt contains no key. Never ask me to paste a key into chat or your captured terminal, and never read a saved key back into the conversation.",
        "",
        "1. Use the name pact at user scope so it works in new folders. Keep other servers and credentials. I am entering a new or replacement key, so do not skip setup because pact already exists.",
        "Check the endpoint with the matching command. Use `claude mcp list` for Claude Code or T3 Code, `codex mcp list` for Codex CLI or `gemini mcp list` for Gemini CLI. If pact points at a different endpoint, ask me before replacing it.",
        "To keep keys private, never run `claude mcp get`, `codex mcp get` or `cat ~/.gemini/settings.json`. Never print configuration files, including `~/.codex/config.toml` and `~/.config/pact/env`, or the value of PACT_API_KEY.",
        "In Claude Code and T3 Code only, a local entry overrides user settings. Before setup, remove it in the working folder with `claude mcp remove pact --scope local`. For T3 Code, check and remove local entries separately for each subscription under ~/.claude-homes with CLAUDE_CONFIG_DIR set to that home. Leave shared project-scope entries alone and tell me about them.",
        "",
        "2. Run only the matching launcher below to open a separate visible terminal. I will enter my key at its hidden prompt. Never run the inner read or Read-Host in your captured terminal. Never paste a key into a command, chat, log, commit or document.",
        "",
        "Claude Code on macOS", commands.claudeMac,
        "",
        "Claude Code on Windows", commands.claudeWindows,
        "",
        "T3 Code on macOS, for each Claude subscription at user scope", commands.t3Mac,
        "",
        "T3 Code on Windows, for each Claude subscription at user scope", commands.t3Windows,
        "",
        "Codex saves PACT_API_KEY for my Windows account or in ~/.config/pact/env on macOS and Linux. It adds a line to load that file in my shell startup files.",
        "Codex CLI on macOS", commands.codexMac,
        "",
        "Codex CLI on Windows", commands.codexWindows,
        "",
        "Gemini CLI saves the connection in my user settings.",
        "Gemini CLI on macOS", commands.geminiMac,
        "",
        "Gemini CLI on Windows", commands.geminiWindows,
        "",
        "On Windows, if you know the full path to claude.exe, set PACT_CLAUDE to it in the same command before Start-Process. Use PACT_CODEX for Codex CLI or PACT_GEMINI for Gemini CLI. If the launcher cannot find the CLI, set the matching variable to its full path and retry.",
        "On macOS, tell me to choose OK if asked to let this app control Terminal. If you see \"Not authorized to send Apple events to Terminal\" (-1743), ask me to enable Terminal under this app in System Settings > Privacy & Security > Automation and retry. Do not change the permission yourself. I can also run the bash command myself.",
        "On Linux, point me to the bash command for Claude Code, T3 Code, Codex CLI or Gemini CLI in PACT's Client-specific setup. I will run it in my own terminal.",
        "For Cursor, prepare a user-level ~/.cursor/mcp.json entry with a placeholder. I will enter the key in my private editor.",
        "",
        "3. After setup, reconnect or restart to load the tools. For Codex CLI, open a new terminal before starting Codex so it sees PACT_API_KEY. On Windows, restart the terminal and Codex. The Codex desktop app may not read shell startup files.",
        'Verify one permitted read. Use boards.list with {"input":{}} for tasks, context.read with {"input":{"area":"records","limit":1}} for knowledge or pocs.list with {"input":{}} for POCs. Empty results can be valid. A 401 means the key is wrong, expired or revoked. Forbidden means a missing scope, section or board grant. Report that without asking for a key in chat.',
        "4. Read agents.changes, the guide on each board from boards.list, and notifications.list, then follow the PACT agent instructions below and each board's guide.",
        "",
        "PACT agent instructions:", buildAgentPrompt(mcpUrl),
    ].join("\n");
}
