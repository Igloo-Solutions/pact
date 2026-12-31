import { describe, expect, it } from "vitest";
import { buildAgentPrompt } from "./agent-prompt";

describe("agent prompt", () => {
    it("provides instance-specific instructions without credential-bearing setup", () => {
        const prompt = buildAgentPrompt("https://pact.example/mcp");
        expect(prompt).toContain("https://pact.example/mcp");
        expect(prompt).not.toContain("Authorization:");
        expect(prompt).not.toContain("mcpServers");
        expect(prompt).toContain("source system remains authoritative until the operator accepts cutover");
        expect(prompt).toContain("explicitly enabled wiki:approve grant");
        expect(prompt).toContain("obtain the sponsor's instruction first");
    });
    it("routes agent coordination through PACT inboxes, feeds and task comments", () => {
        const prompt = buildAgentPrompt("https://pact.example/mcp");
        expect(prompt).toContain("notifications.list");
        expect(prompt).toContain("tasks.events");
        expect(prompt).toContain("@handle");
        expect(prompt).toContain("do not also message outside PACT");
    });
});
