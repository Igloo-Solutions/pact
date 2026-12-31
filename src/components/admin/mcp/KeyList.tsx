"use client";

import { Copy, MoreHorizontal, Pencil, RotateCcw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { accessSummary, expiryLabel, keyState, type KeyState, type Role } from "./key-access";
import { ago, when, type ApiKey, type BoardOption } from "./shared";

export const STATE_LABEL: Record<KeyState, string> = { active: "Active", never: "Active", soon: "Ends soon", expired: "Expired", revoked: "Revoked" };
export function boardSummary(key: ApiKey, boards: BoardOption[]): string {
    if (key.allBoards) return "Every board";
    const names = (key.boardIds ?? []).map(id => boards.find(board => board.id === id)?.name).filter(Boolean) as string[];
    return !names.length ? "No boards" : names.length === 1 ? names[0] : `${names.length} boards`;
}

export function KeyList({ keys, boards, sponsorName, sponsorRole, showSponsor, onEdit, onRenew, onDuplicate, onRevoke }: {
    keys: ApiKey[]; boards: BoardOption[]; sponsorName: (key: ApiKey) => string; sponsorRole: (key: ApiKey) => Role; showSponsor?: boolean;
    onEdit: (key: ApiKey) => void; onRenew: (key: ApiKey) => void; onDuplicate: (key: ApiKey) => void; onRevoke: (key: ApiKey) => void;
}) {
    return <ul className="key-list">
        {keys.map(key => {
            const state = keyState(key), live = state !== "revoked";
            return <li key={key.id} className={`key-row is-${state}`}>
                <div className="key-name">
                    {live ? <button type="button" onClick={() => onEdit(key)}>{key.name}</button> : <strong>{key.name}</strong>}
                    <small>{key.agentHandle ? <span className="agent-handle">@{key.agentHandle}</span> : <span>Acts as {showSponsor ? sponsorName(key) : "you"}</span>}{showSponsor && key.agentHandle && <span>for {sponsorName(key)}</span>}</small>
                </div>
                <dl>
                    <div className="key-access"><dt>Can do</dt><dd title={key.scopes.join(", ")}>{accessSummary(key.scopes, sponsorRole(key))}<small title={key.allBoards ? undefined : (key.boardIds ?? []).map(id => boards.find(board => board.id === id)?.name).filter(Boolean).join(", ")}>{boardSummary(key, boards)}</small></dd></div>
                    <div><dt>Expires</dt><dd title={key.expiresAt ? when(key.expiresAt) : undefined}>{state === "revoked" ? <span className="key-state">Revoked</span> : state === "expired" ? <span className="key-state">Expired</span> : <span className={state === "soon" ? "key-state" : undefined}>{expiryLabel(key)}</span>}{state === "expired" && <small>{expiryLabel(key)}</small>}{state === "revoked" && <small>{ago(key.revokedAt)}</small>}</dd></div>
                    <div><dt>Last used</dt><dd title={key.lastUsedAt ? when(key.lastUsedAt) : undefined}>{ago(key.lastUsedAt, "Not yet")}<small title={when(key.createdAt)}>Made {ago(key.createdAt).toLowerCase().replace(/^([a-z]{3}) (\d)/, (_, month: string, digit: string) => `${month[0].toUpperCase()}${month.slice(1)} ${digit}`)}</small></dd></div>
                </dl>
                <div className="key-actions">
                    {(state === "expired" || state === "soon") && <Button type="button" size="sm" variant="outline" onClick={() => onRenew(key)}><RotateCcw />Renew</Button>}
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild><Button type="button" size="icon-sm" variant="ghost" aria-label={`Actions for ${key.name}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="row-menu">
                            {live && <DropdownMenuItem onSelect={() => onEdit(key)}><Pencil />Edit</DropdownMenuItem>}
                            <DropdownMenuItem onSelect={() => onDuplicate(key)}><Copy />Create one like it</DropdownMenuItem>
                            {live && <><DropdownMenuSeparator /><DropdownMenuItem className="is-danger" onSelect={() => onRevoke(key)}><Trash2 />Revoke</DropdownMenuItem></>}
                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>
            </li>;
        })}
    </ul>;
}
