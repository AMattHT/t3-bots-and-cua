import { T, useGT, msg, useMessages } from "gt-react";
import { useId, type ReactNode } from "react";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { Switch } from "../components/ui/switch";
import { Textarea } from "../components/ui/textarea";
import { requestConfirmDialog } from "../confirmDialog";

export function confirmDelete(message: string) {
  return requestConfirmDialog(message, { variant: "destructive", initialFocus: "cancel" });
}

export function ErrorText({ error }: { error: string | null | undefined }) {
  return error ? (
    <p
      role="alert"
      className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive-foreground wrap-anywhere"
    >
      {error}
    </p>
  ) : null;
}

export function Field({
  label,
  value,
  onChange,
  placeholder,
  required = false,
  multiline = false,
  mono = false,
  disabled = false,
  maxLength,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  required?: boolean;
  multiline?: boolean;
  mono?: boolean;
  disabled?: boolean;
  maxLength?: number;
}) {
  const props = {
    value,
    placeholder,
    required,
    disabled,
    maxLength,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      onChange(e.target.value),
  };
  return (
    <label className="grid min-w-0 gap-1.5 text-xs text-muted-foreground">
      {label}
      {multiline ? (
        <Textarea rows={3} {...props} />
      ) : (
        <Input font={mono ? "mono" : "default"} {...props} />
      )}
    </label>
  );
}

export function Choice<V extends string>({
  label,
  value,
  items,
  onChange,
  disabled = false,
  compact = false,
}: {
  label: string;
  value: V;
  items: readonly (readonly [V, string])[];
  onChange: (value: V) => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  return (
    <div className="grid min-w-0 gap-1.5 text-xs text-muted-foreground">
      {!compact && <span>{label}</span>}
      <Select<V>
        value={value}
        disabled={disabled}
        onValueChange={(next) => {
          if (next !== null) onChange(next);
        }}
      >
        <SelectTrigger
          aria-label={label}
          size={compact ? "sm" : "default"}
          variant={compact ? "ghost" : "default"}
        >
          <SelectValue>{items.find(([id]) => id === value)?.[1] ?? value}</SelectValue>
        </SelectTrigger>
        <SelectPopup matchTriggerWidth={!compact}>
          {items.map(([id, name]) => (
            <SelectItem key={id} value={id}>
              {name}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}

export function ToggleField({
  label,
  checked,
  onChange,
  disabled = false,
}: {
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <label className="flex items-center gap-2 text-xs">
      <Switch size="sm" disabled={disabled} checked={checked} onCheckedChange={onChange} />
      {label}
    </label>
  );
}

export function Editor({
  title,
  children,
  onClose,
  onSave,
  saveLabel,
  error,
  busy,
  disabled = false,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  onSave: () => void;
  saveLabel?: string;
  error: string | null;
  busy: boolean;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup bottomStickOnMobile={false}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <form
            id={id}
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!disabled && !busy) onSave();
            }}
          >
            {children}
          </form>
        </DialogPanel>
        <DialogFooter>
          {error && (
            <div className="w-full">
              <ErrorText error={error} />
            </div>
          )}
          <Button size="sm-pill" variant="secondary" disabled={busy} onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button size="sm-pill" form={id} type="submit" disabled={busy || disabled}>
            {busy ? <T>Saving…</T> : (saveLabel ?? <T>Save</T>)}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="text-xs text-muted-foreground">{children}</p>;
}

export function useShells() {
  const gt = useGT();
  return [
    ["auto", gt`Automatic`],
    ["bash", "bash"],
    ["sh", "sh"],
    ["zsh", "zsh"],
    ["powershell", "PowerShell"],
    ["pwsh", "pwsh"],
    ["cmd", "cmd"],
  ] as const;
}

export function lines(value: string) {
  return value
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
}

const labels = {
  running: msg("Running"),
  "pending-approval": msg("Awaiting approval"),
  completed: msg("Completed"),
  failed: msg("Failed"),
  cancelled: msg("Cancelled"),
  denied: msg("Denied"),
  "timed-out": msg("Timed out"),
  safe: msg("Safe"),
  moderate: msg("Moderate"),
  high: msg("High risk"),
  blocked: msg("Blocked"),
  pending: msg("Pending"),
  approved: msg("Approved"),
  resolved: msg("Resolved"),
  dismissed: msg("Dismissed"),
  ready: msg("Ready"),
  disabled: msg("Disabled"),
  draft: msg("Draft"),
  queued: msg("Queued"),
  manual: msg("Manual"),
  interval: msg("Interval"),
  cron: msg("Cron"),
  once: msg("Once"),
  act: msg("Act"),
  dry: msg("Dry"),
  guide: msg("Guide"),
  idle: msg("Idle"),
  starting: msg("Starting"),
  paused: msg("Paused"),
  "waiting-confirmation": msg("Awaiting confirmation"),
  stopped: msg("Stopped"),
  stopped_by_user: msg("Stopped by user"),
  ran: msg("Ran"),
  not_run: msg("Skipped"),
  no_task: msg("No task"),
  no_answer: msg("No answer"),
  local: msg("Local"),
  "linked-environment": msg("Linked environment"),
  "remote-agent": msg("Remote agent"),
  ssh: msg("SSH"),
};
export function StatusLabel({ value }: { value: keyof typeof labels }) {
  const resolve = useMessages();
  return <>{resolve(labels[value])}</>;
}
