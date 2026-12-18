import { useNavigate, useSearch } from "@tanstack/react-router";
import type { T3Bot } from "@t3tools/t3bot-contracts/index";
import { T, useGT } from "gt-react";
import {
  InboxIcon,
  MonitorIcon,
  PlusIcon,
  SearchIcon,
  StarIcon,
  PanelLeftIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { cn } from "../lib/utils";
import { Avatar } from "./Avatar";
import { BotEditor, useBotLabels } from "./BotEditor";
import { Conversation } from "./Conversation";
import { Empty, ToggleField } from "./Controls";
import { Inbox, useInbox } from "./Inbox";
import { requiresDecision } from "./logic";
import { useCatalog, Workspace } from "./Workspace";

export function BotsPage() {
  const { env } = useSearch({ from: "/_chat/bots" });
  return (
    <Workspace page="/bots" env={env}>
      <Bots />
    </Workspace>
  );
}

function Bots() {
  const gt = useGT();
  const labels = useBotLabels();
  const navigate = useNavigate();
  const { bots, endpoints, environmentId, canEdit, botRead } = useCatalog();
  const inbox = useInbox();
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [picked, setPicked] = useState<string>();
  const [dialog, setDialog] = useState<"new" | "settings" | "inbox">();
  const [roster, setRoster] = useState(false);
  const visible = bots
    .filter((b) => hidden || !b.hidden)
    .sort(
      (a, b) =>
        Number(b.primary) - Number(a.primary) ||
        Number(b.pinned) - Number(a.pinned) ||
        a.name.localeCompare(b.name),
    );
  const matches = visible.filter((b) =>
    [b.name, labels.roles[b.role]].join(" ").toLowerCase().includes(query.trim().toLowerCase()),
  );
  const pinned = matches.filter((b) => b.primary || b.pinned);
  const groups = new Map<T3Bot["assignedEndpointId"], T3Bot[]>();
  for (const item of matches) {
    if (item.pinned || item.primary) continue;
    const group = groups.get(item.assignedEndpointId);
    if (group) group.push(item);
    else groups.set(item.assignedEndpointId, [item]);
  }
  const bot = visible.find((b) => b.id === picked) ?? visible[0];
  const endpoint = endpoints.find((e) => e.id === bot?.assignedEndpointId);
  function choose(next: T3Bot) {
    setPicked(next.id);
    setRoster(false);
  }
  if (!botRead)
    return (
      <Empty>
        <T>Orchestration read access is required to view bots.</T>
      </Empty>
    );
  return (
    <div className="relative flex min-h-0 flex-1">
      <aside
        className={cn(
          "inset-y-0 left-0 z-10 w-full shrink-0 flex-col gap-4 bg-sidebar px-3 pt-2 pb-4 @2xl:static @2xl:flex @2xl:w-60 @5xl:w-64",
          roster ? "absolute flex" : "hidden",
        )}
      >
        <div className="flex items-center justify-between px-1">
          <Button
            variant="secondary"
            size="icon-sm-pill"
            aria-label={gt`Search bots`}
            aria-pressed={search}
            onClick={() => {
              setSearch(!search);
              setQuery("");
            }}
          >
            <SearchIcon />
          </Button>
          <div className="flex gap-2">
            <Button
              variant="secondary"
              size="icon-sm-pill"
              aria-label={gt`New bot`}
              disabled={!canEdit}
              onClick={() => setDialog("new")}
            >
              <PlusIcon />
            </Button>
            <div className="@2xl:hidden">
              <Button
                variant="ghost"
                size="icon-sm-pill"
                aria-label={gt`Close roster`}
                onClick={() => setRoster(false)}
              >
                <XIcon />
              </Button>
            </div>
          </div>
        </div>
        {search && (
          <div className="grid gap-3 px-1">
            <Input
              type="search"
              autoFocus
              size="sm"
              aria-label={gt`Search bots`}
              placeholder={gt`Search bots`}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <ToggleField label={gt`Show hidden`} checked={hidden} onChange={setHidden} />
          </div>
        )}
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto">
          {!!pinned.length && (
            <div className="grid grid-cols-2 gap-1">
              {pinned.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  className="flex min-w-0 flex-col items-center gap-1 rounded-2xl p-2.5 hover:bg-foreground/5 aria-pressed:bg-foreground/10"
                  aria-pressed={b.id === bot?.id}
                  onClick={() => choose(b)}
                >
                  <span className="relative">
                    <Avatar avatar={b.avatar} size={52} />
                    {b.primary && (
                      <StarIcon
                        aria-label={gt`Primary`}
                        className="absolute -top-0.5 -right-1 size-3 fill-current text-muted-foreground"
                      />
                    )}
                  </span>
                  <span className="max-w-full truncate text-xs font-medium">{b.name}</span>
                </button>
              ))}
            </div>
          )}
          {[...groups].map(([id, items]) => {
            const machine = endpoints.find((e) => e.id === id);
            return (
              <section key={id ?? "none"}>
                <h2 className="mb-1 truncate px-2 text-xs font-medium text-muted-foreground">
                  {machine?.name ?? gt`Ungrouped`}
                </h2>
                {items.map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    aria-pressed={b.id === bot?.id}
                    onClick={() => choose(b)}
                    className="flex w-full items-center gap-2 rounded-xl p-2 text-left hover:bg-foreground/5 aria-pressed:bg-foreground/10"
                  >
                    <Avatar avatar={b.avatar} size={34} />
                    <span className="grid min-w-0">
                      <span className="truncate font-medium">{b.name}</span>
                      <span className="truncate text-xs text-muted-foreground">
                        {b.hidden
                          ? gt`Hidden`
                          : !b.enabled
                            ? gt`Disabled`
                            : machine?.health.status === "offline"
                              ? gt`Offline`
                              : labels.roles[b.role]}
                      </span>
                    </span>
                  </button>
                ))}
              </section>
            );
          })}
          {!matches.length && (
            <Empty>
              <T>No matching bots</T>
            </Empty>
          )}
        </div>
        <div className="flex items-center justify-between px-1">
          <Button
            size="icon-sm-pill"
            variant="ghost-muted"
            aria-label={gt`Manage endpoints`}
            onClick={() => void navigate({ to: "/endpoints", search: { env: environmentId } })}
          >
            <MonitorIcon />
          </Button>
          <Button
            size="sm-pill"
            variant="ghost-muted"
            aria-label={gt`Inbox`}
            onClick={() => setDialog("inbox")}
          >
            <InboxIcon />
            {inbox.count > 0 && (
              <span className="flex items-center gap-1">
                <span className="size-1.5 rounded-full bg-warning" />
                {inbox.count}
              </span>
            )}
          </Button>
        </div>
      </aside>
      <div className="absolute top-2 left-2 z-1 @2xl:hidden">
        <Button
          size="icon-sm-pill"
          variant="ghost"
          aria-label={gt`Open roster`}
          onClick={() => setRoster(true)}
        >
          <PanelLeftIcon />
        </Button>
      </div>
      {bot ? (
        <Conversation
          key={JSON.stringify([bot.id, endpoint?.id])}
          bot={bot}
          endpoint={endpoint}
          settings={() => setDialog("settings")}
          inbox={() => setDialog("inbox")}
          approvals={inbox.items.filter((i) => i.botId === bot.id && requiresDecision(i))}
        />
      ) : (
        <div className="m-auto grid justify-items-center gap-4">
          <T>Create a bot or show hidden bots to get started.</T>
          <Button disabled={!canEdit} onClick={() => setDialog("new")}>
            <PlusIcon />
            <T>New bot</T>
          </Button>
        </div>
      )}
      {dialog === "inbox" && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setDialog(undefined);
          }}
        >
          <DialogPopup>
            <DialogHeader>
              <DialogTitle>
                <T>Inbox</T>
              </DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <Inbox items={inbox.items} error={inbox.error} />
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      )}
      {(dialog === "new" || dialog === "settings") && (
        <BotEditor
          bot={dialog === "new" ? undefined : bot}
          onClose={() => setDialog(undefined)}
          onSaved={(saved) => {
            choose(saved);
            setQuery("");
            if (saved.hidden) setHidden(true);
          }}
        />
      )}
    </div>
  );
}
