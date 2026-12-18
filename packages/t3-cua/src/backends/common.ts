import { CuaError } from "../errors.ts";
import type { DesktopOperation } from "../backend.ts";
import { CuaAction } from "@t3tools/t3bot-contracts/cua";
import * as Schema from "effect/Schema";
const valid = Schema.is(CuaAction);
export function validate(action: DesktopOperation) {
  if (action.type !== "probe" && action.type !== "foreground" && !valid(action))
    throw new CuaError({ stage: "invalid-input" });
}
export function encode(action: DesktopOperation, app?: string) {
  validate(action);
  return Buffer.from(JSON.stringify({ ...action, privateModeApp: app ?? null })).toString("base64");
}
export function quote(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}
export const keys: Record<string, string> = {
  ctrl: "Control",
  control: "Control",
  alt: "Alt",
  shift: "Shift",
  meta: "Super",
  super: "Super",
  command: "Super",
  cmd: "Super",
  enter: "Return",
  return: "Return",
  delete: "Delete",
  del: "Delete",
  escape: "Escape",
  esc: "Escape",
  space: "space",
  tab: "Tab",
  backspace: "BackSpace",
  up: "Up",
  down: "Down",
  left: "Left",
  right: "Right",
};
