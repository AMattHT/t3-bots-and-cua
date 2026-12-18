import type { BotMemoryItem, BotSkill, T3Bot } from "@t3tools/t3bot-contracts/index";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { requestConfirmDialog } from "../confirmDialog";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { useEnvironmentQuery } from "../state/query";
import {
  StatusLabel,
  Choice,
  confirmDelete,
  Editor,
  Empty,
  ErrorText,
  Field,
  lines,
  Section,
  ToggleField,
} from "./Controls";
import { commands, queries, useActions } from "./state";
import { useCatalog } from "./Workspace";

export function Library({ bot }: { bot: T3Bot }) {
  const gt = useGT();
  const { environmentId, canEdit } = useCatalog();
  const target = { environmentId, input: { botId: bot.id } };
  const memory = useEnvironmentQuery(queries.memoryList(target));
  const skills = useEnvironmentQuery(queries.skillList(target));
  const { run, error, busy } = useActions(environmentId);
  const [fact, setFact] = useState<{ scope: BotMemoryItem["scope"]; item?: BotMemoryItem }>();
  const [skill, setSkill] = useState<BotSkill | "new">();
  const [started, setStarted] = useState<string>();
  return (
    <div className="grid min-w-0 gap-6">
      <ErrorText error={error ?? memory.error ?? skills.error} />
      {(["bot", "shared"] as const).map((scope) => {
        const facts = memory.data?.filter((item) => item.scope === scope) ?? [];
        return (
          <Section
            key={scope}
            title={scope === "bot" ? gt`Bot memory` : gt`Shared facts`}
            action={
              <Button
                size="sm-pill"
                variant="outline"
                disabled={!canEdit}
                onClick={() => setFact({ scope })}
              >
                <T>Add fact</T>
              </Button>
            }
          >
            {!facts.length && (
              <Empty>
                {scope === "shared" ? (
                  <T>Facts here are available to every bot with memory enabled.</T>
                ) : (
                  <T>No facts saved for this bot.</T>
                )}
              </Empty>
            )}
            {facts.map((item) => (
              <div key={item.id} className="grid min-w-0 gap-2 rounded-2xl bg-muted/60 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <strong className="truncate">{item.key}</strong>
                  {!item.enabled && (
                    <Badge variant="secondary">
                      <T>Disabled</T>
                    </Badge>
                  )}
                  {item.source && (
                    <span className="truncate text-xs text-muted-foreground">{item.source}</span>
                  )}
                  <div className="ml-auto flex">
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={!canEdit}
                      onClick={() => setFact({ scope, item })}
                    >
                      <T>Edit</T>
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost-destructive"
                      disabled={!canEdit || busy}
                      onClick={async () => {
                        if (await confirmDelete(gt`Delete the fact “${{ key: item.key }}”?`))
                          await run(commands.memoryDelete, { id: item.id }, memory.refresh);
                      }}
                    >
                      <T>Delete</T>
                    </Button>
                  </div>
                </div>
                <p className="whitespace-pre-wrap text-sm text-muted-foreground wrap-anywhere">
                  {item.content}
                </p>
              </div>
            ))}
          </Section>
        );
      })}
      <Section
        title={gt`Skills`}
        action={
          <Button
            size="sm-pill"
            variant="outline"
            disabled={!canEdit}
            onClick={() => setSkill("new")}
          >
            <T>New skill</T>
          </Button>
        }
      >
        {!skills.data?.length && (
          <Empty>
            <T>Save a repeatable set of steps as a skill.</T>
          </Empty>
        )}
        {skills.data?.map((item) => (
          <article key={item.id} className="grid min-w-0 gap-2 rounded-2xl bg-muted/60 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="font-medium wrap-anywhere">{item.name}</h4>
              <Badge variant={item.status === "ready" ? "success" : "secondary"}>
                <StatusLabel value={item.status} />
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground wrap-anywhere">{item.description}</p>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm-pill"
                disabled={
                  !canEdit ||
                  busy ||
                  item.status !== "ready" ||
                  !bot.enabled ||
                  !bot.capabilities.skills ||
                  !bot.threadId
                }
                onClick={async () => {
                  if (
                    item.requiresApproval &&
                    !(await requestConfirmDialog(
                      gt`Run ${{ name: item.name }} in the bound thread?`,
                    ))
                  )
                    return;
                  await run(commands.skillRun, { id: item.id, botId: bot.id }, () =>
                    setStarted(item.id),
                  );
                }}
              >
                <T>Run skill</T>
              </Button>
              <Button
                size="sm-pill"
                variant="outline"
                disabled={!canEdit || busy}
                onClick={() =>
                  void run(
                    commands.skillUpdate,
                    { id: item.id, status: item.status === "ready" ? "disabled" : "ready" },
                    skills.refresh,
                  )
                }
              >
                {item.status === "ready" ? <T>Disable</T> : <T>Mark ready</T>}
              </Button>
              <Button
                size="sm-pill"
                variant="ghost"
                disabled={!canEdit}
                onClick={() => setSkill(item)}
              >
                <T>Edit</T>
              </Button>
              <Button
                size="sm-pill"
                variant="ghost-destructive"
                disabled={!canEdit || busy}
                onClick={async () => {
                  if (await confirmDelete(gt`Delete the skill “${{ name: item.name }}”?`))
                    await run(commands.skillDelete, { id: item.id }, skills.refresh);
                }}
              >
                <T>Delete</T>
              </Button>
            </div>
            {!bot.threadId && (
              <p className="text-xs text-muted-foreground">
                <T>Bind a thread to run skills.</T>
              </p>
            )}
            {started === item.id && (
              <p role="status" className="text-xs text-success-foreground">
                <T>Sent to the bound thread.</T>
              </p>
            )}
          </article>
        ))}
      </Section>
      {fact && (
        <FactEditor
          bot={bot}
          scope={fact.scope}
          item={fact.item}
          close={() => setFact(undefined)}
          refresh={memory.refresh}
        />
      )}
      {skill && (
        <SkillEditor
          bot={bot}
          item={skill === "new" ? undefined : skill}
          close={() => setSkill(undefined)}
          refresh={skills.refresh}
        />
      )}
    </div>
  );
}

