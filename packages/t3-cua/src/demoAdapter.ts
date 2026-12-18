import * as Effect from "effect/Effect";
import { CuaController, localOwner, type Owner } from "./controller.ts";
import type { DesktopOperation } from "./backend.ts";
export class DemoCuaAdapter extends CuaController {
  constructor(owner: Owner = localOwner) {
    let app = "Mail";
    let pointer = [0, 0];
    let characters = 0;
    super(
      {
        kind: "demo",
        run: Effect.fn("DemoCua.run")((action: DesktopOperation) =>
          Effect.sync(() => {
            switch (action.type) {
              case "focus_app":
                app = action.app;
                break;
              case "move":
              case "click":
              case "scroll":
                pointer = [action.x, action.y];
                break;
              case "drag":
                pointer = [action.toX, action.toY];
                break;
              case "type":
                characters += action.text.length;
                break;
              case "keypress":
                if (action.keys.includes("BackSpace")) characters = Math.max(0, characters - 1);
                break;
            }
            const windows = Array.from(new Set([app, "Mail", "Notes"])).map((name) => ({
              app: name,
              title: name + " window",
            }));
            return {
              activeApp: app,
              activeWindow: app + " window",
              windows,
              screenResolution: { width: 1280, height: 720 },
              ...(action.type === "observe"
                ? {
                    screenshotBase64:
                      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
                    screenshotMimeType: "image/png" as const,
                    ...(action.includeAccessibility
                      ? {
                          accessibility:
                            "Window " +
                            app +
                            " | pointer " +
                            pointer.join(",") +
                            " | input length " +
                            characters,
                        }
                      : {}),
                  }
                : {}),
            };
          }),
        ),
      },
      owner,
    );
  }
}
