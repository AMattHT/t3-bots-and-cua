import { Link } from "@tanstack/react-router";
import type { CuaModelSelection, CuaSafetyPolicy } from "@t3tools/t3bot-contracts/index";
import { T, useGT } from "gt-react";
import { CheckIcon } from "lucide-react";
import { useState } from "react";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { useEnvironmentQuery } from "../state/query";
import { Choice, ErrorText, Field, ToggleField } from "./Controls";
import { groupModels, modelSelection } from "./logic";
import { queries } from "./state";
import { useCatalog } from "./Workspace";

export function withModel(
  policy: CuaSafetyPolicy,
  model: CuaModelSelection | undefined,
): CuaSafetyPolicy {
  const { cuaModelSelection: _, ...rest } = policy;
  return model ? { ...rest, cuaModelSelection: model } : rest;
}

export function ModelPicker({
  value,
  onChange,
  allowMatch = true,
}: {
  value: CuaModelSelection | undefined;
  onChange: (model: CuaModelSelection | undefined) => void;
  allowMatch?: boolean;
}) {
  const gt = useGT();
  const { environmentId } = useCatalog();
  const models = useEnvironmentQuery(
    queries.cuaListModelRecommendations({ environmentId, input: {} }),
  );
  const [expanded, setExpanded] = useState(false);
  const [custom, setCustom] = useState(false);
  const { connected, suggested } = models.data
    ? groupModels(models.data)
    : { connected: [], suggested: [] };
  const matches = (item: { model: string; providerInstanceId?: string }) =>
    value?.model === item.model && value?.providerInstanceId === item.providerInstanceId;
  const showCustom = custom || (!!value && !!models.data && !connected.some(matches));
  return (
    <div className="grid min-w-0 gap-3 rounded-xl border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-medium">
          <T>CUA model</T>
        </h4>
        <div className="flex gap-1">
          {allowMatch && (
            <Button
              size="xs"
              variant={value ? "outline" : "secondary"}
              aria-pressed={!value}
              onClick={() => {
                setCustom(false);
                onChange(undefined);
              }}
            >
              <T>Match bot model</T>
            </Button>
          )}
          <Button
            size="xs"
            variant={showCustom ? "secondary" : "outline"}
            onClick={() => setCustom(!custom)}
          >
            <T>Custom</T>
          </Button>
        </div>
      </div>
      {showCustom ? (
        <div className="grid gap-2">
          <Field
            label={gt`Provider instance ID`}
            required
            value={value?.providerInstanceId ?? ""}
            onChange={(providerInstanceId) =>
              onChange({ providerInstanceId, model: value?.model ?? "" })
            }
          />
          <Field
            label={gt`Model ID`}
            required
            value={value?.model ?? ""}
            onChange={(model) =>
              onChange({ model, providerInstanceId: value?.providerInstanceId ?? "" })
            }
          />
        </div>
      ) : (
        value && (
          <span className="truncate text-xs text-muted-foreground">
            {value.providerInstanceId} / {value.model}
          </span>
        )
      )}
      <ErrorText error={models.error} />
      <div className="text-xs font-medium text-muted-foreground">
        <T>Recommended for your subscriptions</T>
      </div>
      {!connected.length && (
        <p className="text-xs text-muted-foreground">
          {models.isPending ? <T>Checking providers…</T> : <T>No connected models available.</T>}
        </p>
      )}
      <div className="max-h-64 overflow-auto">
        {connected.slice(0, expanded ? connected.length : 3).map((model, index) => (
          <button
            key={JSON.stringify([model.providerInstanceId, model.model])}
            type="button"
            aria-pressed={matches(model)}
            className="flex w-full items-start gap-2 rounded-lg px-2 py-2 text-left hover:bg-accent aria-pressed:bg-primary/10"
            onClick={() => {
              setCustom(false);
              onChange(modelSelection(model));
            }}
          >
            <Badge variant={index === 0 ? "default" : "secondary"}>#{index + 1}</Badge>
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span className="truncate text-sm font-medium">{model.label}</span>
              <span className="text-xs text-muted-foreground">
                {model.providerDisplayName} · {model.reasons[0]}
              </span>
            </span>
            {matches(model) && <CheckIcon className="size-4 text-primary" />}
          </button>
        ))}
      </div>
      {connected.length > 3 && (
        <Button size="xs" variant="ghost" onClick={() => setExpanded(!expanded)}>
          {expanded ? <T>Show less</T> : <T>All connected models</T>}
        </Button>
      )}
      {!!suggested.length && (
        <div className="grid gap-2 border-t pt-3">
          <div className="flex flex-wrap justify-between gap-2 text-xs">
            <span className="font-medium text-muted-foreground">
              <T>Suggested to connect</T>
            </span>
            <Link to="/settings/providers" className="text-primary hover:underline">
              <T>Connect provider</T>
            </Link>
          </div>
          {suggested.map((m) => (
            <div key={m.model} className="flex justify-between gap-2 text-xs">
              {m.label}
              <span className="text-muted-foreground">{m.providerDisplayName}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function SafetyFields({
  value,
  onChange,
  minimum,
}: {
  value: CuaSafetyPolicy;
  onChange: (policy: CuaSafetyPolicy) => void;
  minimum?: CuaSafetyPolicy;
}) {
  const gt = useGT();
  return (
    <div className="grid min-w-0 gap-3">
      <Choice
        label={gt`Mode`}
        value={value.mode}
        onChange={(mode) => onChange({ ...value, mode })}
        items={[
          ["act", gt`Act`],
          ["dry", gt`Dry`],
          ["guide", gt`Guide`],
        ]}
      />
      <ToggleField
        label={gt`Ask before risky steps`}
        checked={value.askBeforeRiskySteps}
        disabled={minimum?.askBeforeRiskySteps ?? false}
        onChange={(askBeforeRiskySteps) => onChange({ ...value, askBeforeRiskySteps })}
      />
      <ToggleField
        label={gt`Ask before every action`}
        checked={value.askBeforeEveryAction}
        disabled={minimum?.askBeforeEveryAction ?? false}
        onChange={(askBeforeEveryAction) => onChange({ ...value, askBeforeEveryAction })}
      />
      {!minimum && (
        <ToggleField
          label={gt`Pause on user input`}
          checked={value.pauseOnUserInput}
          onChange={(pauseOnUserInput) => onChange({ ...value, pauseOnUserInput })}
        />
      )}
      <Field
        label={gt`Private Mode · restrict to one app`}
        placeholder={gt`App name, e.g. 1Password`}
        maxLength={256}
        value={value.privateModeApp ?? ""}
        disabled={!!minimum?.privateModeApp}
        onChange={(name) => onChange({ ...value, privateModeApp: name || null })}
      />
      {value.privateModeApp && (
        <p className="text-xs text-muted-foreground">
          <T>Only this foreground app can receive actions. Screen captures are hidden.</T>
        </p>
      )}
    </div>
  );
}