interface EditorProps<A> {
  bot: T3Bot;
  item: A | undefined;
  close: () => void;
  refresh: () => void;
}

function FactEditor({
  bot,
  item,
  scope,
  close,
  refresh,
}: EditorProps<BotMemoryItem> & { scope: BotMemoryItem["scope"] }) {
  const gt = useGT();
  const { environmentId, canEdit } = useCatalog();
  const { run, error, busy } = useActions(environmentId);
  const [key, setKey] = useState(item?.key ?? "");
  const [content, setContent] = useState(item?.content ?? "");
  const [source, setSource] = useState(item?.source ?? "");
  const [enabled, setEnabled] = useState(item?.enabled ?? true);
  function save() {
    const fields = { key: key.trim(), content, source, enabled };
    const done = () => {
      refresh();
      close();
    };
    if (item) void run(commands.memoryUpdate, { id: item.id, ...fields }, done);
    else
      void run(
        commands.memoryCreate,
        scope === "shared"
          ? { scope, botId: null, ...fields }
          : { scope, botId: bot.id, ...fields },
        done,
      );
  }
  return (
    <Editor
      title={scope === "shared" ? gt`Shared fact` : gt`Bot memory`}
      onClose={close}
      onSave={save}
      error={error}
      busy={busy}
      disabled={!canEdit || !key.trim() || !content.trim()}
    >
      <Field label={gt`Key`} required maxLength={256} value={key} onChange={setKey} />
      <Field label={gt`Content`} required multiline value={content} onChange={setContent} />
      <Field label={gt`Source or tags`} value={source} onChange={setSource} />
      <ToggleField label={gt`Enabled`} checked={enabled} onChange={setEnabled} />
    </Editor>
  );
}

function SkillEditor({ bot, item, close, refresh }: EditorProps<BotSkill>) {
  const gt = useGT();
  const { environmentId, canEdit } = useCatalog();
  const { run, error, busy } = useActions(environmentId);
  const [name, setName] = useState(item?.name ?? "");
  const [description, setDescription] = useState(item?.description ?? "");
  const [status, setStatus] = useState(item?.status ?? "draft");
  const [steps, setSteps] = useState(item?.steps.join("\n") ?? "");
  const [verification, setVerification] = useState(item?.verification ?? "");
  const [requiresApproval, setApproval] = useState(item?.requiresApproval ?? true);
  function save() {
    const fields = {
      name: name.trim(),
      description,
      status,
      steps: lines(steps),
      verification,
      requiresApproval,
    };
    const done = () => {
      refresh();
      close();
    };
    if (item) void run(commands.skillUpdate, { id: item.id, ...fields }, done);
    else void run(commands.skillCreate, { botId: bot.id, ...fields }, done);
  }
  return (
    <Editor
      title={item ? gt`Edit skill` : gt`New skill`}
      onClose={close}
      onSave={save}
      error={error}
      busy={busy}
      disabled={!canEdit || !name.trim() || !steps.trim()}
    >
      <Field label={gt`Name`} value={name} onChange={setName} required maxLength={256} />
      <Field label={gt`Description`} value={description} onChange={setDescription} />
      <Choice
        label={gt`Status`}
        value={status}
        onChange={setStatus}
        items={[
          ["draft", gt`Draft`],
          ["ready", gt`Ready`],
          ["disabled", gt`Disabled`],
        ]}
      />
      <Field label={gt`Steps, one per line`} multiline required value={steps} onChange={setSteps} />
      <Field label={gt`Verification`} multiline value={verification} onChange={setVerification} />
      <ToggleField label={gt`Require approval`} checked={requiresApproval} onChange={setApproval} />
    </Editor>
  );
}
