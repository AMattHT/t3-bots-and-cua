import { useAtomValue } from "@effect/atom-react";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import type { BotCapabilities, T3Bot, T3BotCreateInput } from "@t3tools/t3bot-contracts/index";
import { T, useGT } from "gt-react";
import { Avatar, AvatarPicker } from "./Avatar";
import { Button } from "../components/ui/button";
import { useState } from "react";
import { newThreadId } from "../lib/utils";
import { resolveProjectDefaultProviderModelSelection } from "../providerInstances";
import { useProjects, useServerConfigs } from "../state/entities";
import { useEnvironmentProviders } from "../state/environments";
import { environmentThreadShells, threadEnvironment } from "../state/threads";
import { confirmDelete, Choice, Editor, Field, ToggleField } from "./Controls";
import { EndpointChoice } from "./EndpointsPage";
import { ModelPicker, SafetyFields, withModel } from "./ModelPicker";
import { commands, useActions } from "./state";
import { useCatalog } from "./Workspace";

export function useBotLabels() {
  const gt = useGT();
  return {
    roles: {
      "endpoint-operator": gt`Endpoint operator`,
      "desktop-automator": gt`Desktop automator`,
      researcher: gt`Researcher`,
      triage: gt`Triage`,
      custom: gt`Custom`,
    },
    autonomy: {
      supervised: gt`Supervised`,
      "ask-risky": gt`Ask before risks`,
      autonomous: gt`Autonomous`,
    },
    capabilities: {
      terminal: gt`Terminal`,
      cua: gt`CUA`,
      memory: gt`Memory`,
      skills: gt`Skills`,
      routines: gt`Routines`,
      files: gt`Files`,
      delegateBots: gt`Delegate to bots`,
    },
  };
}

export function entries<K extends string>(labels: Record<K, string>) {
  return Object.entries(labels) as [K, string][];
}

