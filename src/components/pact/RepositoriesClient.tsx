"use client";
import { PageHeader } from "./PageHeader";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { useWorkspace } from "./workspace-data";
import { RepositorySettings } from './RepositorySettings';

/** The code this project builds from. Repositories belong to the project, so there is nothing to pick
 *  between: every member sees the same connections, and a pull request lists the work pointing at it
 *  from whichever board that work lives on. */
export function RepositoriesClient(){
    const admin = useWorkspace().me.role === "admin";
    return <main className="pact-page">
        <PageHeader title="Repositories" lede={<>Follow the code changes associated with this project. A connected repository belongs to the project, so a task on any board can link a pull request to it. <a href="/architecture">Architecture</a> shows where each one runs.</>} actions={admin && <Button asChild variant="outline"><Link href="/admin/github">Manage repository connections</Link></Button>} />
        <RepositorySettings admin={false}/>
    </main>;
}
