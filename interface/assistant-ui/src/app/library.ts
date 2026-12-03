import { create } from "zustand";
import { persist } from "zustand/middleware";

export type Summary = {
  id: string;
  title: string;
  projectId: string | null;
  pinned: boolean;
  archived: boolean;
  fragment?: string | null;
};
type Page = { items: Summary[]; nextOffset: number | null };
type Chat = {
  id: string;
  title: string | null;
  currentId: string | null;
  messages: {
    id: string;
    parentId: string | null;
    role: "user" | "assistant";
    text: string;
  }[];
};
type Library = {
  lists: Record<string, Page>;
  projects: { id: string; name: string }[];
  selected: string | null;
  chat: Chat | null;
  headId: string | null;
  sendAnswer: string | null;
  dark: boolean;
  ctrlEnter: boolean;
  load: (list: string) => Promise<void>;
  open: (id: string | null) => Promise<void>;
  send: (text: string) => Promise<boolean>;
};

const nonce = document.querySelector<HTMLMetaElement>(
  'meta[name="cos-chat-nonce"]',
)!.content;
const listPaths: Record<string, string> = {
  pinned: "/api/list?pinned=true",
  recents: "/api/list?pinned=false&project=none",
  archived: "/api/list?archived=true",
};

export async function api<T>(path: string, body?: object): Promise<T> {
  const response = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: { "x-cos-chat": nonce, "content-type": "application/json" },
    body: body && JSON.stringify(body),
  });
  const value: T & { error?: string } = await response.json();
  if (!response.ok) throw new Error(value.error);
  return value;
}

export const useLibrary = create<Library>()(
  persist(
    (set, get) => ({
      lists: {},
      projects: [],
      selected: null,
      chat: null,
      headId: null,
      sendAnswer: null,
      dark: false,
      ctrlEnter: false,
      async load(list) {
        const offset = get().lists[list]?.nextOffset ?? 0;
        const path = listPaths[list] ?? `/api/project?id=${list}`;
        const page = await api<Page>(`${path}&offset=${offset}`);
        const items = [...(get().lists[list]?.items ?? []), ...page.items];
        set({ lists: { ...get().lists, [list]: { ...page, items } } });
      },
      async open(id) {
        set({ selected: id, chat: null, headId: null, sendAnswer: null });
        if (!id) return;
        const chat = await api<Chat>(`/api/chat?id=${id}`);
        if (get().selected === id) set({ chat, headId: chat.currentId });
      },
      async send(text) {
        const { selected, headId } = get();
        set({ sendAnswer: null });
        return api("/api/send", {
          conversationId: selected,
          parentId: headId,
          text,
        })
          .then(() => true)
          .catch((error: Error) => {
            set({ sendAnswer: error.message });
            return false;
          });
      },
    }),
    {
      name: "cos-chat-settings",
      partialize: ({ dark, ctrlEnter }) => ({ dark, ctrlEnter }),
    },
  ),
);
