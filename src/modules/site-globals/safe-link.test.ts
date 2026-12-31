import { describe, expect, it } from "vitest";
import { safeLink } from "./repository";

describe("setup guide link", () => {
    it("keeps web addresses and paths on this instance", () => {
        expect(safeLink(" https://wiki.example/knowledge?id=1 ")).toBe("https://wiki.example/knowledge?id=1");
        expect(safeLink("http://wiki.example/guide")).toBe("http://wiki.example/guide");
        expect(safeLink("/knowledge?id=6a6c0afb")).toBe("/knowledge?id=6a6c0afb");
    });
    it("refuses scripts, other schemes and protocol-relative addresses", () => {
        for (const value of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,x", "file:///etc/passwd", "//evil.example/x", "/\\evil.example", "/\t/evil.example", "/guide\nx","wiki.example/guide", "", null, 42]) expect(safeLink(value)).toBeNull();
    });
});