export function BotEditor({
  bot,
  onClose,
  onSaved,
}: {
  bot: T3Bot | undefined;
  onClose: () => void;
  onSaved: (bot: T3Bot) => void;
}) {
  const gt = useGT();
  const { environmentId, endpoints, canEdit, refresh } = useCatalog();
  const { run, error, busy } = useActions(environmentId);
  const labels = useBotLabels();
  const threads = useAtomValue(environmentThreadShells.environmentThreadsAtom(environmentId));
  const projects = useProjects().filter((p) => p.environmentId === environmentId && !p.archivedAt);
  const config = useServerConfigs().get(environmentId);
  const providers = useEnvironmentProviders().get(environmentId) ?? [];
  const defaultProject = projects.find((p) => p.title === "No project") ?? projects[0];
  const defaultSettings =
    defaultProject && config
      ? resolveProjectSettings(config.settings, defaultProject.id, defaultProject).settings
      : null;
  const defaultModelSelection =
    defaultSettings?.defaultModelSelection ??
    (config && defaultProject
      ? resolveProjectDefaultProviderModelSelection(providers, config.settings, defaultProject.id)
      : null);
  const [draft, setDraft] = useState<T3BotCreateInput>(
    bot ?? {
      name: "",
      role: "endpoint-operator",
      autonomy: "ask-risky",
      instructions: "",
      assignedEndpointId: endpoints.find((e) => e.connection.transport === "local")?.id ?? null,
      avatar: { shape: "orb", color: "#68adff" },
      primary: false,
      pinned: false,
      hidden: false,
      enabled: true,
      capabilities: {
        terminal: true,
        cua: true,
        memory: true,
        skills: true,
        routines: true,
        files: false,
        delegateBots: false,
      },
      cuaSafetyPolicy: {
        mode: "act",
        askBeforeRiskySteps: true,
        askBeforeEveryAction: false,
        pauseOnUserInput: true,
        appNotes: {},
      },
    },
  );
  function patch(change: Partial<T3BotCreateInput>) {
    setDraft({ ...draft, ...change });
  }
  async function save() {
    const trimmedName = draft.name.trim();
    let threadId = draft.threadId;
    if (!bot && !threadId && defaultProject && defaultSettings && defaultModelSelection) {
      const next = newThreadId();
      const created = await run(threadEnvironment.create, {
        threadId: next,
        projectId: defaultProject.id,
        title: trimmedName,
        modelSelection: defaultModelSelection,
        runtimeMode: defaultSettings.defaultRuntimeMode,
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      if (created) threadId = next;
    }
    const input = {
      ...draft,
      name: trimmedName,
      ...(threadId ? { threadId } : {}),
      endpointIds: (draft.endpointIds ?? []).filter((id) => id !== draft.assignedEndpointId),
    };
    const saved = (updated: T3Bot) => {
      refresh();
      onSaved(updated);
      onClose();
    };
    if (bot) void run(commands.botUpdate, { ...input, id: bot.id }, saved);
    else void run(commands.botCreate, input, saved);
  }
  return (
    <Editor
      title={bot ? gt`Bot settings` : gt`Create new Bot`}
      saveLabel={bot ? gt`Save` : gt`Create`}
      onClose={onClose}
      onSave={() => void save()}
      busy={busy}
      error={error}
      disabled={!canEdit || !draft.name.trim()}
    >
      <div className="flex justify-center">
        <Avatar avatar={draft.avatar} size={bot ? 56 : 90} />
      </div>
      <Field
        label={gt`Name`}
        placeholder={gt`Name your Bot`}
        value={draft.name}
        required
        maxLength={256}
        onChange={(name) => patch({ name })}
      />
      {bot ? (
        <details>
          <summary className="cursor-pointer">
            <T>Change avatar</T>
          </summary>
          <AvatarPicker avatar={draft.avatar} change={(avatar) => patch({ avatar })} />
        </details>
      ) : (
        <AvatarPicker avatar={draft.avatar} change={(avatar) => patch({ avatar })} />
      )}
      <EndpointChoice
        value={draft.assignedEndpointId}
        onChange={(assignedEndpointId) => patch({ assignedEndpointId })}
      />
      {bot && (
        <>
          <div className="grid grid-cols-2 gap-3">
            <ToggleField
              label={gt`Pinned`}
              checked={draft.pinned}
              onChange={(pinned) => patch({ pinned })}
            />
            <ToggleField
              label={gt`Hidden`}
              checked={draft.hidden}
              onChange={(hidden) => patch({ hidden })}
            />
            <ToggleField
              label={gt`Primary`}
              checked={draft.primary}
              onChange={(primary) => patch({ primary })}
            />
            <ToggleField
              label={gt`Enabled`}
              checked={draft.enabled}
              onChange={(enabled) => patch({ enabled })}
            />
          </div>
          <details className="min-w-0 border-t pt-3">
            <summary className="cursor-pointer font-medium">
              <T>Instructions and permissions</T>
            </summary>
            <div className="mt-3 grid gap-3">
              <Field
                label={gt`Description and instructions`}
                value={draft.instructions}
                multiline
                onChange={(instructions) => patch({ instructions })}
              />
              <div className="grid gap-3 sm:grid-cols-2">
                <Choice
                  label={gt`Role preset`}
                  items={entries(labels.roles)}
                  value={draft.role}
                  onChange={(role) => patch({ role })}
                />
                <Choice
                  label={gt`Autonomy`}
                  items={entries(labels.autonomy)}
                  value={draft.autonomy}
                  onChange={(autonomy) => patch({ autonomy })}
                />
              </div>
              <fieldset className="grid grid-cols-2 gap-3">
                <legend className="mb-2 font-medium">
                  <T>Capabilities</T>
                </legend>
                {entries<keyof BotCapabilities>(labels.capabilities).map(([key, label]) => (
                  <ToggleField
                    key={key}
                    label={label}
                    checked={draft.capabilities[key]}
                    onChange={(enabled) =>
                      patch({ capabilities: { ...draft.capabilities, [key]: enabled } })
                    }
                  />
                ))}
              </fieldset>
              {endpoints.some((e) => e.id !== draft.assignedEndpointId) && (
                <fieldset className="grid gap-2">
                  <legend className="mb-2 font-medium">
                    <T>Additional endpoints</T>
                  </legend>
                  {endpoints
                    .filter((e) => e.id !== draft.assignedEndpointId)
                    .map((e) => (
                      <ToggleField
                        key={e.id}
                        label={e.name}
                        checked={draft.endpointIds?.includes(e.id) ?? false}
                        onChange={(checked) =>
                          patch({
                            endpointIds: checked
                              ? [...(draft.endpointIds ?? []), e.id]
                              : (draft.endpointIds ?? []).filter((id) => id !== e.id),
                          })
                        }
                      />
                    ))}
                </fieldset>
              )}
              <Choice<string>
                label={gt`Bound thread`}
                value={draft.threadId ?? ""}
                items={[
                  ...(!bot?.threadId ? [["", gt`No thread`] as const] : []),
                  ...threads
                    .filter((t) => !t.archivedAt && !t.deletedAt)
                    .map((t) => [t.id, t.title] as const),
                ]}
                onChange={(threadId) => {
                  if (threadId) patch({ threadId });
                  else {
                    const { threadId: _, ...remaining } = draft;
                    setDraft(remaining);
                  }
                }}
              />
              <Field
                label={gt`Boundaries`}
                value={draft.boundaries ?? ""}
                multiline
                onChange={(boundaries) => patch({ boundaries })}
              />
            </div>
          </details>
          <details className="min-w-0 border-t pt-3">
            <summary className="cursor-pointer font-medium">
              <T>Desktop safety defaults</T>
            </summary>
            <div className="mt-3 grid gap-4">
              <SafetyFields
                value={draft.cuaSafetyPolicy}
                onChange={(cuaSafetyPolicy) => patch({ cuaSafetyPolicy })}
              />
              <ModelPicker
                value={draft.cuaSafetyPolicy.cuaModelSelection}
                onChange={(model) =>
                  patch({ cuaSafetyPolicy: withModel(draft.cuaSafetyPolicy, model) })
                }
              />
            </div>
          </details>
          <div className="border-t pt-3">
            <Button
              variant="destructive-outline"
              size="sm-pill"
              disabled={!canEdit || busy}
              onClick={async () => {
                if (
                  await confirmDelete(gt`Delete ${{ name: bot.name }} and its bot-specific data?`)
                )
                  await run(commands.botDelete, { botId: bot.id }, () => {
                    refresh();
                    onClose();
                  });
              }}
            >
              <T>Delete bot</T>
            </Button>
          </div>
        </>
      )}
    </Editor>
  );
}
