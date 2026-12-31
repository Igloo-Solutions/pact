import Link from "next/link";
import { WikiShell } from "@/components/WikiShell";
import { NotificationSettingsClient } from "@/components/pact/NotificationSettingsClient";
import { EmailSettingsClient } from "@/components/pact/EmailSettingsClient";
import { KeepHashInView } from "@/components/pact/KeepHashInView";
import { PageHeader } from "@/components/pact/PageHeader";
import { SettingsSection } from "@/components/settings/kit";
export default function NotificationSettingsPage() {
    return <WikiShell currentPath="/account/notifications"><main className="pact-page settings-page account-page">
        <PageHeader title="Notification settings" lede={<>What reaches you, and where. These choices are yours alone and follow you to every device. <Link href="/notifications">Open notifications</Link></>} />
        <SettingsSection title="In the app" description="The bell, the inbox and pop-ups. Everything starts on, and what you mute stays in All history."><NotificationSettingsClient /></SettingsSection>
        <SettingsSection id="email" title="Email" description="Only the daily summary starts on. Turn on anything else you want in your inbox."><EmailSettingsClient /></SettingsSection>
        <KeepHashInView id="email" />
    </main></WikiShell>;
}
