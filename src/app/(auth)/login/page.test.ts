import { afterEach, expect, it, vi } from "vitest";
import { generateMetadata } from "./page";

afterEach(() => vi.unstubAllEnvs());

it("keeps the sign-in page out of search results and names this workspace's own address", () => {
    vi.stubEnv("WIKI_PUBLIC_ORIGIN", "https://wiki.example.com/");
    expect(generateMetadata()).toEqual({
        robots: { index: false, follow: true },
        alternates: { canonical: "https://wiki.example.com/login" },
    });
});
