import type { Endpoint, T3Bot } from "@t3tools/t3bot-contracts/index";
import { T, useGT } from "gt-react";
import {
  ChevronDownIcon,
  InboxIcon,
  MonitorIcon,
  SettingsIcon,
  StarIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import { Button } from "../components/ui/button";
import { useEnvironmentQuery } from "../state/query";
import { Avatar } from "./Avatar";
import { Editor } from "./Controls";
import { EndpointChoice, EndpointFacts, Probe } from "./EndpointsPage";
import { Library } from "./Library";
import { ModelPicker, withModel, SafetyFields } from "./ModelPicker";
import { Routines } from "./Routines";
import type { useComputer } from "./ScreenDeck";
import { commands, queries, useActions } from "./state";
import { useCatalog } from "./Workspace";

type Props = {
  bot: T3Bot;
  endpoint: Endpoint | undefined;
  desktop: ReturnType<typeof useComputer>;
  open: () => void;
  close: () => void;
  settings: () => void;
  inbox: () => void;
  count: number;
};
export function Inspector({ bot, endpoint, desktop, open, close, settings, inbox, count }: Props) {
  const gt = useGT();
  const [library, setLibrary] = useState(false);
  const [dialog, setDialog] = useState<"model" | "computer">();
  const { environmentId, canEdit } = useCatalog();
  const model = bot.cuaSafetyPolicy.cuaModelSelection;
  const models = useEnvironmentQuery(
    !library && model ? queries.cuaListModelRecommendations({ environmentId, input: {} }) : null,
  );
  const match = models.data?.available.find(
    (m) => m.providerInstanceId === model?.providerInstanceId && m.model === model?.model,
  );
  const screen = desktop.screen;
  return (
    <aside className="absolute inset-y-0 right-0 z-20 flex w-full max-w-[22rem] shrink-0 flex-col gap-4 overflow-y-auto scrollbar-gutter-both border-l bg-background p-4 shadow-xl @5xl:static @5xl:w-80 @5xl:shadow-none">
      <div className="flex items-center justify-between">
        <Button
          size="icon-sm-pill"
          variant="ghost-muted"
          disabled={!canEdit}
          aria-label={gt`Bot settings`}
          onClick={settings}
        >
          <SettingsIcon />
        </Button>
        <Button
          size="icon-sm-pill"
          variant="ghost-muted"
          aria-label={gt`Close inspector`}
          onClick={close}
        >
          <XIcon />
        </Button>
      </div>
      <div className="grid justify-items-center gap-1">
        <Avatar avatar={bot.avatar} size={80} />
        <h2 className="max-w-full truncate text-xl font-semibold tracking-tight">{bot.name}</h2>
      </div>
      <div className="mx-auto flex gap-1 rounded-full bg-muted/50 p-1">
        {[false, true].map((tab) => (
          <button
            key={String(tab)}
            type="button"
            aria-pressed={library === tab}
            onClick={() => setLibrary(tab)}
            className="rounded-full px-4 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground aria-pressed:bg-foreground/10 aria-pressed:text-foreground"
          >
            {tab ? <T>Library</T> : <T>Activity</T>}
          </button>
        ))}
      </div>
      {library ? (
        <Library bot={bot} />
      ) : (
        <div className="grid min-w-0 gap-5 pt-2">
          <Routines bot={bot} />
          <section className="grid min-w-0 gap-2">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold">
                <T>Computer</T>
              </h3>
              <Button variant="ghost-muted" size="xs-pill" onClick={() => setDialog("computer")}>
                <T>Manage</T>
              </Button>
            </div>
            <button
              type="button"
              className="flex min-w-0 items-center justify-between gap-2 rounded-2xl bg-muted/60 p-3 text-left hover:bg-muted"
              onClick={endpoint ? open : () => setDialog("computer")}
            >
              <span className="grid min-w-0 gap-1">
                <span className="truncate font-medium">
                  {desktop.target?.label ?? endpoint?.name ?? gt`Assign a computer`}
                </span>
                {endpoint && (
                  <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <span
                      className={
                        desktop.active ||
                        desktop.target?.isOnline ||
                        endpoint.health.status === "online"
                          ? "size-1.5 rounded-full bg-success"
                          : "size-1.5 rounded-full bg-muted-foreground"
                      }
                    />
                    {desktop.active
                      ? gt`Working`
                      : desktop.target?.isOnline || endpoint.health.status === "online"
                        ? gt`Awake`
                        : endpoint.health.status === "offline"
                          ? gt`Offline`
                          : gt`Check status`}
                  </span>
                )}
              </span>
              {screen?.screenshotBase64 ? (
                <img
                  className="aspect-video w-24 rounded-lg object-contain"
                  alt={gt`Latest desktop observation`}
                  src={`data:${screen.screenshotMimeType ?? "image/png"};base64,${screen.screenshotBase64}`}
                />
              ) : (
                <span className="grid aspect-video w-24 shrink-0 place-items-center rounded-lg bg-linear-to-br from-primary/30 via-foreground/10 to-primary/5">
                  <MonitorIcon className="size-5 text-muted-foreground" />
                </span>
              )}
            </button>
          </section>
          <button
            type="button"
            onClick={() => setDialog("model")}
            className="flex min-w-0 items-center justify-between gap-2 rounded-2xl bg-muted/60 p-3 text-left hover:bg-muted"
          >
            <span className="shrink-0 font-medium">
              <T>CUA Model</T>
            </span>
            <span className="flex min-w-0 items-center gap-1 rounded-full bg-background/70 px-2.5 py-1 text-xs">
              <span className="truncate">
                {match?.label ?? model?.model ?? gt`Match bot model`}
              </span>
              {match?.recommended && <StarIcon className="size-3 shrink-0 fill-current" />}
              <ChevronDownIcon className="size-3 shrink-0" />
            </span>
          </button>
          {count > 0 && (
            <Button variant="secondary" onClick={inbox}>
              <InboxIcon />
              {gt`Pending approvals · ${{ count }}`}
            </Button>
          )}
        </div>
      )}
      {dialog && (
        <Preferences
          kind={dialog}
          endpoint={endpoint}
          bot={bot}
          close={() => setDialog(undefined)}
        />
      )}
    </aside>
  );
}
function Preferences({
  kind,
  bot,
  endpoint,
  close,
}: {
  kind: "model" | "computer";
  bot: T3Bot;
  endpoint: Endpoint | undefined;
  close: () => void;
}) {
  const gt = useGT();
  const { environmentId, refresh, canEdit } = useCatalog();
  const [policy, change] = useState(bot.cuaSafetyPolicy);
  const [assignedEndpointId, assign] = useState(bot.assignedEndpointId);
  const { run, busy, error } = useActions(environmentId);
  const selection = policy.cuaModelSelection;
  return (
    <Editor
      title={kind === "model" ? gt`CUA Model` : gt`Computer`}
      busy={busy}
      disabled={
        !canEdit ||
        (kind === "model" &&
          !!selection &&
          (!selection.model.trim() || !selection.providerInstanceId.trim()))
      }
      error={error}
      onClose={close}
      onSave={() =>
        void run(
          commands.botUpdate,
          {
            id: bot.id,
            ...(kind === "model" ? { cuaSafetyPolicy: policy } : { assignedEndpointId }),
          },
          () => {
            refresh();
            close();
          },
        )
      }
    >
      {kind === "model" ? (
        <>
          <ModelPicker value={selection} onChange={(m) => change(withModel(policy, m))} />
          <details>
            <summary className="cursor-pointer font-medium">
              <T>CUA safety settings</T>
            </summary>
            <div className="mt-3">
              <SafetyFields value={policy} onChange={change} />
            </div>
          </details>
        </>
      ) : (
        <>
          <EndpointChoice value={assignedEndpointId} onChange={assign} />
          {endpoint && endpoint.id === assignedEndpointId && (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <EndpointFacts endpoint={endpoint} />
              <Probe endpoint={endpoint} />
            </div>
          )}
        </>
      )}
    </Editor>
  );
}
