import type { DesktopOperation, NativeCommand } from "../backend.ts";
import { keys, quote, validate } from "./common.ts";

const base = 'set -eu\n: "$DISPLAY"\ncommand -v xdotool >/dev/null\n';
const foreground =
  [
    "wid=$(xdotool getactivewindow 2>/dev/null || true)",
    'active=""',
    'title=""',
    'if [ -n "$wid" ]; then',
    ' title=$(xdotool getwindowname "$wid" | head -c 800)',
    " active=$(xprop -id \"$wid\" WM_CLASS 2>/dev/null | awk -F '\"' '{print $4}' || true)",
    ' if [ -z "$active" ]; then active=$(wmctrl -lx | awk -v id="$(printf "0x%08x" "$wid")" \'$1==id {sub(/^.*[.]/,"",$3);print $3;exit}\'); fi',
    "fi",
  ].join("\n") + "\n";
const geometry =
  'set -- $(xdotool getdisplaygeometry || xrandr --current | awk \'/current/ {gsub(",","",$10);print $8,$10}\')\nprintf "%s %s\\n" "$1" "$2"\n';
const info = 'printf "%s" "$active" | base64 -w0; echo\nprintf "%s" "$title" | base64 -w0; echo\n';
function observe(width: number, accessibility: boolean, privateMode: boolean) {
  const tree = accessibility
    ? 'if [ -n "$wid" ] && command -v xwininfo >/dev/null; then xwininfo -tree -id "$wid" | head -c 16000 | base64 -w0; fi\n'
    : "";
  const capture = [
    "dir=$(mktemp -d)",
    "trap 'rm -rf -- \"$dir\"' EXIT",
    'img="$dir/screen.png"',
    "if command -v import >/dev/null; then import -window root -resize " + width + 'x\\> "$img";',
    'elif command -v maim >/dev/null; then maim -f png "$img";',
    'else scrot -o "$img"; fi',
    'if [ "$1" -gt ' + width + " ] && ! command -v import >/dev/null; then",
    ' if command -v convert >/dev/null; then convert "$img" -resize ' +
      width +
      'x "$dir/scaled.png"; img="$dir/scaled.png";',
    ' elif command -v magick >/dev/null; then magick "$img" -resize ' +
      width +
      'x "$dir/scaled.png"; img="$dir/scaled.png"; fi',
    "fi",
    'if [ "$(wc -c < "$img")" -le 1572864 ]; then base64 -w0 < "$img"; fi',
  ].join("\n");
  return tree + "echo\n" + (privateMode ? "" : capture) + "\necho\n";
}
function wheel(delta: number, negative: number, positive: number) {
  return delta
    ? "xdotool click --repeat " + Math.abs(delta) + " " + (delta < 0 ? negative : positive) + "\n"
    : "";
}
export function linuxCommand(action: DesktopOperation, app?: string): NativeCommand {
  validate(action);
  let command = base;
  if (action.type === "probe") {
    command +=
      "command -v wmctrl >/dev/null\n(command -v maim || command -v import || command -v scrot) >/dev/null\n" +
      geometry;
    return { shell: "sh", command };
  }
  if (
    action.type === "observe" ||
    action.type === "foreground" ||
    action.type === "list_apps" ||
    app
  )
    command += foreground;
  if (app && action.type !== "focus_app")
    command +=
      '[ "$(printf "%s" "$active" | tr "[:upper:]" "[:lower:]")" = ' +
      quote(app.toLowerCase()) +
      " ] || exit 73\n";
  switch (action.type) {
    case "foreground":
    case "observe":
    case "list_apps":
      command += geometry + info;
      if (action.type !== "foreground")
        command += "wmctrl -lx | head -n 64 | head -c 65536 | base64 -w0; echo\n";
      if (action.type === "observe")
        command += observe(action.maxWidth ?? 1280, action.includeAccessibility === true, !!app);
      break;
    case "focus_app":
      command +=
        "target=$(wmctrl -lx | awk -v wanted=" +
        quote(action.app.toLowerCase()) +
        " '{sub(/^.*[.]/,\"\",$3); if (tolower($3)==wanted) {print $1;exit}}')\n" +
        '[ -n "$target" ] && wmctrl -ia "$target" || exit 74';
      break;
    case "click":
    case "move":
    case "scroll":
      command += "xdotool mousemove -- " + action.x + " " + action.y + "\n";
      if (action.type === "click")
        command +=
          "xdotool click --repeat " +
          (action.clicks ?? 1) +
          " " +
          (action.button === "right" ? 3 : action.button === "middle" ? 2 : 1);
      if (action.type === "scroll")
        command += wheel(action.deltaY, 4, 5) + wheel(action.deltaX, 6, 7);
      break;
    case "drag":
      command +=
        "xdotool mousemove -- " +
        action.fromX +
        " " +
        action.fromY +
        "\ntrap 'xdotool mouseup 1' EXIT\nxdotool mousedown 1\nxdotool mousemove -- " +
        action.toX +
        " " +
        action.toY;
      break;
    case "type":
      command +=
        "printf '%s' " + quote(action.text) + " | xdotool type --clearmodifiers --delay 1 --file -";
      break;
    case "keypress":
      command +=
        "xdotool key --clearmodifiers " +
        quote(
          action.keys
            .map((key) => (Object.hasOwn(keys, key.toLowerCase()) ? keys[key.toLowerCase()] : key))
            .join("+"),
        );
      break;
  }
  return { shell: "sh", command };
}
function decode(value = "") {
  return Buffer.from(value, "base64").toString("utf8");
}
export function parseLinuxResult(output: string) {
  if (!output.trim()) return {};
  const [geometryLine, app, title, list, tree, image] = output.split(/\r?\n/);
  const [width, height] = (geometryLine ?? "").split(" ").map(Number);
  const windows = decode(list)
    .split("\n")
    .flatMap((line) => {
      const m = /^\S+\s+\S+\s+(\S+)\s+\S+\s*(.*)$/.exec(line);
      return m
        ? [{ app: m[1]!.split(".").at(-1)?.slice(0, 1024), title: m[2]!.slice(0, 1024) }]
        : [];
    });
  return {
    screenResolution: { width, height },
    activeApp: decode(app),
    activeWindow: decode(title),
    windows,
    ...(tree ? { accessibility: decode(tree) } : {}),
    ...(image ? { screenshotBase64: image, screenshotMimeType: "image/png" } : {}),
  };
}
