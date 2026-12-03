"use client";

import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";
import { paper } from "./surfaces";

export interface SettingToggle {
  key: string;
  label: string;
  detail: string;
  on: boolean;
}

export function SettingsPanel({
  toggles,
  onToggle,
  className,
  ...props
}: Omit<
  ComponentProps<"div">,
  | "children"
  | "toggles"
  | "onToggle"
> & {
  toggles: readonly SettingToggle[];
  onToggle?: (key: string) => void;
}) {
  return (
    <div
      data-slot="settings-panel"
      className={cn(
        paper,
        "flex w-full max-w-sm flex-col gap-4 rounded-[20px] p-4",
        className,
      )}
      {...props}
    >
      <div className="flex flex-col gap-2.5">
        {toggles.map((toggle) => (
          <div key={toggle.key} className="flex items-center gap-3">
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-[13px]">{toggle.label}</span>
              <span className="text-muted-foreground truncate text-xs">
                {toggle.detail}
              </span>
            </span>
            {onToggle ? (
              <button
                type="button"
                role="switch"
                aria-checked={toggle.on}
                aria-label={toggle.label}
                onClick={() => onToggle(toggle.key)}
                className={cn(
                  "flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors duration-200",
                  toggle.on ? "bg-foreground/80" : "bg-foreground/15",
                )}
              >
                <span
                  className={cn(
                    "bg-background size-4 rounded-full transition-transform duration-200 motion-reduce:transition-none",
                    toggle.on && "translate-x-4",
                  )}
                />
              </button>
            ) : (
              <span
                role="switch"
                aria-checked={toggle.on}
                aria-disabled="true"
                aria-label={toggle.label}
                className={cn(
                  "flex h-5 w-9 shrink-0 items-center rounded-full p-0.5",
                  toggle.on ? "bg-foreground/80" : "bg-foreground/15",
                )}
              >
                <span
                  className={cn(
                    "bg-background size-4 rounded-full",
                    toggle.on && "translate-x-4",
                  )}
                />
              </span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
