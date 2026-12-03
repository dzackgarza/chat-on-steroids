"use client";

import { SettingsPanel } from "@/components/assistant-ui/elements/settings-panel";
import { Thread } from "@/components/assistant-ui/elements/thread.aui";
import { ThreadListSection } from "@/components/assistant-ui/elements/thread-list.aui";
import { ThreadSearch } from "@/components/assistant-ui/elements/thread-search";
import { ThreadListSidebar } from "@/components/assistant-ui/elements/threadlist-sidebar.aui";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { useEffect, useState } from "react";
import { api, useLibrary, type Summary } from "@/app/library";

function Search() {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Summary[]>([]);
  const [activeId, setActiveId] = useState("");
  const open = useLibrary((s) => s.open);

  useEffect(() => {
    const text = query.trim();
    if (!text) return setFound([]);
    const timer = setTimeout(
      () =>
        void api<{ items: Summary[] }>(
          `/api/search?q=${encodeURIComponent(text)}`,
        ).then(({ items }) => setFound(items)),
      200,
    );
    return () => clearTimeout(timer);
  }, [query]);

  return (
    <ThreadSearch
      className="max-w-none"
      threads={found.map((item) => ({
        ...item,
        group: item.archived ? "Archived" : "Chats",
        preview: item.fragment ?? "",
      }))}
      query={query}
      activeId={activeId}
      onQueryChange={setQuery}
      onActiveChange={setActiveId}
      onSelect={(id) => void open(id)}
    />
  );
}

function Settings() {
  const dark = useLibrary((s) => s.dark);
  const ctrlEnter = useLibrary((s) => s.ctrlEnter);

  return (
    <>
      <SettingsPanel
        className="max-w-none"
        toggles={[
          {
            key: "dark",
            label: "Dark theme",
            detail: "Show light text on a dark page.",
            on: dark,
          },
          {
            key: "ctrlEnter",
            label: "Send with Ctrl+Enter",
            detail: "Enter then starts a new line.",
            on: ctrlEnter,
          },
        ]}
        onToggle={(key) =>
          useLibrary.setState(
            key === "dark" ? { dark: !dark } : { ctrlEnter: !ctrlEnter },
          )
        }
      />
      <div className="flex max-h-72 flex-col gap-0.5 overflow-y-auto">
        <ThreadListSection label="Archived chats" list="archived" archived />
      </div>
    </>
  );
}

export default function Home() {
  const [dialog, setDialog] = useState<"search" | "settings" | null>(null);
  const selected = useLibrary((s) => s.selected);
  const title = useLibrary((s) => s.chat?.title);

  useEffect(() => setDialog(null), [selected]);

  return (
    <SidebarProvider>
      <div className="flex h-dvh w-full pr-0.5">
        <ThreadListSidebar
          onSearch={() => setDialog("search")}
          onSettings={() => setDialog("settings")}
        />
        <SidebarInset>
          <header className="flex h-16 shrink-0 items-center gap-2 border-b px-4">
            <SidebarTrigger />
            <h1 className="truncate text-sm font-medium">{title}</h1>
          </header>
          <div className="flex-1 overflow-hidden">
            <Thread />
          </div>
        </SidebarInset>
      </div>
      <Dialog
        open={dialog !== null}
        onOpenChange={(open) => !open && setDialog(null)}
      >
        <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-xl">
          <DialogTitle>
            {dialog === "search" ? "Search chats" : "Settings"}
          </DialogTitle>
          {dialog === "search" ? <Search /> : <Settings />}
        </DialogContent>
      </Dialog>
    </SidebarProvider>
  );
}
