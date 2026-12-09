import { describe, expect, it } from "@effect/vitest";

import { formatHopMarker } from "./loopGuard.ts";
import { matchGitHubDelivery } from "./githubTrigger.ts";

const repository = { full_name: "acme/app" };
const person = { login: "ada", type: "User" };
const prOpened = {
  action: "opened",
  repository,
  sender: person,
  pull_request: { number: 7, base: { ref: "main" }, head: { ref: "feat", sha: "abc" } },
};
const checkFailed = {
  action: "completed",
  repository,
  sender: { login: "github-actions[bot]", type: "Bot" },
  check_suite: { head_branch: "feat", head_sha: "def", pull_requests: [{ number: 7 }] },
};
const prComment = {
  action: "created",
  repository,
  sender: person,
  issue: { number: 7, pull_request: { url: "x" } },
  comment: { id: 99, body: `Looks good.\n${formatHopMarker(2)}` },
};

const schedule = (fields: object) => ({ type: "github" as const, events: [], ...fields });

describe("GitHub routine trigger", () => {
  it("filters on event, action, repo and the branch each event names", () => {
    const pr = schedule({
      events: ["pull_request"],
      actions: ["opened"],
      repos: ["acme/app"],
      branches: ["main"],
    });
    expect(matchGitHubDelivery(pr, "pull_request", prOpened)).toMatchObject({
      _tag: "match",
      context: { repo: "acme/app", pr: 7, branch: "main", hops: 0, authorIsBot: false },
    });
    expect(matchGitHubDelivery(pr, "push", prOpened)._tag).toBe("filtered");
    expect(matchGitHubDelivery(pr, "pull_request", { ...prOpened, action: "closed" })._tag).toBe(
      "filtered",
    );
    expect(
      matchGitHubDelivery(pr, "pull_request", { ...prOpened, repository: { full_name: "o/x" } })
        ._tag,
    ).toBe("filtered");

    const ci = schedule({ events: ["check_suite"], branches: ["feat"] });
    expect(matchGitHubDelivery(ci, "check_suite", checkFailed)).toMatchObject({
      _tag: "match",
      context: { pr: 7, branch: "feat", authorIsBot: true, hops: 1 },
    });
    expect(
      matchGitHubDelivery(
        schedule({ events: ["check_suite"], branches: ["main"] }),
        "check_suite",
        checkFailed,
      )._tag,
    ).toBe("filtered");
  });

  it("reads the hop count a routine left in its own PR comment", () => {
    const comments = schedule({ events: ["issue_comment"] });
    expect(matchGitHubDelivery(comments, "issue_comment", prComment)).toMatchObject({
      _tag: "match",
      context: { pr: 7, hops: 2, authorIsBot: true },
    });
  });
});
