# Import routines from another platform

Comms → Bots → **Import routines** moves routines from another bot platform's export into T3 routines owned by your bots. The first supported format is a Grok Bot admin export.

## What you need

- **The routine inventory CSV** (`routines_inventory.csv`): one row per routine with its bot, state and trigger type. It has no instruction text.
- **Each bot's self-export** (JSON): the exact instruction, trigger, time zone and skills for that bot's routines. Ask each bot for it with the prompt below.

The CSV alone shows what exists. A routine without its bot's self-export is listed as needing attention, because T3 will not guess its instruction.

## Steps

1. Choose the CSV and any self-exports, then **Preview import**. Nothing changes yet.
2. Pick the T3 bot that takes over each source bot. The preview updates.
3. Read the plan. Each routine is **Create**, **Skip** (deleted, paused, a platform default or a duplicate) or **Attention** (missing instruction, a trigger T3 does not run yet, a schedule T3 cannot express, an unknown time zone, or no T3 bot chosen).
4. **Import** creates the planned routines turned off, owned by the chosen bot, using that bot's project and model. Turn each one on in Routines once you have checked it.

Importing again is safe: routines already imported are skipped, not reset.

Platform defaults such as "Primary intro" or "Inactivity check-in" are not imported. The plan names the bot switch that does the same job.

A webhook routine gets a new URL in T3; point its callers at it.

## Dry run from the command line

```sh
t3 bots import-plan --inventory routines_inventory.csv --export bot-a.json --export bot-b.json
```

It prints counts by reason and changes nothing. Add `--json` for the whole plan. No T3 bots are mapped from the command line, so routines that could be created show as needing a bot; import from Comms.

## The self-export prompt

Send this to each bot as its own message, and attach the file it writes to the import.

```text
Export every routine you own, including paused ones, so we can move them to another platform. Do not change, pause, or delete anything.

Write one JSON file to /workspace/routine-export/routines.json in exactly this shape:

{
  "format": "t3.routine-export/v1",
  "bot": { "id": "<your bot id, if you know it>", "name": "<your name>", "instructions": "<your bot rules and memory, verbatim>" },
  "routines": [
    {
      "automation_id": "<routine or folder id>",
      "name": "<routine name>",
      "enabled": true,
      "instruction": "<the EXACT saved instruction text, verbatim, or null if you cannot read it>",
      "trigger": {
        "type": "schedule | webhook | slack_message | slack_mention | slack_reaction | github | gmail_received | app_event | other",
        "cron": "<five-field cron, for schedule>",
        "timezone": "<IANA zone, such as America/Denver>",
        "filter": "<the event filter or narrowing text, verbatim>",
        "details": "<channel, repository, events or mailbox>"
      },
      "who_can_use": "only_me | everyone_with_access",
      "skills_used": [{ "name": "<skill name>", "text": "<the full SKILL.md text, or null>" }],
      "connectors_used": ["<connector name, never a token>"],
      "files_used": ["<paths the routine reads or writes>"],
      "webhook_caller": "<who calls the webhook; never the URL or key>",
      "last_run": { "at": "<time>", "result": "<result>" }
    }
  ]
}

Leave out keys that do not apply. If you cannot read a routine's exact instruction or a skill's text, use null instead of reconstructing it.
Reply with the routine count, how many have verbatim instructions, and the path. Attach routines.json here.
```
