import {
  CuaAction,
  type CuaPlanStep,
  type Endpoint,
  type EndpointCommandStatus,
  type T3Bot,
} from "@t3tools/t3bot-contracts/index";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { Button } from "../components/ui/button";
import { requestConfirmDialog } from "../confirmDialog";
import { Choice, ErrorText, Field, StatusLabel } from "./Controls";
import { commands, useActions } from "./state";
import { useCatalog } from "./Workspace";

const isAction = Schema.is(CuaAction);
type Kind = Exclude<CuaAction["type"], "drag" | "list_apps"> | "launch";
export function QuickAction({
  point,
  send,
  add,
  disabled,
  launch,
}: {
  point?: { x: number; y: number } | undefined;
  send?: (action: CuaAction) => void;
  add?: (step: CuaPlanStep) => void;
  disabled: boolean;
  launch?: { endpoint: Endpoint; bot: T3Bot } | undefined;
}) {
  const gt = useGT();
  const [type, setType] = useState<Kind>("click");
  const [x, setX] = useState(String(point?.x ?? 0));
  const [y, setY] = useState(String(point?.y ?? 0));
  const [text, setText] = useState("");
  const [dx, setDX] = useState("0");
  const [dy, setDY] = useState("3");
  const [ms, setMs] = useState("500");
  const labels = {
    click: gt`Click`,
    move: gt`Move`,
    type: gt`Type`,
    keypress: gt`Keys`,
    scroll: gt`Scroll`,
    focus_app: gt`Focus window`,
    launch: gt`Launch app`,
    wait: gt`Wait`,
    observe: gt`Observe screen`,
  };
  const coordinates = { x: x.trim() ? Number(x) : NaN, y: y.trim() ? Number(y) : NaN };
  function build(): CuaAction | null {
    switch (type) {
      case "click":
      case "move":
        return { type, ...coordinates };
      case "focus_app":
        return { type, app: text };
      case "keypress":
        return { type, keys: text.split(/[+\s]+/).filter(Boolean) };
      case "scroll":
        return { type, ...coordinates, deltaX: Number(dx), deltaY: Number(dy) };
      case "type":
        return { type, text };
      case "wait":
        return { type, ms: Number(ms) };
      case "observe":
        return { type };
      case "launch":
        return null;
    }
  }
  const action = build();
  const valid = action && isAction(action) && (type !== "type" || text.length > 0);
  const kinds = (Object.keys(labels) as Kind[]).filter((k) => k !== "launch" || !!launch);
  return (
    <div className="grid min-w-0 gap-3 rounded-xl border p-3">
      <div className="flex flex-wrap items-end gap-2">
        <Choice<Kind>
          label={gt`Quick action`}
          value={type}
          onChange={(next) => {
            setType(next);
            setText("");
          }}
          items={kinds.map((k) => [k, labels[k]])}
        />
        {(type === "click" || type === "move" || type === "scroll") && (
          <>
            <div className="w-20">
              <Field label={gt`X`} value={x} onChange={setX} />
            </div>
            <div className="w-20">
              <Field label={gt`Y`} value={y} onChange={setY} />
            </div>
          </>
        )}
        {type === "scroll" && (
          <>
            <div className="w-20">
              <Field label={gt`Delta X`} value={dx} onChange={setDX} />
            </div>
            <div className="w-20">
              <Field label={gt`Delta Y`} value={dy} onChange={setDY} />
            </div>
          </>
        )}
        {type === "wait" && <Field label={gt`Wait (ms)`} value={ms} onChange={setMs} />}
        {(type === "type" || type === "keypress" || type === "focus_app" || type === "launch") && (
          <div className="min-w-40 flex-1">
            <Field
              label={
                type === "type"
                  ? gt`Text`
                  : type === "keypress"
                    ? gt`Keys separated by +`
                    : gt`App name`
              }
              value={text}
              onChange={setText}
            />
          </div>
        )}
        {send && type !== "launch" && (
          <Button disabled={!valid || disabled} onClick={() => action && send(action)}>
            <T>Send action</T>
          </Button>
        )}
        {add && (
          <Button
            variant="outline"
            disabled={!valid || disabled}
            onClick={() => action && add({ title: labels[type], action })}
          >
            <T>Add step</T>
          </Button>
        )}
      </div>
      {type === "launch" && launch && <Launch {...launch} app={text} disabled={disabled} />}
    </div>
  );
}

function Launch({
  bot,
  endpoint,
  app,
  disabled,
}: {
  bot: T3Bot;
  endpoint: Endpoint;
  app: string;
  disabled: boolean;
}) {
  const gt = useGT();
  const { environmentId, canOperate } = useCatalog();
  const { run, error, busy } = useActions(environmentId);
  const [status, setStatus] = useState<EndpointCommandStatus>();
  const valid = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(app);
  const command =
    endpoint.os === "windows"
      ? `Start-Process -FilePath '${app}'`
      : endpoint.os === "macos"
        ? `open -a '${app}'`
        : `gtk-launch '${app}'`;
  return (
    <div className="grid gap-2">
      <p className="text-xs text-muted-foreground">
        <T>
          Launch uses a separate live terminal command. Use an executable name or Linux desktop ID.
        </T>
      </p>
      {valid && <code>{command}</code>}
      <div>
        <Button
          variant="warning-outline"
          disabled={disabled || busy || !canOperate || !valid}
          onClick={async () => {
            if (
              !(await requestConfirmDialog(
                gt`Run ${{ command }} on ${{ name: endpoint.name }} using the terminal?`,
              ))
            )
              return;
            await run(
              commands.terminalExecute,
              {
                command,
                botId: bot.id,
                endpointId: endpoint.id,
                shell: endpoint.os === "windows" ? "powershell" : "sh",
              },
              (r) => setStatus(r.status),
            );
          }}
        >
          <T>Launch via terminal</T>
        </Button>{" "}
        {status === "pending-approval" ? (
          <T>Review in Inbox</T>
        ) : (
          status && <StatusLabel value={status} />
        )}
      </div>
      <ErrorText error={error} />
    </div>
  );
}
