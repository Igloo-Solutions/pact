"use client";
import { useState, type FormEvent } from "react";
import { LoaderCircle, LockKeyhole } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/PasswordInput";
import { Label } from "@/components/ui/label";
import { PactLogo } from "@/components/PactLogo";
import { ThemeToggle } from "@/components/ThemeProvider";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/lib/password-rules";

function Panel({ title, intro, children }: { title: string; intro: string; children: React.ReactNode }) {
    return <main className="login-page recovery-page">
        <section className="login-panel" aria-labelledby="recovery-title">
            <div className="login-panel-top"><span className="login-mobile-brand"><PactLogo /></span><ThemeToggle /></div>
            <div className="login-form-wrap">
                <div className="login-form-icon"><LockKeyhole size={22} strokeWidth={1.5} /></div>
                <p className="overline">Account recovery</p>
                <h2 id="recovery-title">{title}</h2>
                <p className="login-intro">{intro}</p>
                {children}
            </div>
            <footer className="login-panel-footer"><span>Shared memory for teams and agents.</span><span>Built on PACT</span></footer>
        </section>
    </main>;
}

async function post(path: string, body: unknown): Promise<{ ok: boolean; message: string }> {
    const response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await response.json().catch(() => ({})) as { errors?: { message?: string }[] };
    return { ok: response.ok, message: data.errors?.[0]?.message ?? (response.ok ? "" : `Request failed (${response.status})`) };
}

/** Ask for a recovery email. The reply never says whether the address has an account. */
export function ForgotPasswordScreen() {
    const [state, setState] = useState<{ pending: boolean; sent: boolean; error: string }>({ pending: false, sent: false, error: "" });
    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault(); setState({ pending: true, sent: false, error: "" });
        const result = await post("/api/users/forgot-password", { email: new FormData(event.currentTarget).get("email") });
        setState({ pending: false, sent: result.ok, error: result.ok ? "" : result.message });
    }
    return <Panel title="Forgot your password?" intro="Enter your email. If it belongs to an account, a link to choose a new password is sent to it.">
        {state.sent ? <p className="login-intro">If that address has an account, a recovery link is on its way. It works for one hour. If nothing arrives, ask a workspace administrator for a recovery link.</p>
            : <form className="login-form" method="post" onSubmit={submit}>
                <div className="login-field"><Label htmlFor="email">Email</Label><Input id="email" name="email" type="email" autoComplete="username" required disabled={state.pending} /></div>
                {state.error && <p className="login-error" role="alert">{state.error}</p>}
                <Button type="submit" size="lg" className="login-submit" disabled={state.pending}>{state.pending ? <><LoaderCircle className="animate-spin" size={17} />Sending…</> : "Send recovery link"}</Button>
            </form>}
        <p className="login-access-note"><a href="/login">Back to sign in</a></p>
    </Panel>;
}

/** Choose a new password with the emailed token. Success signs the member in. */
export function ResetPasswordScreen({ token }: { token: string }) {
    const [state, setState] = useState<{ pending: boolean; error: string }>({ pending: false, error: "" });
    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        if (form.get("password") !== form.get("confirm")) { setState({ pending: false, error: "The two passwords do not match." }); return; }
        setState({ pending: true, error: "" });
        const result = await post("/api/users/reset-password", { token, password: form.get("password") });
        if (result.ok) { window.location.assign("/"); return; }
        setState({ pending: false, error: result.message });
    }
    return <Panel title="Choose a new password" intro={`At least ${PASSWORD_MIN_LENGTH} characters. Saving it signs you in here and signs you out everywhere else.`}>
        <form className="login-form" method="post" onSubmit={submit}>
            <div className="login-field"><Label htmlFor="password">New password</Label><PasswordInput id="password" name="password" visibilityLabel="new password" minLength={PASSWORD_MIN_LENGTH} maxLength={PASSWORD_MAX_LENGTH} autoComplete="new-password" required disabled={state.pending} /></div>
            <div className="login-field"><Label htmlFor="confirm">Repeat the new password</Label><PasswordInput id="confirm" name="confirm" visibilityLabel="repeated password" minLength={PASSWORD_MIN_LENGTH} maxLength={PASSWORD_MAX_LENGTH} autoComplete="new-password" required disabled={state.pending} /></div>
            {state.error && <p className="login-error" role="alert">{state.error}</p>}
            <Button type="submit" size="lg" className="login-submit" disabled={state.pending}>{state.pending ? <><LoaderCircle className="animate-spin" size={17} />Saving…</> : "Save password"}</Button>
        </form>
        <p className="login-access-note"><a href="/admin/forgot">Request a new link</a></p>
    </Panel>;
}

/** First administrator on an empty installation. The server refuses once any account exists. */
export function FirstAdminScreen() {
    const [state, setState] = useState<{ pending: boolean; error: string }>({ pending: false, error: "" });
    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        if (form.get("password") !== form.get("confirm")) { setState({ pending: false, error: "The two passwords do not match." }); return; }
        setState({ pending: true, error: "" });
        const result = await post("/api/users/first-admin", { email: form.get("email"), password: form.get("password") });
        if (result.ok) { window.location.assign("/"); return; }
        setState({ pending: false, error: result.message });
    }
    return <Panel title="Create the first administrator" intro="This installation has no accounts yet. The first account is an administrator who then adds members.">
        <form className="login-form" method="post" onSubmit={submit}>
            <div className="login-field"><Label htmlFor="email">Email</Label><Input id="email" name="email" type="email" autoComplete="username" required disabled={state.pending} /></div>
            <div className="login-field"><Label htmlFor="password">Password</Label><PasswordInput id="password" name="password" minLength={PASSWORD_MIN_LENGTH} maxLength={PASSWORD_MAX_LENGTH} autoComplete="new-password" required disabled={state.pending} /></div>
            <div className="login-field"><Label htmlFor="confirm">Repeat the password</Label><PasswordInput id="confirm" name="confirm" visibilityLabel="repeated password" minLength={PASSWORD_MIN_LENGTH} maxLength={PASSWORD_MAX_LENGTH} autoComplete="new-password" required disabled={state.pending} /></div>
            {state.error && <p className="login-error" role="alert">{state.error}</p>}
            <Button type="submit" size="lg" className="login-submit" disabled={state.pending}>{state.pending ? <><LoaderCircle className="animate-spin" size={17} />Creating…</> : "Create administrator"}</Button>
        </form>
    </Panel>;
}
