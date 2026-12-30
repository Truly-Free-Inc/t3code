import { pingPreviewLinks } from "@t3tools/contracts/pingContent";
import { expect, it } from "vite-plus/test";

import { pingUnreadAfter } from "./pingContent.ts";

it("finds the links people see in a message, without the text around them", () => {
  const links = (content: string) => [...pingPreviewLinks(content)];
  expect(links("See https://a.test/x, (https://b.test/y_(z)) and https://a.test/x.")).toEqual([
    "https://a.test/x",
    "https://b.test/y_(z)",
  ]);
  expect(links("[docs](https://a.test/docs) **https://b.test/**")).toEqual([
    "https://a.test/docs",
    "https://b.test/",
  ]);
  expect(links("`https://a.test` ```\nhttps://b.test\n``` ftp://c.test")).toEqual([]);
  expect(links("https://me:secret@a.test/ javascript:alert(1)")).toEqual([]);
  expect(links([1, 2, 3, 4].map((n) => `https://a.test/${n}`).join(" "))).toHaveLength(3);
});

it("starts unread where reading stopped, and only when someone else wrote since", () => {
  const cursor = { at: 100, eventId: "read" };
  const message = (id: string, author: string, createdAt: number, rootId?: string) => ({
    id,
    author,
    createdAt,
    ...(rootId === undefined ? {} : { rootId }),
  });
  const messages = [
    message("root", "bob", 50),
    message("read", "bob", 100),
    message("mine", "me", 110),
    message("reply", "bob", 120, "root"),
  ];
  expect(pingUnreadAfter({ messages, cursor, me: "me" })).toBe(100);
  expect(pingUnreadAfter({ messages, cursor, me: "me", threadRootId: "root" })).toBe(100);
  expect(pingUnreadAfter({ messages, cursor, me: "me", threadRootId: "read" })).toBeNull();
  expect(pingUnreadAfter({ messages: messages.slice(0, 3), cursor, me: "me" })).toBeNull();
  expect(pingUnreadAfter({ messages, cursor: undefined, me: "me" })).toBeNull();
});
