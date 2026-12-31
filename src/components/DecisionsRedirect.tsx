import { redirect } from "next/navigation";

/** Review and Changes are both Decisions now. Old links keep working, and so do the filters
 *  and the selected decision that saved links carry in the query string. */
export default async function DecisionsRedirect({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(await searchParams)) for (const one of Array.isArray(value) ? value : value === undefined ? [] : [value]) query.append(key, one);
    const search = query.toString();
    redirect(search ? `/decisions?${search}` : "/decisions");
}
