import { notFound } from "next/navigation";
import { ResetPasswordScreen } from "@/components/AccountRecovery";

export default async function ResetPage({ params }: { params: Promise<{ token: string }> }) {
    const { token } = await params;
    if (!/^[0-9a-f]{40}$/.test(token)) notFound();
    return <ResetPasswordScreen token={token} />;
}
