"use client";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Avatar } from "./Avatar";

const maxChars = 40000;
/** Downscale a chosen image to a small square JPEG data URL that fits the stored limit. */
export async function imageToAvatar(file: File): Promise<string> {
    const bitmap = await createImageBitmap(file);
    const side = Math.min(bitmap.width, bitmap.height);
    for (const [size, quality] of [[128, 0.85], [96, 0.8], [72, 0.72], [56, 0.6]] as const) {
        const canvas = document.createElement("canvas"); canvas.width = size; canvas.height = size;
        const context = canvas.getContext("2d"); if (!context) throw new Error("Image processing is unavailable in this browser");
        context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size);
        const url = canvas.toDataURL("image/jpeg", quality);
        if (url.length <= maxChars) return url;
    }
    throw new Error("That image cannot be reduced enough; choose a simpler one");
}

export function ProfileDialog({ userId, email, displayName, avatar }: { userId: string; email: string; displayName?: string | null; avatar?: string | null }) {
    const dialog = useRef<HTMLDialogElement>(null);
    const [name, setName] = useState(displayName ?? ""), [picture, setPicture] = useState<string | null>(avatar ?? null), [error, setError] = useState(""), [busy, setBusy] = useState(false);
    const save = async () => {
        setBusy(true); setError("");
        try {
            const response = await fetch(`/api/users/${userId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ displayName: name.trim() || null, avatar: picture }) });
            if (!response.ok) { const body = await response.json().catch(() => ({})) as { errors?: { message?: string }[] }; throw new Error(body.errors?.[0]?.message ?? `Save failed (${response.status})`); }
            window.location.reload();
        } catch (e) { setError(e instanceof Error ? e.message : "Save failed"); setBusy(false); }
    };
    return <>
        <button type="button" className="user-menu-link" onClick={() => dialog.current?.showModal()}>Edit profile</button>
        <dialog ref={dialog} className="profile-dialog" aria-label="Edit profile">
            <form onSubmit={e => { e.preventDefault(); void save(); }}>
                <h2>Your profile</h2>
                <div className="profile-preview"><Avatar person={{ id: userId, email, displayName: name, avatar: picture }} size={56} /><span className="muted">{email}</span></div>
                <label>Display name<input type="text" maxLength={80} value={name} placeholder="How your name appears on tasks" onChange={e => setName(e.target.value)} /></label>
                <label>Profile picture<input type="file" accept="image/png,image/jpeg,image/webp" onChange={async e => { const file = e.target.files?.[0]; if (!file) return; setError(""); try { setPicture(await imageToAvatar(file)); } catch (err) { setError(err instanceof Error ? err.message : "Could not read the image"); } }} /></label>
                {picture && <Button type="button" variant="outline" onClick={() => setPicture(null)}>Remove picture</Button>}
                <p role="alert">{error}</p>
                <div className="profile-actions"><Button type="button" variant="outline" onClick={() => dialog.current?.close()}>Cancel</Button><Button variant="outline" disabled={busy}>Save profile</Button></div>
            </form>
        </dialog>
    </>;
}
