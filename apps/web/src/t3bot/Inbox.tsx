import type { BotInboxItem } from "@t3tools/t3bot-contracts/index";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { useEnvironmentQuery } from "../state/query";
import { StatusLabel, Choice, Empty, ErrorText, Section } from "./Controls";
import { prioritizeInbox, requiresDecision } from "./logic";
import { inboxStream } from "./rpc/streams";
import { commands, queries, useActions } from "./state";
import { useCatalog } from "./Workspace";

export function useInbox() {
  const { environmentId, botRead } = useCatalog();
  const stream = useEnvironmentQuery(botRead ? inboxStream({ environmentId, input: {} }) : null);
  const list = useEnvironmentQuery(
    botRead ? queries.inboxList({ environmentId, input: { limit: 100 } }) : null,
  );
  const items = prioritizeInbox(list.data ?? [], stream.data ?? []);
  return { items, error: list.error ?? stream.error, count: items.filter(requiresDecision).length };
}

export function Inbox({ items, error }: { items: readonly BotInboxItem[]; error: string | null }) {
  const gt = useGT();
  const [filter, setFilter] = useState("pending");
  const filtered = items.filter((i) => filter === "all" || i.status === "pending");
  return (
    <Section
      title={gt`Environment inbox`}
      action={
        <Choice
          compact
          label={gt`Filter inbox`}
          value={filter}
          onChange={setFilter}
          items={[
            ["pending", gt`Pending`],
            ["all", gt`All`],
          ]}
        />
      }
    >
      <ErrorText error={error} />
      {!filtered.length && (
        <Empty>
          <T>No items in this view.</T>
        </Empty>
      )}
      {filtered.map((item) => (
        <InboxRow key={item.id} item={item} />
      ))}
    </Section>
  );
}

export function InboxRow({
  item,
  inline = false,
  onDecision,
}: {
  item: BotInboxItem;
  inline?: boolean;
  onDecision?: () => void;
}) {
  const { environmentId, canEdit, canOperate, bots, endpoints } = useCatalog();
  const { run, busy, error } = useActions(environmentId);
  const target = { id: item.id };
  const decision = requiresDecision(item);
  const payload = item.payload;
  const action =
    payload && typeof payload === "object" && "action" in payload ? payload.action : null;
  const reasons =
    payload && typeof payload === "object" && "riskReasons" in payload ? payload.riskReasons : null;
  return (
    <article className="grid min-w-0 gap-2 rounded-2xl bg-muted/70 p-4">
      <div className="flex flex-wrap items-center gap-2">
        {!item.read && <span className="size-2 rounded-full bg-primary" />}
        <h4 className="font-medium">{item.title}</h4>
        <Badge variant={decision ? "warning" : "secondary"}>
          <StatusLabel value={item.status} />
        </Badge>
        <span className="ml-auto text-xs text-muted-foreground">
          {new Date(item.createdAt).toLocaleString()}
        </span>
      </div>
      <div className="text-xs text-muted-foreground">
        {[
          bots.find((b) => b.id === item.botId)?.name ?? item.botId,
          endpoints.find((e) => e.id === item.endpointId)?.name ?? item.endpointId,
        ]
          .filter(Boolean)
          .join(" · ")}
      </div>
      <pre className="max-h-48 overflow-auto whitespace-pre-wrap text-xs wrap-anywhere">
        {item.body}
      </pre>
      {!!action && <code className="text-xs wrap-anywhere">{JSON.stringify(action)}</code>}
      {Array.isArray(reasons) && (
        <p className="text-xs text-muted-foreground">{reasons.join(", ")}</p>
      )}
      <div className="flex flex-wrap gap-2">
        {decision ? (
          <>
            <Button
              size="sm-pill"
              disabled={!canOperate || busy}
              onClick={() => void run(commands.inboxApprove, target, onDecision)}
            >
              {item.kind === "cua-confirmation" ? <T>Allow</T> : <T>Approve</T>}
            </Button>
            <Button
              size="sm-pill"
              variant="destructive-outline"
              disabled={!canOperate || busy}
              onClick={() => void run(commands.inboxDeny, target, onDecision)}
            >
              {item.kind === "cua-confirmation" ? <T>Skip</T> : <T>Deny</T>}
            </Button>
          </>
        ) : (
          <>
            {item.status !== "resolved" && (
              <Button
                size="sm-pill"
                variant="outline"
                disabled={!canEdit || busy}
                onClick={() => void run(commands.inboxResolve, target)}
              >
                <T>Resolve</T>
              </Button>
            )}
            {item.status !== "dismissed" && (
              <Button
                size="sm-pill"
                variant="outline"
                disabled={!canEdit || busy}
                onClick={() => void run(commands.inboxDismiss, target)}
              >
                <T>Dismiss</T>
              </Button>
            )}
          </>
        )}
        {!inline && (
          <Button
            size="sm-pill"
            variant="ghost"
            disabled={!canEdit || busy}
            onClick={() =>
              void run(item.read ? commands.inboxMarkUnread : commands.inboxMarkRead, target)
            }
          >
            {item.read ? <T>Mark unread</T> : <T>Mark read</T>}
          </Button>
        )}
      </div>
      <ErrorText error={error} />
    </article>
  );
}
