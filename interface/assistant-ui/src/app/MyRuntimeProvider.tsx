"use client";

import type { AppendMessage, ThreadMessage } from "@assistant-ui/react";
import {
  AssistantRuntimeProvider,
  ExportedMessageRepository,
  useExternalStoreRuntime,
} from "@assistant-ui/react";
import { useEffect, useMemo } from "react";
import { api, useLibrary } from "@/app/library";

export function MyRuntimeProvider({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const { lists, selected, chat, headId, dark, load, open, send } =
    useLibrary();

  useEffect(() => {
    for (const list of ["pinned", "recents", "archived"]) void load(list);
    void api<{ items: { id: string; name: string }[] }>("/api/projects").then(
      ({ items }) => useLibrary.setState({ projects: items }),
    );
  }, [load]);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);

  const messageRepository = useMemo(
    () =>
      ExportedMessageRepository.fromBranchableArray(
        (chat?.messages ?? []).map(({ id, parentId, role, text }) => ({
          parentId,
          message: { id, role, content: [{ type: "text" as const, text }] },
        })),
        { headId },
      ),
    [chat, headId],
  );

  const { threads, archivedThreads } = useMemo(() => {
    const { archived, ...regular } = lists;
    const shown = new Map(
      Object.values(regular)
        .flatMap((page) => page.items)
        .map(({ id, title }) => [
          id,
          { id, title, status: "regular" as const },
        ]),
    );
    if (selected && !archived?.items.some(({ id }) => id === selected))
      shown.set(selected, {
        id: selected,
        title: shown.get(selected)?.title ?? chat?.title ?? "",
        status: "regular",
      });
    return {
      threads: [...shown.values()],
      archivedThreads: (archived?.items ?? []).map(({ id, title }) => ({
        id,
        title,
        status: "archived" as const,
      })),
    };
  }, [lists, selected, chat]);

  const onNew = async (message: AppendMessage) => {
    if (message.content.length !== 1 || message.content[0]?.type !== "text")
      throw new Error("Only text content is supported");
    const { text } = message.content[0];
    if (!(await send(text))) runtime.thread.composer.setText(text);
  };

  const runtime = useExternalStoreRuntime<ThreadMessage>({
    messageRepository,
    isLoading: selected !== null && chat === null,
    setMessages: (messages) =>
      useLibrary.setState({ headId: messages.at(-1)?.id ?? null }),
    onNew,
    adapters: {
      threadList: {
        threadId: selected ?? undefined,
        threads,
        archivedThreads,
        onSwitchToThread: open,
        onSwitchToNewThread: () => open(null),
      },
    },
  });

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      {children}
    </AssistantRuntimeProvider>
  );
}
