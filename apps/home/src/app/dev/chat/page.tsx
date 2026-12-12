import { notFound } from "next/navigation";
import { FAKE_CHAT } from "@/lib/config";
import { FakeChat } from "./fake-chat";

export const dynamic = "force-dynamic";
export const metadata = { title: "Fake chat · Game Night dev" };

export default function Page() {
  if (!FAKE_CHAT) notFound();
  return <FakeChat />;
}
