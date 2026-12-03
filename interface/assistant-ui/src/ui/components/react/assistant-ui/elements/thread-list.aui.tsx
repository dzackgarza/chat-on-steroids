"use client";

import { useLibrary } from "@/app/library";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import {
  ThreadListItemPrimitive,
  ThreadListPrimitive,
  useAuiState,
} from "@assistant-ui/react";
import { FolderIcon, Loader2Icon, PlusIcon } from "lucide-react";
import {
  forwardRef,
  useState,
  type ComponentPropsWithoutRef,
  type FC,
} from "react";

export const ThreadList: FC = () => {
  const projects = useLibrary((s) => s.projects);

  return (
    <ThreadListRoot>
      <ThreadListNew />
      <ThreadListSection label="Pinned" list="pinned" />
      <ThreadListLabel>Projects</ThreadListLabel>
      {projects.map((project) => (
        <ThreadListProject key={project.id} {...project} />
      ))}
      <ThreadListSection label="Recents" list="recents" />
    </ThreadListRoot>
  );
};

const ThreadListLabel: FC<ComponentPropsWithoutRef<"div">> = (props) => (
  <div
    data-slot="aui_thread-list-group-label"
    className="text-muted-foreground px-2.5 pt-3 pb-1 text-xs font-medium"
    {...props}
  />
);

export const ThreadListSection: FC<{
  label?: string;
  list: string;
  archived?: boolean;
}> = ({ label, list, archived = false }) => {
  const page = useLibrary((s) => s.lists[list]);
  const load = useLibrary((s) => s.load);
  const threadIds = useAuiState((s) =>
    archived ? s.threads.archivedThreadIds : s.threads.threadIds,
  );

  return (
    <>
      {label && <ThreadListLabel>{label}</ThreadListLabel>}
      {!page && <ThreadListSkeleton />}
      {page?.items
        .map(({ id }) => threadIds.indexOf(id))
        .filter((index) => index >= 0)
        .map((index) => (
          <ThreadListPrimitive.ItemByIndex
            key={threadIds[index]}
            index={index}
            archived={archived}
            components={{ ThreadListItem }}
          />
        ))}
      {page && page.nextOffset !== null && (
        <Button
          variant="ghost"
          className="text-muted-foreground h-8 justify-start px-2.5 text-sm font-normal"
          onClick={() => void load(list)}
        >
          Show more
        </Button>
      )}
    </>
  );
};

const ThreadListProject: FC<{ id: string; name: string }> = ({ id, name }) => {
  const [open, setOpen] = useState(false);
  const loaded = useLibrary((s) => id in s.lists);
  const load = useLibrary((s) => s.load);

  return (
    <>
      <Button
        variant="ghost"
        aria-expanded={open}
        className="hover:bg-muted h-8 justify-start gap-2 rounded-md px-2.5 text-sm font-normal"
        onClick={() => {
          setOpen(!open);
          if (!loaded) void load(id);
        }}
      >
        <FolderIcon className="size-4 shrink-0" />
        <span className="truncate">{name}</span>
      </Button>
      {open && (
        <div className="ms-4 flex flex-col gap-0.5">
          <ThreadListSection list={id} />
        </div>
      )}
    </>
  );
};

export const ThreadListRoot: FC<
  ComponentPropsWithoutRef<typeof ThreadListPrimitive.Root>
> = ({ className, ...props }) => {
  return (
    <ThreadListPrimitive.Root
      data-slot="aui_thread-list-root"
      className={cn("flex flex-col gap-0.5", className)}
      {...props}
    />
  );
};

export const ThreadListNew = forwardRef<
  HTMLButtonElement,
  ComponentPropsWithoutRef<typeof Button> & { labelClassName?: string }
>(({ className, labelClassName, children, ...props }, ref) => {
  return (
    <ThreadListPrimitive.New asChild>
      <Button
        ref={ref}
        variant="ghost"
        data-slot="aui_thread-list-new"
        className={cn(
          "hover:bg-muted data-active:bg-muted h-8 justify-start gap-2 rounded-md px-2.5 text-sm font-normal",
          className,
        )}
        {...props}
      >
        {children ?? (
          <>
            <PlusIcon
              data-slot="aui_thread-list-new-icon"
              className="size-4 shrink-0"
            />
            <span
              data-slot="aui_thread-list-new-label"
              className={cn("whitespace-nowrap", labelClassName)}
            >
              New chat
            </span>
          </>
        )}
      </Button>
    </ThreadListPrimitive.New>
  );
});

ThreadListNew.displayName = "ThreadListNew";

const ThreadListSkeleton: FC = () => {
  return (
    <div
      role="status"
      aria-label="Loading threads"
      className="flex flex-col gap-0.5"
    >
      {Array.from({ length: 5 }, (_, i) => (
        <div
          key={i}
          aria-hidden="true"
          data-slot="aui_thread-list-skeleton-wrapper"
          className="flex h-8 items-center px-2.5"
        >
          <Skeleton
            data-slot="aui_thread-list-skeleton"
            className="h-3.5 w-full"
          />
        </div>
      ))}
    </div>
  );
};

export const ThreadListItem: FC = () => {
  const isRunning = useAuiState((s) => s.threadListItem.isRunning);

  return (
    <ThreadListItemPrimitive.Root
      data-slot="aui_thread-list-item"
      className="group hover:bg-muted focus-visible:bg-muted data-active:bg-muted has-focus-visible:bg-muted has-data-[state=open]:bg-muted relative flex h-8 items-center rounded-md transition-colors focus-visible:outline-none"
    >
      <ThreadListItemPrimitive.Trigger
        data-slot="aui_thread-list-item-trigger"
        className="focus-visible:ring-ring/50 flex h-full min-w-0 flex-1 items-center rounded-md px-2.5 text-start text-sm outline-none focus-visible:ring-1"
      >
        {isRunning && (
          <Loader2Icon
            aria-hidden
            data-slot="aui_thread-list-item-running"
            className="text-muted-foreground me-1.5 size-3.5 shrink-0 animate-spin"
          />
        )}
        <span
          data-slot="aui_thread-list-item-title"
          className="min-w-0 flex-1 truncate"
        >
          <ThreadListItemPrimitive.Title fallback="New Chat" />
        </span>
        {isRunning && <span className="sr-only">Running</span>}
      </ThreadListItemPrimitive.Trigger>
    </ThreadListItemPrimitive.Root>
  );
};
