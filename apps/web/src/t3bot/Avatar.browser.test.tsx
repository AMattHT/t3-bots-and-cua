import { BotAvatar } from "@t3tools/t3bot-contracts/index";
import * as Schema from "effect/Schema";
import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { render } from "../../test/render";
import { AvatarPicker } from "./Avatar";

const encodeAvatar = Schema.encodeSync(BotAvatar);
const decodeAvatar = Schema.decodeSync(BotAvatar);

function Picker() {
  const [avatar, setAvatar] = useState<BotAvatar>({ shape: "orb", color: "blue" });
  return (
    <AvatarPicker avatar={avatar} change={(next) => setAvatar(decodeAvatar(encodeAvatar(next)))} />
  );
}

it("retains the second row silhouette through a color change and bot avatar round trip", async () => {
  await using screen = await render(<Picker />);
  const heart = screen.getByRole("button", { name: "Heart" });
  const color = screen.getByRole("button", { name: "Color #fc8073" });
  await heart.click();
  await color.click();
  await expect.element(heart).toHaveAttribute("aria-pressed", "true");
  await expect.element(color).toHaveAttribute("aria-pressed", "true");
  await screen.getByRole("button", { name: "Star" }).click();
  await expect.element(heart).toHaveAttribute("aria-pressed", "false");
  await expect.element(color).toHaveAttribute("aria-pressed", "true");
});
