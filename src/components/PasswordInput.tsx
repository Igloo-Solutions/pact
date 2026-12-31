"use client";

import { useState, type ComponentProps } from "react";
import { Eye, EyeOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function PasswordInput({ visibilityLabel = "password", ...props }: Omit<ComponentProps<typeof Input>, "type"> & { visibilityLabel?: string }) {
    const [visible, setVisible] = useState(false);
    return <div className="password-input">
        <Input {...props} type={visible ? "text" : "password"} />
        <Button type="button" variant="ghost" size="icon" disabled={props.disabled} aria-controls={props.id}
            aria-label={`${visible ? "Hide" : "Show"} ${visibilityLabel}`} aria-pressed={visible} onClick={() => setVisible(current => !current)}>
            {visible ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}
        </Button>
    </div>;
}
