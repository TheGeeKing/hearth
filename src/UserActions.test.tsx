import { describe, expect, it } from "vitest";
import { configureUserActions, ModerationDialog, userMenuItems } from "./UserActions";
import { backend, callsTo } from "./test/backend";
import { mount, settle } from "./test/mount";

configureUserActions({ ownUserId: () => "@me:x", onOpenRoom: () => {} });

const verifyItem = (userId: string) =>
  userMenuItems({ userId, roomId: null }, null).find(
    (item) => item !== "separator" && "label" in item && item.label === "Verify",
  );
const press = (userId: string) => (verifyItem(userId) as { onClick: () => void }).onClick();

describe("verifying someone", () => {
  it("is offered for other people only", () => {
    expect(verifyItem("@them:x")).toBeDefined();
    expect(verifyItem("@me:x")).toBeUndefined();
  });

  it("asks the backend and says why when it cannot", async () => {
    backend({
      verify_user: () => {
        throw "Verify this session before verifying other people";
      },
    });
    mount(() => <ModerationDialog />);
    press("@them:x");
    await settle();
    expect(callsTo("verify_user")).toEqual([{ userId: "@them:x" }]);
    expect(document.body.textContent).toContain("Verify this session before verifying other people");
  });
});
