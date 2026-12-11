import { notFound } from "next/navigation";
import ChatPage from "../page";

// Must match CHAT_ID_PATTERN in ../page.tsx and generateChatId() in src/lib/utils.ts.
const CHAT_ID_PATTERN =
  /^aikit-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export default async function ChatRoute({
  params,
}: {
  params: Promise<{ chatId: string }>;
}) {
  const { chatId } = await params;
  let decoded = chatId;
  try {
    decoded = decodeURIComponent(chatId);
  } catch {
    notFound();
  }
  if (!CHAT_ID_PATTERN.test(decoded)) notFound();

  return <ChatPage />;
}
