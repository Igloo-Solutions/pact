import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MAC_AUTOMATION_HELP, buildInstallPrompt, buildSetupCommands } from "./install-prompt";

const decode = (launcher: string) => {
    const encoded = /-EncodedCommand', '([^']+)'/.exec(launcher)?.[1];
    if (!encoded) throw new Error("No encoded command");
    const bytes = atob(encoded);
    let text = "";
    for (let index = 0; index < bytes.length; index += 2) text += String.fromCharCode(bytes.charCodeAt(index) | bytes.charCodeAt(index + 1) << 8);
    return text;
};

const endpoint = "https://pact.example/mcp";
const clients = ["claude", "t3", "codex", "gemini"] as const;

describe("install prompt", () => {
    it("wraps each PowerShell setup in one script block so a line-by-line paste cannot reach Read-Host early", () => {
        const setup = buildSetupCommands(endpoint);
        for (const client of clients) {
            const block = setup[`${client}PowerShell`];
            expect(decode(setup[`${client}Windows`])).toBe(block);
            const lines = block.split("\n");
            expect(lines[0]).toBe("& {");
            expect(lines.at(-1)).toBe("}");
            const cli = client === "t3" ? "claude" : client;
            const readHost = block.indexOf("Read-Host");
            expect(readHost).toBeGreaterThan(0);
            const lookup = block.slice(0, readHost);
            expect(lookup).toContain(`$env:PACT_${cli.toUpperCase()}`);
            expect(lookup).toContain("Get-Command");
            expect(lookup).toContain("was not found");
            expect(block).toContain("-AsSecureString");
            // The block's braces balance only at the very end, so the console keeps reading until then.
            let depth = 0;
            lines.forEach((line, index) => {
                for (const char of line.replace(/'[^']*'/g, "")) depth += char === "{" ? 1 : char === "}" ? -1 : 0;
                if (index < lines.length - 1) expect(depth).toBeGreaterThan(0);
            });
            expect(depth).toBe(0);
        }
    });

    it("keeps keys out of launchers and runs add last after hidden input and removal", () => {
        const setup = buildSetupCommands(endpoint);
        const prompt = buildInstallPrompt(endpoint);
        for (const client of clients) {
            expect(prompt).toContain(setup[`${client}Mac`]);
            expect(prompt).toContain(setup[`${client}Windows`]);
            const bash = setup[`${client}Bash`];
            expect(bash).toContain("pact_key </dev/tty");
            for (const block of [bash, setup[`${client}PowerShell`]]) {
                expect(block).not.toMatch(/Bearer pact_|pact_[A-Za-z0-9_-]{24,}/);
                const read = block.search(/Read-Host|read -r -s/);
                expect(read).toBeGreaterThan(-1);
                expect(block.indexOf("mcp remove")).toBeGreaterThan(read);
                expect(block.indexOf("mcp add")).toBeGreaterThan(block.lastIndexOf("mcp remove"));
                expect(block.lastIndexOf("mcp ")).toBe(block.indexOf("mcp add"));
            }
        }
    });

    it("stores only the variable name in Codex settings and persists the key before adding pact", () => {
        const { codexBash, codexPowerShell } = buildSetupCommands(endpoint);
        for (const block of [codexBash, codexPowerShell]) {
            expect(block).toContain("mcp add pact --url");
            expect(block).toContain("--bearer-token-env-var PACT_API_KEY");
            expect(block).not.toContain("--header");
        }
        expect(codexBash).toContain("umask 077");
        expect(codexBash).toContain("chmod 600");
        const save = codexPowerShell.indexOf("[Environment]::SetEnvironmentVariable('PACT_API_KEY', $pactKey, 'User')");
        expect(save).toBeGreaterThan(codexPowerShell.indexOf("Read-Host"));
        expect(save).toBeLessThan(codexPowerShell.indexOf("mcp remove pact"));
    });

    it("adds Gemini at user scope with its hidden bearer header", () => {
        const { geminiPowerShell, geminiBash } = buildSetupCommands(endpoint);
        for (const block of [geminiBash, geminiPowerShell]) {
            expect(block).toContain("mcp remove --scope user pact");
            expect(block).toContain("mcp remove pact");
            expect(block).toContain('mcp add --scope user --transport http --header "Authorization: Bearer $pact');
        }
        expect(geminiPowerShell).toContain("Gemini CLI was not found. Install it, or set PACT_GEMINI to its full path");
    });

    it("lists connections safely before replacing a key", () => {
        const prompt = buildInstallPrompt(endpoint);
        for (const cli of ["claude", "codex", "gemini"]) expect(prompt).toContain(`${cli} mcp list`);
        expect(prompt).toContain("different endpoint, ask me before replacing it");
        expect(prompt).toContain("never run `claude mcp get`, `codex mcp get` or `cat ~/.gemini/settings.json`");
        expect(prompt).toContain("Never print configuration files, including `~/.codex/config.toml` and `~/.config/pact/env`");
        expect(prompt).toContain("open a new terminal");
        expect(prompt).toContain("Codex desktop app");
    });

    it("runs the Windows setup with a Claude it finds when claude is not on PATH", () => {
        const setup = buildSetupCommands(endpoint);
        for (const block of [setup.claudePowerShell, setup.t3PowerShell]) {
            expect(block).toContain("$env:PACT_CLAUDE");
            expect(block).toContain("'Claude\\claude-code'");
            expect(block).toContain("& $pactClaude mcp add --transport http --scope user pact");
            expect(block).not.toMatch(/^\s*claude mcp add/m);
        }
        expect(buildInstallPrompt(endpoint)).toContain("set PACT_CLAUDE to it in the same command");
    });

    it("replaces an existing pact connection's key at user and local scope, only after a key is entered", () => {
        const setup = buildSetupCommands(endpoint);
        for (const block of [setup.claudeBash, setup.t3Bash, setup.claudePowerShell, setup.t3PowerShell]) {
            const read = block.search(/Read-Host|read -r -s/);
            const local = block.indexOf("mcp remove pact --scope local");
            const user = block.indexOf("mcp remove pact --scope user");
            const add = block.indexOf("mcp add --transport http --scope user pact");
            expect(read).toBeGreaterThan(-1);
            expect(local).toBeGreaterThan(read);
            expect(user).toBeGreaterThan(local);
            expect(add).toBeGreaterThan(user);
            expect(block).not.toMatch(/--scope project/);
        }
        // Each subscription home gets all three commands, not just the first one.
        expect(setup.t3Bash).toContain("( export CLAUDE_CONFIG_DIR=");
        expect(setup.t3Bash).not.toMatch(/CLAUDE_CONFIG_DIR="\$pact_home" claude/);
        const prompt = buildInstallPrompt(endpoint);
        expect(prompt).not.toContain("Reuse an existing");
        expect(prompt).toContain("do not skip setup because pact already exists");
        expect(prompt).toContain("claude mcp remove pact --scope local");
        expect(prompt).toContain("never run `claude mcp get`");
    });

    it("explains the macOS Automation permission the Terminal launcher needs", () => {
        const prompt = buildInstallPrompt(endpoint);
        expect(prompt).toContain("System Settings > Privacy & Security > Automation");
        expect(prompt).toContain("-1743");
        expect(prompt).toContain("Do not change the permission yourself");
        expect(MAC_AUTOMATION_HELP).toContain("System Settings > Privacy & Security > Automation");
        expect(prompt).not.toContain("Authorization: Bearer pact_");
    });
});

// Use Git Bash on Windows, where bash on PATH can be a WSL launcher.
const windows = process.platform === "win32";
const bash = windows ? join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "bash.exe") : "/bin/bash";

describe.skipIf(windows && !existsSync(bash))("generated bash commands", () => {
    const url = "https://pact.example/o'brien?one=1&two=2";
    const setup = buildSetupCommands(url);
    const key = "synthetic ' $HOME $(false) \\end";
    const source = '[ -f "$HOME/.config/pact/env" ] && . "$HOME/.config/pact/env"';

    it.each(clients)("installs and rotates %s in an isolated home", client => {
        const home = mkdtempSync(join(tmpdir(), "pact install-"));
        try {
            const cli = client === "t3" ? "claude" : client;
            mkdirSync(join(home, ".claude-homes", "one"), { recursive: true });
            const stub = [
                "#!/bin/bash",
                'printf "%s\\0" "$@" >>"$HOME/calls"',
                'if [ "$2" = remove ]; then echo "$REMOVE_ERROR" >&2; exit 1; fi',
                'exit "$ADD_STATUS"',
            ].join("\n");
            writeFileSync(join(home, cli), stub, { mode: 0o700 });
            for (const rc of [".bashrc", ".zshrc"]) writeFileSync(join(home, rc), "# keep");
            const command = setup[`${client}Bash`];
            // Only the test copy uses stdin. Production input always comes from the person's tty.
            const run = (input: string, status: number, removeError: string) => {
                writeFileSync(join(home, "calls"), "");
                const script = 'export HOME="$PWD" PATH="$PWD:/usr/bin:/bin"\n' + command.replace(" </dev/tty", "").replace(" >/dev/tty", "");
                const result = spawnSync(bash, ["--noprofile", "--norc", "-c", script], {
                    cwd: home,
                    env: { NODE_ENV: "test", SystemRoot: process.env.SystemRoot, ADD_STATUS: String(status), REMOVE_ERROR: removeError },
                    input: input + "\n", encoding: "utf8", timeout: 10000,
                });
                expect(result.status, result.stderr).toBe(status);
                expect(result.stdout + result.stderr).not.toContain(input);
                return readFileSync(join(home, "calls"), "utf8").split("\0").slice(0, -1);
            };
            const first = run("first", 0, "Missing server");
            if (cli === "gemini") expect(first.slice(0, 7)).toEqual(["mcp", "remove", "--scope", "user", "pact", "mcp", "add"]);
            const calls = run(key, 17, "Unknown argument: scope");
            const header = `Authorization: Bearer ${key}`;
            if (cli === "codex") {
                expect(calls).toEqual(["mcp", "remove", "pact", "mcp", "add", "pact", "--url", url, "--bearer-token-env-var", "PACT_API_KEY"]);
                const file = join(home, ".config", "pact", "env");
                if (!windows) expect(statSync(file).mode & 0o777).toBe(0o600);
                expect(readFileSync(file, "utf8")).toBe(`export PACT_API_KEY='${key.replaceAll("'", "'\\''")}'\n`);
                for (const rc of [".bashrc", ".zshrc"]) expect(readFileSync(join(home, rc), "utf8")).toBe(`# keep\n${source}\n`);
            } else if (cli === "gemini") {
                expect(calls).toEqual(["mcp", "remove", "--scope", "user", "pact", "mcp", "remove", "pact",
                    "mcp", "add", "--scope", "user", "--transport", "http", "--header", header, "pact", url]);
            } else {
                expect(calls).toEqual(["mcp", "remove", "pact", "--scope", "local", "mcp", "remove", "pact", "--scope", "user",
                    "mcp", "add", "--transport", "http", "--scope", "user", "pact", url, "--header", header]);
            }
        } finally {
            rmSync(home, { recursive: true, force: true });
        }
    }, 30000);
});
