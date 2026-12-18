import type { BotAvatar } from "@t3tools/t3bot-contracts/index";
import { T, useGT } from "gt-react";
import { CheckIcon } from "lucide-react";

const silhouettes = [
  ["orb", "M4 38Q2 26 13 23C12 3 42 0 46 19C66 17 66 50 49 53Q32 58 14 53Q5 52 4 38Z"],
  ["hex", "M8 20Q9 8 23 7L43 8Q57 9 57 23L56 45Q54 57 42 57H21Q7 56 7 42Z"],
  [
    "diamond",
    "M27 8Q32 0 37 8L43 19L56 21Q65 23 58 31L48 40L50 53Q51 61 43 57L32 51L20 57Q12 60 14 51L16 40L6 30Q0 23 10 21L21 19Z",
  ],
  [
    "shield",
    "M32 5Q38 10 52 12Q59 13 57 24L54 40Q51 51 36 58Q32 60 28 58Q12 50 10 40L7 24Q5 13 12 12Q24 10 32 5Z",
  ],
  ["terminal", "M22 13H42A19 19 0 0 1 42 51H22A19 19 0 0 1 22 13"],
  ["orb", "M8 34C12 20 26 2 41 7S60 28 58 45S43 52 30 56S1 56 8 34"],
  ["hex", "M21 12Q32 0 43 12L57 27Q64 36 56 47Q51 56 40 56H21Q9 56 6 44Q1 34 9 25Z"],
  ["diamond", "M32 16C17 -2 -4 16 7 34Q16 50 32 58Q50 48 58 33C68 15 47 -2 32 16"],
  ["shield", "M28 7Q32 2 36 7Q56 29 55 39C54 66 10 66 9 39Q8 29 28 7"],
  [
    "terminal",
    "M15 19C5 3 28 2 32 15C42 1 60 6 50 20C68 20 62 43 51 41C64 55 42 65 32 50C22 65 1 56 13 41C-2 42 -1 20 15 19",
  ],
] as const;
const colors = [
  "#68adff",
  "#8c89ff",
  "#cd86f6",
  "#fa8cbd",
  "#fc8073",
  "#ffab53",
  "#f4d35a",
  "#99d66a",
  "#4ec6aa",
  "#85dce9",
];
// The wire format has five shape families. Both RGB and opaque RGBA swatches
// are valid CSS colors for older clients, with RGBA selecting the second silhouette.
function alternate(color: string) {
  return /^#[0-9a-f]{6}ff$/i.test(color);
}
export function Avatar({ avatar, size = 32 }: { avatar: BotAvatar; size?: number }) {
  const index =
    silhouettes.findIndex(([shape]) => shape === avatar.shape) + (alternate(avatar.color) ? 5 : 0);
  const offset = (index % 3) - 1;
  return (
    <svg aria-hidden="true" width={size} height={size} className="shrink-0" viewBox="0 0 64 64">
      <path
        d={silhouettes[index]?.[1]}
        fill="currentColor"
        style={{ color: avatar.color === "blue" ? colors[0] : avatar.color }}
      />
      <g fill="var(--color-black)">
        <ellipse cx={26 + offset * 2} cy={33 + offset} rx="2.4" ry="5" />
        <ellipse cx={38 + offset * 2} cy={33 + offset} rx="2.4" ry="5" />
      </g>
    </svg>
  );
}
export function AvatarPicker({
  avatar,
  change,
}: {
  avatar: BotAvatar;
  change: (value: BotAvatar) => void;
}) {
  const gt = useGT();
  const names = [
    gt`Cloud`,
    gt`Square`,
    gt`Star`,
    gt`Shield`,
    gt`Pill`,
    gt`Blob`,
    gt`Pebble`,
    gt`Heart`,
    gt`Drop`,
    gt`Flower`,
  ];
  const tint = avatar.color === "blue" ? colors[0]! : avatar.color.slice(0, 7);
  const color = /^#[0-9a-f]{6}$/i.test(tint) ? tint : colors[0]!;
  return (
    <fieldset className="grid gap-4">
      <legend className="mb-2 text-xs text-muted-foreground">
        <T>Avatar</T>
      </legend>
      <div className="grid grid-cols-5 gap-1 rounded-2xl bg-muted/50 p-2">
        {silhouettes.map(([shape, path], i) => {
          const value = { shape, color: color + (i >= 5 ? "ff" : "") };
          return (
            <button
              type="button"
              key={path}
              aria-label={names[i]}
              aria-pressed={avatar.shape === shape && alternate(avatar.color) === i >= 5}
              onClick={() => change(value)}
              className="grid place-items-center rounded-xl py-1 hover:bg-foreground/5 aria-pressed:bg-foreground/10 aria-pressed:ring-inset aria-pressed:ring-1 aria-pressed:ring-border"
            >
              <Avatar avatar={value} size={36} />
            </button>
          );
        })}
      </div>
      <div className="flex items-center justify-between gap-1">
        {colors.map((swatch) => (
          <button
            key={swatch}
            type="button"
            aria-label={gt`Color ${{ swatch }}`}
            aria-pressed={swatch === tint}
            style={{ backgroundColor: swatch }}
            onClick={() =>
              change({ ...avatar, color: swatch + (alternate(avatar.color) ? "ff" : "") })
            }
            className="grid aspect-square w-6 place-items-center rounded-full aria-pressed:ring-inset aria-pressed:ring-2 aria-pressed:ring-foreground"
          >
            {swatch === tint && <CheckIcon className="size-3.5 text-background" />}
          </button>
        ))}
      </div>
    </fieldset>
  );
}
