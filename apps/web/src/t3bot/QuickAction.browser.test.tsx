import { expect, it, vi } from "vite-plus/test";
import { render } from "../../test/render";
import { QuickAction } from "./QuickAction";

it("lets the operator correct a screen target and blocks invalid or paused clicks", async () => {
  const send = vi.fn();
  const point = { x: 410, y: 273 };
  await using screen = await render(<QuickAction point={point} send={send} disabled={false} />);
  const x = screen.getByRole("textbox", { name: "X" });
  const button = screen.getByRole("button", { name: "Send action" });
  await expect.element(x).toHaveValue("410");
  await x.fill("90000");
  await expect.element(button).toBeDisabled();
  await x.fill("412");
  await button.click();
  expect(send).toHaveBeenCalledExactlyOnceWith({ type: "click", x: 412, y: 273 });
  await screen.rerender(<QuickAction point={point} send={send} disabled />);
  await expect.element(button).toBeDisabled();
});
