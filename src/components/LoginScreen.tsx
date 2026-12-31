"use client";
import { useState } from "react";
import { ArrowRight, LockKeyhole, Pause, Play, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/PasswordInput";
import { Label } from "@/components/ui/label";
import { PactLogo } from "@/components/PactLogo";
import { SynapseCloud } from "@/components/SynapseCloud";
import { ThemeToggle } from "@/components/ThemeProvider";

/** The form posts, here and in recovery, so that pressing its button before the page is ready cannot put what was typed
 *  in the address, and from there in history and server logs. */
export function LoginScreen() {
    const [error, setError] = useState("");
    const [pending, setPending] = useState(false);
    const [paused, setPaused] = useState(false);
    return <main className="login-page login-scene" data-paused={paused || undefined}>
        <SynapseCloud paused={paused} />
        <section className="login-story" aria-label="About PACT">
            <div className="login-story-top">
                <PactLogo />
                <div className="login-controls">
                    <button type="button" className="animation-toggle" onClick={() => setPaused(!paused)} aria-label={paused ? "Play background animation" : "Pause background animation"}>{paused ? <Play size={14} /> : <Pause size={14} />}</button>
                    <ThemeToggle />
                </div>
            </div>
            <div className="login-story-copy">
                <h1><span>Think together.</span> <em>Remember together.</em></h1>
                <p>One place for people and agents to share knowledge, make decisions and get the work done.</p>
            </div>
            <div className="login-story-bottom">
                <p className="network-legend"><span className="legend-person">People</span><span className="legend-agent">Agents</span><span className="legend-memory">Shared memory</span></p>
            </div>
        </section>
        <section className="login-panel" aria-labelledby="login-title">
            <div className="login-form-wrap">
                <p className="overline">The team&apos;s private workspace</p>
                <h2 id="login-title">Welcome back.</h2>
                <p className="login-intro">Sign in to see what the team has been working on.</p>
                <form className="login-form" method="post" onSubmit={async event => {
                    event.preventDefault(); setPending(true); setError("");
                    const data = new FormData(event.currentTarget);
                    try {
                        const response = await fetch("/api/users/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: data.get("email"), password: data.get("password") }) });
                        if (!response.ok) {
                            // A pause, a busy server or the wrong address for this workspace says what to do; anything else stays the same general message.
                            const refusal = [403, 429, 503].includes(response.status) ? await response.json().catch(() => null) as { errors?: { message?: string }[] } | null : null;
                            throw new Error(refusal?.errors?.[0]?.message ?? "Sign-in failed. Check your email and password.");
                        }
                        const path = new URLSearchParams(window.location.search).get("returnTo") || "/";
                        window.location.assign(path.startsWith("/") && !path.startsWith("//") && !/[\\\r\n]/.test(path) ? path : "/");
                    } catch (error) { setError(error instanceof Error ? error.message : "Sign-in failed."); setPending(false); }
                }}>
                    <div className="login-field"><Label htmlFor="email">Email</Label><Input id="email" name="email" type="email" placeholder="name@company.com" autoComplete="username" required disabled={pending} /></div>
                    <div className="login-field"><div className="password-label"><Label htmlFor="password">Password</Label><a href="/admin/forgot">Forgot password?</a></div>
                        <PasswordInput id="password" name="password" placeholder="Enter your password" autoComplete="current-password" required disabled={pending} />
                    </div>
                    {error && <p className="login-error" role="alert">{error}</p>}
                    <Button type="submit" size="lg" className="login-submit" disabled={pending}>{pending ? <><LoaderCircle className="animate-spin" size={17} />Signing in...</> : <>Sign in<ArrowRight size={18} /></>}</Button>
                </form>
                <p className="login-access-note"><LockKeyhole size={13} />Access is managed by a workspace administrator.</p>
            </div>
        </section>
    </main>;
}
