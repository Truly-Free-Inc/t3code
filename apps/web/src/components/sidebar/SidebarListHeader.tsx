import { SearchIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../ui/button";
import { SidebarInput } from "../ui/sidebar";

export function SidebarListHeader({
  searchQuery,
  onSearchQueryChange,
  placeholder,
  searchLabel,
  clearLabel,
  children,
}: {
  readonly searchQuery: string;
  readonly onSearchQueryChange: (value: string) => void;
  readonly placeholder: string;
  readonly searchLabel: string;
  readonly clearLabel: string;
  readonly children: ReactNode;
}) {
  const isSearching = searchQuery.trim().length > 0;
  return (
    <div className="flex items-center gap-1">
      <div className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-sm font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-within:bg-sidebar-row-hover focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring/70">
        <SearchIcon className="size-4 shrink-0 text-(--sidebar-icon-color)" />
        <SidebarInput
          nativeInput
          type="search"
          value={searchQuery}
          onChange={(event) => onSearchQueryChange(event.currentTarget.value)}
          placeholder={placeholder}
          aria-label={searchLabel}
          className="min-w-0 flex-1"
        />
        {isSearching ? (
          <Button
            type="button"
            size="icon-micro"
            variant="ghost-muted"
            className="shrink-0"
            aria-label={clearLabel}
            onClick={() => onSearchQueryChange("")}
          >
            <XIcon className="size-3" />
          </Button>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center">{children}</div>
    </div>
  );
}
