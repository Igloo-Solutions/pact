"use client";

import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

/** One setting group: what it is on the left, the controls on the right. Narrow windows stack the two. */
export function SettingsSection({ title, description, id, children, className }: { title: React.ReactNode; description?: React.ReactNode; id?: string; children: React.ReactNode; className?: string }) {
    return <section className={cn("set-section", className)} id={id} aria-label={typeof title === "string" ? title : undefined}>
        <header><h2>{title}</h2>{description && <p>{description}</p>}</header>
        <div className="set-body">{children}</div>
    </section>;
}

/** A label above its control, with help or a problem below. The control is the label's child, so it needs no id. */
export function Field({ label, hint, error, optional, children, className }: { label: React.ReactNode; hint?: React.ReactNode; error?: React.ReactNode; optional?: boolean; children: React.ReactNode; className?: string }) {
    return <div className={cn("field", className)}>
        <label><span className="field-label">{label}{optional && <em>Optional</em>}</span>{children}</label>
        {error ? <small className="field-error">{error}</small> : hint && <small>{hint}</small>}
    </div>;
}

type BoxProps = Omit<React.ComponentProps<"input">, "type">;
/** On or off, saved with the form or at once. Still a checkbox, so a form and a screen reader treat it as one. */
export function SwitchRow({ label, hint, className, ...input }: BoxProps & { label: React.ReactNode; hint?: React.ReactNode }) {
    return <label className={cn("switch-row", className)}><span><strong>{label}</strong>{hint && <small>{hint}</small>}</span><input type="checkbox" className="switch" {...input} /></label>;
}
export function CheckRow({ label, hint, tag, className, ...input }: BoxProps & { label: React.ReactNode; hint?: React.ReactNode; tag?: React.ReactNode }) {
    return <label className={cn("check-row", className)}><input type="checkbox" className="check" {...input} /><span><strong>{label}</strong>{hint && <small>{hint}</small>}</span>{tag && <code>{tag}</code>}</label>;
}

/** A few choices that exclude each other, all visible. */
export function Segmented<T extends string>({ name, label, value, options, onChange, className }: { name: string; label: string; value: T | null; options: readonly { value: T; label: React.ReactNode }[]; onChange: (value: T) => void; className?: string }) {
    return <div className={cn("segmented", className)} role="radiogroup" aria-label={label}>
        {options.map(option => <label key={option.value} className={value === option.value ? "is-on" : undefined}><input type="radio" name={name} value={option.value} checked={value === option.value} onChange={() => onChange(option.value)} />{option.label}</label>)}
    </div>;
}

export function CopyButton({ value, label = "Copy", variant = "outline" }: { value: string; label?: string; variant?: "outline" | "default" | "ghost" }) {
    const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
    return <Button type="button" size="sm" variant={variant} className="copy-button" aria-live="polite" onClick={async () => {
        try { await navigator.clipboard.writeText(value); setState("copied"); } catch { setState("failed"); }
        window.setTimeout(() => setState("idle"), 1800);
    }}>{state === "copied" ? <Check /> : <Copy />}{state === "copied" ? "Copied" : state === "failed" ? "Select and copy it" : label}</Button>;
}

/** A value to take somewhere else, such as an address. */
export function CopyValue({ value, label }: { value: string; label: string }) {
    return <div className="copy-value"><span>{label}</span><code>{value}</code><CopyButton value={value} /></div>;
}

/** Says what will happen in full before anything that cannot be undone. */
export function ConfirmDialog({ open, title, children, confirmLabel, busyLabel, onConfirm, onOpenChange }: { open: boolean; title: string; children: React.ReactNode; confirmLabel: string; busyLabel: string; onConfirm: () => Promise<void>; onOpenChange: (open: boolean) => void }) {
    const [busy, setBusy] = useState(false);
    return <Dialog open={open} onOpenChange={next => { if (!busy) onOpenChange(next); }}>
        <DialogContent className="confirm-dialog" showCloseButton={false}>
            <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription asChild><div>{children}</div></DialogDescription></DialogHeader>
            <DialogFooter>
                <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>Cancel</Button>
                <Button type="button" variant="destructive" disabled={busy} onClick={async () => { setBusy(true); try { await onConfirm(); } finally { setBusy(false); } }}>{busy ? busyLabel : confirmLabel}</Button>
            </DialogFooter>
        </DialogContent>
    </Dialog>;
}

/** What a save did, kept in view on a long page. Success clears itself; a problem stays until the next save. */
export function SaveStatus({ notice, error, onDone }: { notice: string; error: string; onDone: () => void }) {
    useEffect(() => { if (!notice) return; const timer = window.setTimeout(onDone, 5000); return () => window.clearTimeout(timer); }, [notice, onDone]);
    if (!notice && !error) return null;
    return <div className="save-status">{error ? <p role="alert">{error}<button type="button" className="text-button" onClick={onDone}>Dismiss</button></p> : <p role="status"><Check size={16} />{notice}</p>}</div>;
}
