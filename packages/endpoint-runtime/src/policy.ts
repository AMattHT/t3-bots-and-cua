import type {
  CommandRiskLevel,
  Endpoint,
  EndpointExecRequest,
  EndpointOs,
  EndpointPolicy,
} from "@t3tools/t3bot-contracts/endpoint";
import { redactSecrets } from "@t3tools/t3-cua/safety";

const high: [RegExp, string][] = [
  [
    /\b(?:remove-item|format-volume|clear-disk|stop-computer|restart-computer|bcdedit|format|diskpart|erase|del|rmdir|rd)\b/i,
    "destructive Windows operation",
  ],
  [
    /\b(?:reg(?:\.exe)?\s+delete|net(?:\.exe)?\s+user|cipher(?:\.exe)?\s+\/w|vssadmin(?:\.exe)?\s+delete)\b/i,
    "Windows system modification",
  ],
  [/\b(?:iex|invoke-expression|encodedcommand)\b/i, "dynamic PowerShell execution"],
  [
    /\b(?:rm\s+[^;&|]*-[a-z]*[rf]|mkfs|dd\s+[^;&|]*\bif=\S+|shutdown|reboot|poweroff|chmod\s+-R\s+777)\b/i,
    "destructive filesystem or host operation",
  ],
  [
    /\b(?:curl|wget|iwr|invoke-webrequest)\b[^;\r\n]*\|\s*(?:sudo\s+)?(?:\/[\w/-]+\/)?(?:bash|sh|zsh|pwsh|powershell)\b/i,
    "download piped to shell",
  ],
  [
    /(?:\/etc\/shadow\b|[\\/]\.ssh[\\/]id_|[\\/]\.aws[\\/]credentials\b)/i,
    "credential file access",
  ],
];
const moderate =
  /\b(?:sudo|systemctl\s+(?:stop|restart)|kill\s+-9|apt(?:-get)?\s+remove|winget\s+uninstall|sc(?:\.exe)?\s+(?:stop|delete)|rm|mv|cp|chmod|chown|mkdir|touch|install|set-content|out-file|new-item|stop-process)\b|[<>]/i;
const compound = /[;&|<>\r\n\0$`()%!^\\*?{}[\]]/;
const readOnly =
  /^(?:pwd|whoami|uname|ls|dir|echo|cat|type|get-location|get-childitem|get-content|get-process|write-output)(?:[ \t]+[a-z0-9_./: -]*)?$/i;

// Literal fragments separated by * keep policy matching linear even for untrusted patterns.
function matches(command: string, pattern: string) {
  let start = 0;
  for (const part of pattern.toLowerCase().split("*")) {
    const pos = command.indexOf(part, start);
    if (pos < 0) return false;
    start = pos + part.length;
  }
  return true;
}
export function classifyCommandRisk(
  command: string,
  os: EndpointOs,
  policy: EndpointPolicy,
): { riskLevel: CommandRiskLevel; reasons: string[] } {
  const lower = command.toLowerCase();
  if (policy.blockedCommandPatterns.some((pattern) => matches(lower, pattern)))
    return { riskLevel: "blocked", reasons: ["blocked command pattern"] };
  const normalized = command.replace(/['"`^]/g, "");
  const reasons = high.filter(([pattern]) => pattern.test(normalized)).map(([, reason]) => reason);
  if (reasons.length) return { riskLevel: "high", reasons };
  if (
    moderate.test(normalized) ||
    compound.test(command) ||
    (!readOnly.test(command.trim()) && !/^hostname$/i.test(command.trim()))
  )
    return { riskLevel: "moderate", reasons: ["mutation or unrecognized " + os + " command"] };
  return { riskLevel: "safe", reasons: [] };
}
export function evaluateExecutionPolicy(endpoint: Endpoint, request: EndpointExecRequest) {
  const { policy } = endpoint;
  const { riskLevel, reasons } = classifyCommandRisk(request.command, endpoint.os, policy);
  const deny = (reason: string) => ({
    decision: "deny" as const,
    riskLevel,
    reasons: [...reasons, reason],
  });
  if (endpoint.id !== request.endpointId) return deny("endpoint mismatch");
  if (!endpoint.capabilities.terminal) return deny("terminal unavailable");
  if (riskLevel === "blocked") return deny("blocked by policy");
  const command = request.command.trim();
  const prefixes = policy.allowedCommandPrefixes;
  if (
    prefixes.length &&
    (compound.test(command) || !prefixes.some((p) => command === p || command.startsWith(p + " ")))
  )
    return deny("outside allowed command prefixes");
  if (policy.approvalMode === "read-only" && riskLevel !== "safe")
    return deny("read-only endpoint");
  if (
    policy.approvalMode === "ask-every" ||
    (policy.approvalMode === "ask-risky" && riskLevel !== "safe")
  )
    return {
      decision: "require-approval" as const,
      riskLevel,
      reasons: [...reasons, policy.approvalMode],
    };
  return { decision: "allow" as const, riskLevel, reasons };
}
export const redactTerminalOutput = redactSecrets;
