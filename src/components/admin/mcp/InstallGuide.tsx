"use client";

import { useMemo, useState } from "react";
import { ArrowUpRight, KeyRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CopyButton, Segmented } from "@/components/settings/kit";
import { buildAgentPrompt } from "@/mcp/agent-prompt";
import { MAC_AUTOMATION_HELP, buildInstallPrompt, buildSetupCommands } from "@/mcp/install-prompt";

function Code({ title, value, label, tall }: { title: string; value: string; label?: string; tall?: boolean }) {
    return <figure className={`code-block${tall ? " is-tall" : ""}`}><figcaption><span>{title}</span><CopyButton value={value} label={label} /></figcaption><pre tabIndex={0}>{value}</pre></figure>;
}
const CLIENTS = [{ value: "claude", label: "Claude Code" }, { value: "codex", label: "Codex CLI" }, { value: "gemini", label: "Gemini CLI" }, { value: "t3", label: "T3 Code" }, { value: "cursor", label: "Cursor" }] as const;
type Client = (typeof CLIENTS)[number]["value"];

export function InstallGuide({ mcpUrl, setupGuideUrl, admin, token, hasKey, onCreateKey }: { mcpUrl: string; setupGuideUrl: string | null; admin: boolean; token: string | null; hasKey: boolean; onCreateKey: () => void }) {
    const [client, setClient] = useState<Client>("claude");
    const setup = useMemo(() => buildSetupCommands(mcpUrl), [mcpUrl]);
    const agentPrompt = useMemo(() => buildAgentPrompt(mcpUrl), [mcpUrl]);
    const installPrompt = useMemo(() => buildInstallPrompt(mcpUrl), [mcpUrl]);
    const cursor = useMemo(() => JSON.stringify({ mcpServers: { pact: { url: mcpUrl, headers: { Authorization: "Bearer paste_key_in_private_client_config" } } } }, null, 2), [mcpUrl]);
    return <section className="install" aria-label="Install">
        {setupGuideUrl && <aside className="callout"><div><strong>New to connecting an agent?</strong><p>Your team has a step-by-step guide for people who are not developers.</p></div><Button asChild variant="outline"><a href={setupGuideUrl} target="_blank" rel="noopener noreferrer">Open the team setup guide<ArrowUpRight /></a></Button></aside>}
        <ol className="steps">
            <li><div className="step-text"><h2>Get a key</h2><p>{token ? "This is the key you just made. It is gone once you leave this page." : hasKey ? "Use a key you already have, or create one for this machine so you can revoke it on its own." : "The agent signs in with a key. Create one for each machine, so you can revoke it on its own."}</p></div>
                {token ? <div className="key-token"><code>{token}</code><CopyButton value={token} label="Copy key" variant="default" /></div> : <Button type="button" variant={hasKey ? "outline" : "default"} onClick={onCreateKey}><KeyRound />Create a key</Button>}</li>
            <li><div className="step-text"><h2>Paste this into your agent</h2><p>It contains no key. On macOS and Windows, Claude Code, T3 Code, Codex CLI and Gemini CLI open a separate terminal that asks for the key. On Linux, run the command for your client below.</p></div>
                <Code title="Install prompt for any agent" value={installPrompt} label="Copy prompt" tall />
                <details className="quiet-details"><summary>If the terminal does not open, or to keep the key off the command line</summary><p>{MAC_AUTOMATION_HELP}</p><p>Claude Code, T3 Code and Gemini CLI pass the key in a header during setup. Local tools that record process arguments can see it.</p></details></li>
            <li><div className="step-text"><h2>Enter the key and reconnect</h2><p>Copy the key into the terminal&apos;s hidden prompt, never into the chat. Then reconnect the agent and ask it what is waiting for you in PACT.</p></div></li>
        </ol>

        <section className="install-more" aria-label="Set up one client yourself">
            <header><h2>Set up one client yourself</h2><p>Run these in your own terminal. Each one asks for the key without showing it.</p></header>
            <Segmented name="client" label="Client" value={client} onChange={setClient} options={CLIENTS} />
            {client === "claude" && <><p>Adds PACT at user scope, for every folder. Check it with <code>/mcp</code> in Claude Code.</p><Code title="Claude Code, bash on macOS or Linux" value={setup.claudeBash} /><Code title="Claude Code, PowerShell" value={setup.claudePowerShell} /></>}
            {client === "codex" && <><p>On macOS and Linux, setup saves <code>PACT_API_KEY</code> in <code>~/.config/pact/env</code> and loads it from your shell startup files, which the desktop app may skip. On Windows it saves the variable for your account. Open a new terminal before starting Codex.</p><Code title="Codex CLI, bash on macOS or Linux" value={setup.codexBash} /><Code title="Codex CLI, PowerShell" value={setup.codexPowerShell} /></>}
            {client === "gemini" && <><p>Saves the connection in your user settings. Check it with <code>gemini mcp list</code>.</p><Code title="Gemini CLI, bash on macOS or Linux" value={setup.geminiBash} /><Code title="Gemini CLI, PowerShell" value={setup.geminiPowerShell} /></>}
            {client === "t3" && <><p>T3 Code keeps one Claude configuration home per connected subscription under <code>~/.claude-homes</code>. This adds PACT to each at user scope. Start a new thread afterwards.</p><Code title="T3 Code, every subscription, bash on macOS or Linux" value={setup.t3Bash} /><Code title="T3 Code, every subscription, PowerShell" value={setup.t3PowerShell} /></>}
            {client === "cursor" && <><p>Merge this into <code>~/.cursor/mcp.json</code> and keep the servers already there. Replace the placeholder with your key in your editor, then turn PACT on in Cursor&apos;s MCP settings.</p><Code title="Cursor configuration" value={cursor} /></>}
            <p className="form-note">Other clients need Streamable HTTP and an Authorization bearer header. An existing <code>living-prd</code> connection keeps working; update it rather than adding a second one. Guides: <a href="https://code.claude.com/docs/en/mcp">Claude Code</a>, <a href="https://developers.openai.com/codex/mcp">Codex CLI</a>, <a href="https://geminicli.com/docs/tools/mcp-server/">Gemini CLI</a>, <a href="https://t3.gg/code">T3 Code</a>, <a href="https://cursor.com/docs/mcp">Cursor</a>.</p>
        </section>

        <details className="quiet-details"><summary>Agent instructions only, without the key</summary><p>For an agent that is already connected. This text contains no key.</p><Code title="PACT agent instructions" value={agentPrompt} label="Copy instructions" tall /></details>
        {admin && !setupGuideUrl && <p className="form-note">Have your own guide for people who are not developers? Link it here from <a href="/admin/settings">Branding</a>.</p>}
    </section>;
}
