import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { NotificationList } from "./NotificationList";
it("opens a notification and marks it read independently", async () => {
  const open = vi.fn(),
    update = vi.fn();
  const row = {
    environmentId: EnvironmentId.make("local"),
    id: "r",
    kind: "Failed",
    title: "Deploy",
    project: "Staging",
    read: false,
    pending: false,
    at: 1,
    threadId: null,
    target: null,
  } as const;
  await using screen = await render(<NotificationList rows={[row]} open={open} update={update} />);
  await screen.getByRole("button", { name: "Mark read" }).click();
  expect(update).toHaveBeenCalledWith("read", [row]);
  expect(open).not.toHaveBeenCalled();
  await screen.getByText("Deploy").click();
  expect(open).toHaveBeenCalledWith(row);
});
